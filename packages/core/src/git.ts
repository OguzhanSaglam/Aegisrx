import { execFile } from "node:child_process";
import path from "node:path";
import { config } from "./config.ts";

const SAFE = [
  "--no-pager", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "safe.directory=*",
  "-c", "user.name=AEGIS-RX", "-c", "user.email=agent@aegis.local", "-c", "commit.gpgsign=false",
  "-c", "protocol.ext.allow=never",
];

/** Run git without a shell, hooks, pagers, user configuration or prompts. */
export function git(args: string[], options: { cwd?: string; maxBuffer?: number; timeout?: number; env?: Record<string, string> } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...SAFE, ...args],
      {
        cwd: options.cwd,
        maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
        timeout: options.timeout ?? 60_000,
        env: {
          PATH: process.env.PATH, HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_TERMINAL_PROMPT: "0", LC_ALL: "C.UTF-8", HTTPS_PROXY: process.env.HTTPS_PROXY, SSL_CERT_FILE: process.env.SSL_CERT_FILE, NO_PROXY: process.env.NO_PROXY, ...options.env,
        } as NodeJS.ProcessEnv,
      },
      (error, stdout, stderr) => (error ? reject(new Error(`git ${args[0]} failed: ${stderr.trim() || error.message}`)) : resolve(stdout)),
    );
  });
}

export const repoDir = (repositoryId: string) => path.join(config.reposDir, `${repositoryId}.git`);

const assertCommit = (value: string) => {
  if (!/^[0-9a-f]{40}$/.test(value)) throw new Error("invalid commit id");
  return value;
};

export async function listFiles(repositoryId: string, commit: string): Promise<{ path: string; size: number }[]> {
  const out = await git(["ls-tree", "-r", "-l", "-z", assertCommit(commit)], { cwd: repoDir(repositoryId) });
  return out
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [meta, file] = line.split("\t");
      const [, type, , size] = meta.split(/\s+/);
      return { path: file, size: Number(size), type };
    })
    .filter((entry) => entry.type === "blob")
    .map(({ path: file, size }) => ({ path: file, size }));
}

export const readFileAt = (repositoryId: string, commit: string, file: string) =>
  git(["cat-file", "blob", `${assertCommit(commit)}:${file}`], { cwd: repoDir(repositoryId), maxBuffer: 2 * 1024 * 1024 });

export const diff = (repositoryId: string, from: string, to: string) =>
  git(["diff", "--no-ext-diff", "--no-textconv", "--no-color", assertCommit(from), assertCommit(to)], { cwd: repoDir(repositoryId) });

export const commitExists = (repositoryId: string, commit: string) =>
  git(["cat-file", "-e", `${assertCommit(commit)}^{commit}`], { cwd: repoDir(repositoryId) }).then(() => true, () => false);

export async function history(repositoryId: string, ref: string, limit = 50) {
  const out = await git(["log", `-${limit}`, "--format=%H%x1f%an%x1f%aI%x1f%s", assertCommit(ref)], { cwd: repoDir(repositoryId) });
  return out.split("\n").filter(Boolean).map((line) => {
    const [sha, author, date, subject] = line.split("\x1f");
    return { sha, author, date, subject };
  });
}

export async function branches(repositoryId: string) {
  const out = await git(["for-each-ref", "--format=%(refname:short)%1f%(objectname)", "refs/heads"], { cwd: repoDir(repositoryId) });
  return out.split("\n").filter(Boolean).map((line) => {
    const [name, sha] = line.split("\x1f");
    return { name, sha };
  });
}

/** Accepted commits as a mailbox that `git am` applies to the original repository. */
export const formatPatch = (repositoryId: string, from: string, to: string) =>
  git(["format-patch", "--stdout", "--no-signature", "--no-ext-diff", "--no-textconv", `${assertCommit(from)}..${assertCommit(to)}`], { cwd: repoDir(repositoryId) });
