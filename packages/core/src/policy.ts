import path from "node:path";

export interface Constraints {
  allowed_paths: string[];
  protected_paths: string[];
  exclusions: string;
}

const toRegex = (glob: string) => {
  const pattern = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${pattern}$`);
};

export const matches = (file: string, globs: string[]) => globs.some((glob) => toRegex(glob).test(file));

/** Returns the reason a path may not be written, or null when it is allowed. */
export function writeViolation(file: string, constraints: Constraints): string | null {
  if (!file || file.includes("\0") || file.includes("\\") || path.posix.isAbsolute(file)) return `${file}: invalid path`;
  const clean = path.posix.normalize(file);
  if (clean !== file || clean === ".." || clean.startsWith("../")) return `${file}: path must be relative and normalized`;
  if (clean.split("/").some((part) => part.toLowerCase() === ".git")) return `${file}: git metadata is protected`;
  if (matches(clean, constraints.protected_paths)) return `${file}: protected path`;
  if (!matches(clean, constraints.allowed_paths)) return `${file}: outside the allowed paths`;
  return null;
}

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
];
const ASSIGNMENT = /\b((?:[A-Za-z0-9]+[_-])*(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\s*[:=]\s*["']?)([^\s"']{8,})/gi;
const URL_CREDENTIAL = /([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi;

export function redact(text: string, env: NodeJS.ProcessEnv = process.env): string {
  let out = text;
  for (const [name, value] of Object.entries(env)) {
    if (name.startsWith("AEGIS_SECRET_") && value && value.length >= 6) out = out.split(value).join("[REDACTED]");
  }
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, "[REDACTED]");
  return out.replace(ASSIGNMENT, "$1[REDACTED]").replace(URL_CREDENTIAL, "$1[REDACTED]@");
}

export const containsSecret = (text: string) => SECRET_PATTERNS.some((pattern) => text.search(pattern) >= 0);

export interface MetricSpec {
  name: string;
  unit: string;
  direction: "lower" | "higher";
}

/** Parse `AEGIS_METRIC {json}` lines of one trial. Duplicate names are refused: code under test may be forging them. */
export function parseMetrics(output: string): { name: string; value: number; unit: string }[] {
  const found = new Map<string, { name: string; value: number; unit: string }>();
  for (const line of output.split("\n")) {
    if (!line.startsWith("AEGIS_METRIC ")) continue;
    let parsed: any;
    try {
      parsed = JSON.parse(line.slice(13));
    } catch {
      throw new Error("malformed AEGIS_METRIC line");
    }
    const { name, value, unit } = parsed ?? {};
    if (typeof name !== "string" || typeof unit !== "string" || typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error("AEGIS_METRIC needs name, finite value and unit");
    }
    if (found.has(name)) throw new Error(`metric ${name} was reported more than once in a trial`);
    found.set(name, { name, value, unit });
  }
  return [...found.values()];
}
