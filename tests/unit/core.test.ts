import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTIVE, canonical, canTransition, containsSecret, MISSION_STATES, parseMetrics, parseOutput, priorityScore, redact, speedup, summarize, tCritical, TERMINAL, writeViolation } from "@aegis/core";
import { applyPlay } from "../../packages/core/src/builtin.ts";
import { sandboxArgs } from "../../apps/worker/src/sandbox.ts";
import { readFileSync } from "node:fs";

test("terminal states cannot be left and drafts cannot skip approval", () => {
  for (const from of TERMINAL) for (const to of MISSION_STATES) assert.equal(canTransition(from, to), false);
  assert.equal(canTransition("draft", "researching"), false);
  assert.equal(canTransition("planning", "researching"), false);
  for (const state of ACTIVE) assert.ok(canTransition(state, "paused") && canTransition(state, "cancelled"));
});

test("summary statistics match a hand-checked example", () => {
  const s = summarize([2, 4, 4, 4, 5, 5, 7, 9]);
  assert.equal(s.mean, 5);
  assert.equal(s.median, 4.5);
  assert.ok(Math.abs(s.stddev - 2.13809) < 1e-4);
  assert.equal(summarize([10, 10, 11, 10, 10, 50]).outliers, 1);
});

test("speedup is above 1 when the candidate is better, for both directions", () => {
  const slow = [100, 102, 98, 101, 99];
  const fast = [50, 51, 49, 50, 50];
  const lower = speedup(slow, fast, "lower");
  assert.ok(Math.abs(lower.ratio - 2) < 0.01 && lower.low > 1.9 && lower.high < 2.1);
  assert.ok(speedup(fast, slow, "higher").ratio > 1.9);
  assert.ok(speedup(fast, slow, "lower").high < 1);
});

test("identical noisy samples are not called an improvement", () => {
  const r = speedup([100, 140, 90, 120, 95], [98, 135, 92, 118, 97], "lower");
  assert.ok(r.low < 1 && r.high > 1);
  assert.throws(() => speedup([1], [1, 2], "lower"));
  assert.equal(tCritical(11), 2.228);
});

test("write policy blocks escapes, protected files and git metadata", () => {
  const c = { allowed_paths: ["src/**", "lib/*.py"], protected_paths: ["src/secret/**"], exclusions: "" };
  assert.equal(writeViolation("src/a/b.py", c), null);
  assert.equal(writeViolation("lib/x.py", c), null);
  for (const bad of ["../x", "/etc/passwd", "src/../tests/x", "src/secret/k", "lib/deep/x.py", "src/.git/config", "src\\x", "", "tests/a.py", "src/a\0b"]) assert.ok(writeViolation(bad, c), bad);
});

test("secrets are redacted by value, by pattern and by assignment", () => {
  const out = redact("key=ghp_abcdefghijklmnopqrstuvwxyz0123456789 my-very-secret password: hunter2hunter2 https://u:pw123456@h/x", { AEGIS_SECRET_A: "my-very-secret" });
  for (const leak of ["ghp_", "my-very-secret", "hunter2", "pw123456"]) assert.ok(!out.includes(leak), leak);
  assert.ok(containsSecret("-----BEGIN PRIVATE KEY-----\nabc"));
  assert.equal(redact("tokens = tokenize(text)", {}), "tokens = tokenize(text)");
});

test("forged or malformed metrics are refused", () => {
  const line = 'AEGIS_METRIC {"name":"t","value":1.5,"unit":"ms"}';
  assert.deepEqual(parseMetrics(`noise\n${line}\n`), [{ name: "t", value: 1.5, unit: "ms" }]);
  assert.throws(() => parseMetrics(`${line}\n${line}`), /more than once/);
  assert.throws(() => parseMetrics('AEGIS_METRIC {"name":"t","value":"1","unit":"ms"}'));
});

test("model output must match the schema of its role", () => {
  assert.deepEqual(parseOutput("reviewer", '<think>{x}</think>```json\n{"approve":true,"summary":"ok","findings":[]}\n```').approve, true);
  assert.throws(() => parseOutput("reviewer", '{"approve":"yes"}'), /schema/);
  assert.throws(() => parseOutput("engineer", "I did it!"), /no JSON/);
});

test("the sandbox has no network, no capabilities and a read-only root", () => {
  const args = sandboxArgs({ id: "r1", command: "x", trials: 1, seed: 0 }, { memory_mb: 64, cpus: 1, pids: 16, tmpfs_mb: 8, image: "i" }, "n").join(" ");
  for (const flag of ["--network none", "--read-only", "--cap-drop ALL", "no-new-privileges", "--user 65534:65534", "--memory 64m", "--pids-limit 16"]) assert.ok(args.includes(flag), flag);
  assert.ok(!args.includes("docker.sock") && !args.includes("--privileged"));
});

test("hypothesis order and canonical JSON are stable", () => {
  assert.ok(priorityScore({ impact: 0.9, confidence: 0.8, cost: 0.3, risk: 0.3 }) > priorityScore({ impact: 0.5, confidence: 0.6, cost: 0.4, risk: 0.3 }));
  assert.equal(canonical({ b: [1, { d: null, c: "x" }], a: 2 }), '{"a":2,"b":[1,{"c":"x","d":null}]}');
});

test("playbook patches apply to the sample", () => {
  const source = readFileSync(new URL("../../samples/textindex/textindex/core.py", import.meta.url), "utf8");
  for (const ref of ["ascii-regex-tokenizer", "dict-term-counts", "heap-top-k", "unicode-regex-tokenizer"]) assert.notEqual(applyPlay(ref, source).content, source);
  let combined = source;
  for (const ref of ["heap-top-k", "dict-term-counts", "unicode-regex-tokenizer"]) combined = applyPlay(ref, combined).content;
  assert.match(combined, /import heapq[\s\S]*import re/);
  assert.throws(() => applyPlay("unknown", source));
});
