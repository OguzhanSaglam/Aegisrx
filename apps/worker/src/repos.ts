import { execFile } from "node:child_process";
import { chmod, cp, lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { config, git, type MetricSpec, repoDir, ROOT, type Row, sha256 } from "@aegis/core";

const exec = promisify(execFile);

export async function suiteHash(repositoryId: string, commit: string, paths: string[], command: string): Promise<string> {
  const listing = paths.length ? await git(["ls-tree", "-r", commit, "--", ...paths], { cwd: repoDir(repositoryId) }) : "";
  return sha256(`${command}\n${listing}`).slice(0, 16);
}

async function initFrom(source: string, target: string) {
  await mkdir(config.varDir, { recursive: true });
  const temp = await mkdtemp(path.join(config.varDir, "import-"));
  try {
    await cp(source, temp, { recursive: true, filter: (file) => !file.split(path.sep).includes("__pycache__") });
    await git(["init", "-q", "-b", "main", temp]);
    await git(["add", "-A"], { cwd: temp });
    await git(["commit", "-q", "-m", "Import source"], { cwd: temp });
    await git(["clone", "-q", "--bare", temp, target]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

/** Credentials travel in the environment, scoped to one host, never in arguments, URLs or on disk. */
function remoteAccess(repository: Row): { args: string[]; env: Record<string, string>; url: string } {
  const url = new URL(repository.source_ref);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("only https URLs without credentials are supported");
  const args = ["-c", "protocol.allow=never", "-c", "protocol.https.allow=always"];
  if (!repository.token_env) return { args, env: {}, url: url.href };
  if (!/^AEGIS_SECRET_[A-Z0-9_]+$/.test(repository.token_env)) throw new Error("secret references must start with AEGIS_SECRET_");
  const token = process.env[repository.token_env];
  if (!token) throw new Error(`secret ${repository.token_env} is not set on the worker`);
  return {
    args: [...args, "-c", "http.followRedirects=false"],
    env: {
      GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `http.${url.origin}/.extraHeader`,
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
    },
    url: url.href,
  };
}

/** Clone on first use. Later calls fetch into refs/upstream, so candidate branches and old commits stay. */
export async function importRepository(repository: Row): Promise<{ branch: string; head: string }> {
  const target = repoDir(repository.id);
  await mkdir(config.reposDir, { recursive: true });
  const ref: string = repository.source_ref;
  const synced = Boolean(repository.head_commit);
  if (!synced) await rm(target, { recursive: true, force: true });

  if (repository.source_type === "sample") {
    if (!/^[a-z0-9-]+$/.test(ref)) throw new Error("unknown example");
    if (!synced) await initFrom(path.join(ROOT, "samples", ref), target);
  } else {
    let access = { args: [] as string[], env: {} as Record<string, string>, url: "" };
    let isGit = true;
    if (repository.source_type === "path") {
      if (!config.repoImportRoot) throw new Error("REPO_IMPORT_ROOT is not configured on the worker");
      const root = await realpath(config.repoImportRoot);
      const source = await realpath(path.resolve(root, ref));
      if (source !== root && !source.startsWith(root + path.sep)) throw new Error("path is outside REPO_IMPORT_ROOT");
      isGit = await lstat(path.join(source, ".git")).then(() => true, () => false);
      access.url = source;
    } else access = remoteAccess(repository);

    const options = { env: access.env, timeout: 600_000 };
    if (!synced && isGit) await git([...access.args, "clone", "-q", "--bare", "--no-hardlinks", "--", access.url, target], options);
    else if (!synced) await initFrom(access.url, target);
    else if (!isGit) throw new Error("only git repositories can be synchronized; add the folder again under a new name");
    else {
      await git([...access.args, "fetch", "-q", "--prune", access.url, "+refs/heads/*:refs/upstream/*"], { ...options, cwd: target });
      const remote = await git([...access.args, "ls-remote", "--symref", access.url, "HEAD"], options);
      const branch = remote.match(/^ref: refs\/heads\/(\S+)\s+HEAD$/m)?.[1] ?? repository.default_branch;
      return { branch, head: (await git(["rev-parse", `refs/upstream/${branch}`], { cwd: target })).trim() };
    }
  }
  const head = (await git(["rev-parse", "HEAD"], { cwd: target })).trim();
  const branch = (await git(["symbolic-ref", "--short", "HEAD"], { cwd: target })).trim();
  return { branch, head };
}

/** Export exactly one commit into a fresh directory. There is no working tree that could be dirty. */
export async function snapshot(repositoryId: string, commit: string, runId: string): Promise<void> {
  const dir = path.join(config.runsDir, runId);
  await mkdir(dir, { recursive: true });
  const tar = `${dir}.tar`;
  try {
    await git(["archive", "--format=tar", "-o", tar, commit], { cwd: repoDir(repositoryId) });
    await exec("tar", ["-xf", tar, "-C", dir, "--no-same-owner"]);
    await exec("chmod", ["-R", "a+rX,go-w", dir]);
  } finally {
    await rm(tar, { force: true });
  }
}

export const dropSnapshot = (runId: string) => rm(path.join(config.runsDir, runId), { recursive: true, force: true });

export async function clearStaleSnapshots(live: Set<string>): Promise<void> {
  for (const name of await readdir(config.runsDir).catch(() => [] as string[])) {
    if (!live.has(name.replace(/\.tar$/, ""))) await rm(path.join(config.runsDir, name), { recursive: true, force: true });
  }
}

/** Write files in an isolated worktree and commit them on their own branch. */
export async function commitCandidate(
  repositoryId: string, parent: string, branch: string, message: string, files: { path: string; content: string }[],
): Promise<string | null> {
  const cwd = repoDir(repositoryId);
  await mkdir(config.worktreesDir, { recursive: true });
  const dir = await mkdtemp(path.join(config.worktreesDir, "wt-"));
  try {
    await git(["worktree", "add", "-q", "--detach", "--force", dir, parent], { cwd });
    for (const file of files) {
      // A symlink in the repository must not redirect the write outside the worktree.
      let current = dir;
      for (const part of file.path.split("/")) {
        current = path.join(current, part);
        const stat = await lstat(current).catch(() => null);
        if (stat?.isSymbolicLink()) throw new PolicyViolation(`${file.path}: path contains a symbolic link`);
      }
      const existed = await lstat(current).catch(() => null);
      await mkdir(path.dirname(current), { recursive: true });
      await writeFile(current, file.content);
      if (!existed) await chmod(current, 0o644);
    }
    await git(["add", "-f", "--", ...files.map((f) => f.path)], { cwd: dir });
    if (!(await git(["diff", "--cached", "--name-only"], { cwd: dir })).trim()) return null;
    await git(["commit", "-q", "-m", message], { cwd: dir });
    const sha = (await git(["rev-parse", "HEAD"], { cwd: dir })).trim();
    await git(["update-ref", `refs/heads/${branch}`, sha], { cwd });
    return sha;
  } finally {
    await rm(dir, { recursive: true, force: true });
    await git(["worktree", "prune"], { cwd }).catch(() => {});
  }
}

export class PolicyViolation extends Error {}

export const metricLabel = (metric: MetricSpec) => `${metric.name} (${metric.unit}, ${metric.direction} is better)`;
