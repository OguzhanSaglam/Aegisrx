"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button, Empty, ErrorText, Facts, Loading, MissionPicker, Page, Samples, Section, Status } from "@/components/ui";
import { api, ms, num, type Row, short, useAction, useQuery } from "@/lib/api";

function Lab({ mission }: { mission: Row }) {
  const { data, error, reload } = useQuery<{ items: Row[]; runs: Row[] }>(`/missions/${mission.id}/experiments`);
  const [selected, setSelected] = useState<string | null>(useSearchParams().get("exp"));
  const { busy, error: failed, run } = useAction();
  if (!data) return <Loading error={error} />;
  const e = data.items.find((x) => x.id === selected) ?? data.items[0];
  if (!e) return <><Section><Empty>No experiments yet. The baseline comes first.</Empty></Section>{data.runs.length > 0 && <Runs title="Baseline runs" runs={data.runs} />}</>;
  const runs = data.runs.filter((r) => r.experiment_id === e.id);
  const c = e.comparison;
  const queue = (variant: string, kind: string) => run(async () => {
    await api(`/experiments/${e.id}/runs`, "POST", { variant, kind });
    await reload();
  });
  const sample = (variant: "baseline" | "parent" | "candidate", label: string) => {
    const own = data.runs.filter((x) => c.runs[variant].includes(x.id)).reverse();
    return { name: variant, label: <>{label}<span className="block text-sm">{own.map((r) => <Link key={r.id} className="link mr-3 text-dim" href={`/runs/${r.id}`}>RUN-{r.number}</Link>)}</span></>, values: own.flatMap((r) => r.values as number[]), mean: c.summaries[variant].mean, stddev: c.summaries[variant].stddev };
  };
  const samples = c?.runs ? [sample("baseline", "Original"), ...(c.runs.parent[0] !== c.runs.baseline[0] ? [sample("parent", "Accepted before")] : []), sample("candidate", "This candidate")] : [];
  return (
    <div className="grid gap-x-12 gap-y-10 xl:grid-cols-[17rem_minmax(0,1fr)]">
      <nav aria-label="Experiments"><ul className="border-t max-xl:max-h-72 max-xl:overflow-y-auto">{data.items.map((x) => (
        <li key={x.id} className="border-b border-line/60"><button type="button" onClick={() => setSelected(x.id)} aria-current={x.id === e.id} className={`block w-full py-3 text-left ${x.id === e.id ? "" : "text-dim hover:text-ink"}`}>
          <span className="flex justify-between gap-2 text-sm"><span className={x.id === e.id ? "font-semibold" : ""}>EXP-{x.number}</span><Status value={x.status === "rolled_back" ? "rolled_back" : (x.decision ?? (x.status === "awaiting_approval" ? "awaiting_approval" : x.status === "running" ? "running" : "pending"))} label={x.decision === "inconclusive" && x.status !== "rolled_back" ? "No clear gain" : undefined} /></span>
          <span className="mt-1 line-clamp-2 block">{x.independent_variable}</span>
        </button></li>))}</ul></nav>
      <div className="min-w-0 space-y-11">
        <div>
          <h2 className="max-w-[60ch] text-2xl! leading-tight">{e.independent_variable}</h2>
          <p className="mt-3 max-w-[72ch] text-dim">Predicted: {e.prediction}</p>
          <p className="mt-1 max-w-[72ch]">{e.decision_reason ?? "Not decided yet."}</p>
        </div>
        {samples.length > 0 && <Section title="Every trial, on one scale" hint={`Each hairline is one trial, the tall mark is the mean. ${e.metric.name}, ${e.metric.direction} is better.`}>
          <Samples unit={e.metric.unit} rows={samples} />
          <dl className="mt-8 grid gap-8 sm:grid-cols-2">{[["over the original code", c.vs_baseline], ["over the code accepted before", c.vs_parent]].map(([label, v]: any) => <div key={label} className="flex flex-col-reverse"><dt className="mt-1 text-dim">{label}<br />95% interval {v.low.toFixed(2)}× to {v.high.toFixed(2)}×</dt><dd className="figure text-4xl">{v.ratio.toFixed(2)}×</dd></div>)}</dl>
          <p className="mt-5 max-w-[72ch] text-sm text-dim">Measured in two sessions with the order mirrored, which separately gave {c.sessions?.map((x: any) => `${x.ratio.toFixed(2)}×`).join(" and ")} over the code accepted before. A change is kept only if the interval is above 1 in both.</p>
          {!c.environment_match && <p className="mt-4 text-warn">The environments differ, so this comparison cannot be accepted.</p>}
        </Section>}
        <Section title="Setup"><Facts items={[
          ["Question", e.question], ["Sampling", `Two sessions of ${e.trials} trials after ${e.warmups} warmups for every variant, in mirrored order`],
          ["Commits", <span key="c"><code>{short(e.baseline_commit)}</code> original, <code>{short(e.parent_commit)}</code> accepted before, <code>{short(e.candidate_commit)}</code> candidate</span>],
          ["Correctness", c?.correctness ? <Status key="s" value={c.correctness} /> : "Not tested"],
        ]} /></Section>
        <Runs title="Runs" runs={runs} actions={e.candidate_commit && !["draft", "paused", "cancelled"].includes(mission.status) && <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={() => queue("candidate", "test")}>Test again</Button><Button disabled={busy} onClick={() => queue("candidate", "benchmark")}>Measure again</Button></div>} />
        <ErrorText>{failed}</ErrorText>
      </div>
    </div>
  );
}

function Runs({ title, runs, actions }: { title: string; runs: Row[]; actions?: React.ReactNode }) {
  return (
    <Section title={title} actions={actions}>
      {runs.length ? <div className="overflow-x-auto"><table className="w-full"><thead className="border-b"><tr>{["Run", "Variant", "Kind", "Result", "Mean", "Commit", "Environment", "Duration"].map((h) => <th key={h} scope="col" className="th">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-line/60">{runs.map((r) => (
          <tr key={r.id}><td className="td"><Link className="link" href={`/runs/${r.id}`}>RUN-{r.number}</Link></td><td className="td">{r.variant}</td><td className="td">{r.kind}</td><td className="td"><Status value={r.status} /></td><td className="td">{r.summary ? num(r.summary.mean) : ""}</td><td className="td"><code>{short(r.commit_sha)}</code></td><td className="td"><code>{r.env_fingerprint?.slice(0, 8)}</code></td><td className="td">{ms(r.duration_ms)}</td></tr>
        ))}</tbody></table></div> : <Empty>No runs yet.</Empty>}
    </Section>
  );
}

export default function ExperimentsPage() {
  return <Page title="Experiment Lab" sub="Controlled runs with frozen inputs and results."><MissionPicker>{(m) => <Lab key={m.id} mission={m} />}</MissionPicker></Page>;
}
