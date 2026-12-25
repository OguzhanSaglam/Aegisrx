import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { config, type Row } from "@aegis/core";
import path from "node:path";

export const docker = (args: string[], timeout = 30_000): Promise<string> =>
  new Promise((resolve, reject) =>
    execFile("docker", args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) =>
      error ? reject(new Error(`docker ${args[0]}: ${stderr.trim() || error.message}`)) : resolve(stdout.trim()),
    ),
  );

export const containerName = (runId: string) => `aegis-run-${runId}`;

export async function removeContainer(runId: string): Promise<void> {
  await docker(["rm", "-f", containerName(runId)]).catch(() => {});
  const left = await docker(["ps", "-aq", "--filter", `name=^/?${containerName(runId)}$`]);
  if (left) throw new Error(`container ${containerName(runId)} could not be removed`);
}

export const imageDigest = (image: string) => docker(["image", "inspect", "--format", "{{.Id}}", image]);

// Runs inside the container. The nonce keeps ordinary program output from looking like harness markers.
const HARNESS = `
echo "::$N env-begin"
echo "os=$(. /etc/os-release 2>/dev/null; echo "$PRETTY_NAME")"
echo "kernel=$(uname -srm)"
echo "cpu=$(sed -n 's/^model name[^:]*: //p' /proc/cpuinfo | head -n 1)"
echo "python=$(python3 -V 2>/dev/null)"
echo "node=$(node -v 2>/dev/null)"
echo "packages=$(python3 -m pip freeze 2>/dev/null | sha256sum | cut -c 1-16)"
echo "accelerator=$(nvidia-smi --query-gpu=name,driver_version --format=csv,noheader 2>/dev/null || echo none)"
echo "::$N env-end"
i=0; rc=0
while [ "$i" -lt "$TRIALS" ]; do
  echo "::$N trial $i"
  (unset N; exec sh -c "$COMMAND"); rc=$?
  [ "$rc" -eq 0 ] || break
  i=$((i+1))
done
echo "::$N end"
echo "mem=$(cat /sys/fs/cgroup/memory.peak 2>/dev/null || cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes 2>/dev/null)"
echo "cpu_us=$(sed -n 's/^usage_usec //p' /sys/fs/cgroup/cpu.stat 2>/dev/null)"
echo "cpu_ns=$(cat /sys/fs/cgroup/cpuacct/cpuacct.usage 2>/dev/null)"
exit "$rc"
`;

export interface SandboxResult {
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  oom: boolean;
  truncated: boolean;
  stdout: string;
  stderr: string;
  environment: Record<string, string>;
  trials: string[];
  usage: { peak_memory_bytes: number | null; cpu_ms: number | null };
}

const MAX_OUTPUT = 2 * 1024 * 1024;
const pairs = (block: string) =>
  Object.fromEntries(block.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]));

export function sandboxArgs(run: { id: string; command: string; trials: number; seed: number }, profile: Row, nonce: string): string[] {
  const mount = config.runsVolume
    ? `type=volume,src=${config.runsVolume},dst=/workspace,volume-subpath=${run.id},readonly`
    : `type=bind,src=${path.join(config.runsDir, run.id)},dst=/workspace,readonly`;
  return [
    "run", "--name", containerName(run.id), "--label", `aegis.run=${run.id}`, "--pull", "never", "--log-driver", "none",
    "--network", "none", "--read-only", "--tmpfs", `/tmp:rw,exec,nosuid,nodev,mode=1777,size=${profile.tmpfs_mb}m`,
    "--mount", mount, "--workdir", "/workspace", "--user", "65534:65534",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--memory", `${profile.memory_mb}m`, "--memory-swap", `${profile.memory_mb}m`, "--cpus", String(profile.cpus),
    "--pids-limit", String(profile.pids), "--ulimit", "nofile=1024:1024", "--ulimit", "core=0",
    "--env", `N=${nonce}`, "--env", `COMMAND=${run.command}`, "--env", `TRIALS=${run.trials}`, "--env", `AEGIS_SEED=${run.seed}`,
    "--env", "PYTHONDONTWRITEBYTECODE=1", "--env", "PYTHONHASHSEED=0", "--env", "HOME=/tmp", "--env", "LC_ALL=C.UTF-8",
    "--entrypoint", "/bin/sh", profile.image, "-c", HARNESS,
  ];
}

export async function runSandbox(
  run: { id: string; command: string; trials: number; seed: number },
  profile: Row,
  timeoutMs: number,
  signal: AbortSignal,
  onOutput: (tail: string) => void,
): Promise<SandboxResult> {
  signal.throwIfAborted();
  const nonce = randomBytes(12).toString("hex");
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  let truncated = false;
  // Only the variables the docker CLI needs. Worker secrets never reach the child process.
  const env = Object.fromEntries(["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONFIG"].filter((k) => process.env[k]).map((k) => [k, process.env[k]!]));
  const child = spawn("docker", sandboxArgs(run, profile, nonce), { stdio: ["ignore", "pipe", "pipe"], env: env as any });
  const kill = () => void docker(["kill", containerName(run.id)]).catch(() => child.kill("SIGKILL"));
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, timeoutMs);
  signal.addEventListener("abort", kill, { once: true });

  const collect = (chunk: Buffer, isErr: boolean) => {
    if (truncated) return;
    if (isErr) stderr += chunk.toString("utf8");
    else stdout += chunk.toString("utf8");
    if (stdout.length + stderr.length > MAX_OUTPUT) {
      truncated = true;
      kill();
    }
    onOutput((stdout.slice(-3000) + stderr.slice(-1500)).replaceAll(nonce, "aegis"));
  };
  child.stdout.on("data", (c) => collect(c, false));
  child.stderr.on("data", (c) => collect(c, true));

  try {
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    const state = await docker(["inspect", "--format", "{{.State.OOMKilled}}", containerName(run.id)]).catch(() => null);
    // 125 means docker itself failed, so nothing was measured.
    if (state === null || (exitCode === 125 && !stdout.includes(nonce))) throw new Error(`sandbox could not start: ${stderr.trim().slice(0, 500)}`);

    const mark = `::${nonce} `;
    const [, envBlock = "", rest = ""] = stdout.split(new RegExp(`^${mark}env-(?:begin|end)\\n`, "m"));
    const [body, tail = ""] = rest.split(`${mark}end\n`);
    const tailPairs = pairs(tail);
    const cpu = tailPairs.cpu_us ? Number(tailPairs.cpu_us) / 1000 : tailPairs.cpu_ns ? Number(tailPairs.cpu_ns) / 1e6 : null;
    return {
      exitCode, timedOut, truncated, aborted: signal.aborted, oom: state === "true",
      stdout: stdout.replaceAll(nonce, "aegis"), stderr,
      environment: pairs(envBlock),
      trials: body.split(new RegExp(`^${mark}trial \\d+\\n`, "m")).slice(1),
      usage: { peak_memory_bytes: Number(tailPairs.mem) || null, cpu_ms: cpu && Math.round(cpu) },
    };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", kill);
    await removeContainer(run.id);
  }
}
