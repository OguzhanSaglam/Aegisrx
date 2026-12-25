"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button, Section, ErrorText, Facts, Field, Loading, Page } from "@/components/ui";
import { api, remember, type Row, useAction, useQuery } from "@/lib/api";

const START = {
  title: "", objective: "", outcome: "", repository_id: "", execution_profile_id: "",
  metric_name: "latency_ms", metric_unit: "ms", direction: "lower", target: "1.2", target_on: true, correctness: true, review: true,
  allowed: "src/**", protected: "tests/**\nbench/**", exclusions: "",
  minutes: "15", max_runs: "60", max_tokens: "500000", max_iterations: "8", trials: "20", warmups: "2", code_approval: false,
};
const STEPS = ["Objective", "Metric and criteria", "Limits", "Review"];
const lines = (v: string) => v.split("\n").map((s) => s.trim()).filter(Boolean);

export default function NewMission() {
  const router = useRouter();
  const repositories = useQuery<{ items: Row[] }>("/repositories");
  const profiles = useQuery<{ items: Row[] }>("/execution-profiles");
  const [step, setStep] = useState(0);
  const [form, setForm] = useState(START);
  const { busy, error, run, setError } = useAction();
  const set = (key: keyof typeof START) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const check = (key: "target_on" | "correctness" | "review" | "code_approval") => (e: { target: { checked: boolean } }) => setForm((f) => ({ ...f, [key]: e.target.checked }));

  useEffect(() => {
    const repo = repositories.data?.items.find((r) => r.status === "ready");
    const profile = profiles.data?.items[0];
    setForm((f) => ({ ...f, repository_id: f.repository_id || repo?.id || "", execution_profile_id: f.execution_profile_id || profile?.id || "", }));
  }, [repositories.data, profiles.data]);

  if (repositories.data && !repositories.data.items.some((r) => r.status === "ready")) return <Page title="New mission"><p className="max-w-[60ch]">A mission needs a repository with a test and a benchmark command. <Link className="link" href="/settings">Connect one in Settings</Link>, then come back.</p></Page>;
  if (!repositories.data || !profiles.data) return <Page title="New mission"><Loading error={repositories.error || profiles.error} /></Page>;

  const problem = [
    form.title.trim().length < 3 ? "Give the mission a title." : form.objective.trim().length < 10 ? "Describe the objective in at least 10 characters." : !form.repository_id ? "Choose a repository." : "",
    !form.metric_name || !form.metric_unit ? "Name the metric and its unit." : form.target_on && !(Number(form.target) > 1) ? "The target must be above 1." : !form.target_on && !form.correctness ? "Choose at least one metric or correctness criterion." : "",
    !lines(form.allowed).length ? "Allow at least one path." : [form.minutes, form.max_runs, form.max_iterations, form.trials].some((v) => !(Number(v) > 0)) ? "Limits must be positive numbers." : "",
    "",
  ][step];
  const save = (start: boolean) => run(async () => {
    const mission = await api("/missions", "POST", {
      title: form.title, objective: form.objective, outcome: form.outcome, repository_id: form.repository_id, execution_profile_id: form.execution_profile_id,
      metric: { name: form.metric_name, unit: form.metric_unit, direction: form.direction },
      constraints: { allowed_paths: lines(form.allowed), protected_paths: lines(form.protected), exclusions: form.exclusions },
      budget: { max_runtime_s: Math.round(Number(form.minutes) * 60), max_runs: Number(form.max_runs), max_tokens: Number(form.max_tokens), max_iterations: Number(form.max_iterations) },
      trials: Number(form.trials), warmups: Number(form.warmups), approval_policy: { require_code_approval: form.code_approval },
      criteria: [
        ...(form.target_on ? [{ kind: "metric_ratio", target: Number(form.target), description: `${form.metric_name} at least ${form.target}× better than the original baseline (lower bound of the 95% interval)` }] : []),
        ...(form.correctness ? [{ kind: "correctness", description: "The full test suite passes on the accepted code" }] : []),
        ...(form.review ? [{ kind: "human_review", description: "A person reviewed the final diff" }] : []),
      ],
    });
    remember(mission.id);
    if (start) await api(`/missions/${mission.id}/start`, "POST");
    router.push(`/missions/${mission.id}/control`);
  });
  const repo = repositories.data.items.find((r) => r.id === form.repository_id);
  const next = () => {
    if (problem) return setError(problem);
    setError("");
    setStep(step + 1);
  };

  return (
    <Page title="New mission" sub="Nothing runs until you approve the plan.">
      <ol className="flex flex-wrap gap-2" aria-label="Steps">
        {STEPS.map((s, i) => <li key={s} aria-current={i === step ? "step" : undefined} className={`rounded-(--radius-control) px-3 py-1.5 ${i === step ? "bg-raised font-semibold" : i < step ? "" : "text-dim"}`}>{i + 1}. {s}</li>)}
      </ol>
      <Section sheet className="max-w-3xl">
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); step < 3 ? next() : void save(true); }}>
          {step === 0 && <>
            <Field label="Title"><input className="field" value={form.title} onChange={set("title")} maxLength={120} autoFocus /></Field>
            <Field label="Objective" hint="What should improve, and what must stay the same?"><textarea className="field" rows={3} value={form.objective} onChange={set("objective")} /></Field>
            <Field label="Desired outcome (optional)"><textarea className="field" rows={2} value={form.outcome} onChange={set("outcome")} /></Field>
            <Field label="Repository" hint={repo ? <>Tests: <code>{repo.test_cmd}</code>, Benchmark: <code>{repo.bench_cmd}</code></> : "Connect one in Settings."}>
              <select className="field" value={form.repository_id} onChange={set("repository_id")}>{repositories.data.items.map((r) => <option key={r.id} value={r.id} disabled={r.status !== "ready"}>{r.name}{r.status !== "ready" ? ` (${r.status})` : ""}</option>)}</select>
            </Field>
            <Field label="Execution profile"><select className="field" value={form.execution_profile_id} onChange={set("execution_profile_id")}>{profiles.data.items.map((p) => <option key={p.id} value={p.id}>{p.name}: {p.cpus} CPU, {p.memory_mb} MB, {p.timeout_s} s per run</option>)}</select></Field>
          </>}
          {step === 1 && <>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Metric name" hint="As printed by the benchmark"><input className="field font-mono" value={form.metric_name} onChange={set("metric_name")} /></Field>
              <Field label="Unit"><input className="field" value={form.metric_unit} onChange={set("metric_unit")} /></Field>
              <Field label="Better is"><select className="field" value={form.direction} onChange={set("direction")}><option value="lower">lower</option><option value="higher">higher</option></select></Field>
            </div>
            <fieldset className="space-y-3">
              <legend className="mb-2 font-medium">Acceptance criteria</legend>
              <div className="flex flex-wrap items-center gap-3"><label className="flex items-center gap-2"><input type="checkbox" checked={form.target_on} onChange={check("target_on")} />Improve the metric by at least</label><input aria-label="Target ratio" className="field w-24!" inputMode="decimal" value={form.target} onChange={set("target")} disabled={!form.target_on} /><span>× over the baseline</span></div>
              <label className="flex items-center gap-2"><input type="checkbox" checked={form.correctness} onChange={check("correctness")} />All tests pass on the accepted code</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={form.review} onChange={check("review")} />A person reviews the final result</label>
            </fieldset>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Trials per variant" hint="More trials make small effects visible."><input className="field" inputMode="numeric" value={form.trials} onChange={set("trials")} /></Field>
              <Field label="Warmup trials" hint="Recorded but left out of the statistics."><input className="field" inputMode="numeric" value={form.warmups} onChange={set("warmups")} /></Field>
            </div>
          </>}
          {step === 2 && <>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Agents may change" hint="One pattern per line"><textarea className="field font-mono" rows={3} value={form.allowed} onChange={set("allowed")} /></Field>
              <Field label="Protected paths" hint="Keep tests and benchmarks here."><textarea className="field font-mono" rows={3} value={form.protected} onChange={set("protected")} /></Field>
            </div>
            <Field label="Exclusions (optional)" hint="Given to the agents as guidance; paths are enforced, this text is not."><input className="field" value={form.exclusions} onChange={set("exclusions")} /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Container runtime (minutes)"><input className="field" inputMode="decimal" value={form.minutes} onChange={set("minutes")} /></Field>
              <Field label="Runs"><input className="field" inputMode="numeric" value={form.max_runs} onChange={set("max_runs")} /></Field>
              <Field label="Hypotheses to test"><input className="field" inputMode="numeric" value={form.max_iterations} onChange={set("max_iterations")} /></Field>
              <Field label="Model tokens"><input className="field" inputMode="numeric" value={form.max_tokens} onChange={set("max_tokens")} /></Field>
            </div>
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.code_approval} onChange={check("code_approval")} />Ask me before each verified code change is accepted</label>
          </>}
          {step === 3 && <Facts items={[
            ["Title", form.title], ["Repository", repo?.name], ["Objective", form.objective],
            ["Criteria", [form.target_on && `≥ ${form.target}× ${form.metric_name}`, form.correctness && "tests pass", form.review && "human review"].filter(Boolean).join(", ")],
            ["Writable paths", <code key="a">{lines(form.allowed).join(", ")}</code>], ["Protected paths", <code key="p">{lines(form.protected).join(", ") || "none"}</code>],
            ["Limits", `${form.minutes} min, ${form.max_runs} runs, ${form.max_iterations} hypotheses`], ["Network", "Off for every run"],
          ]} />}
          <ErrorText>{error}</ErrorText>
          <div className="flex flex-wrap justify-between gap-2 border-t pt-4">
            <Button disabled={step === 0 || busy} onClick={() => { setError(""); setStep(step - 1); }}>Back</Button>
            <div className="flex flex-wrap gap-2">
              {step === 3 && <Button disabled={busy} onClick={() => void save(false)}>Save draft</Button>}
              <Button key={step === 3 ? "start" : "next"} type="submit" tone="primary" disabled={busy}>{step === 3 ? "Create and plan" : "Next"}</Button>
            </div>
          </div>
        </form>
      </Section>
    </Page>
  );
}
