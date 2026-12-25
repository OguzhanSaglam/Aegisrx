"use client";
import Link from "next/link";
import { useState } from "react";
import { Section, Empty, Loading, MissionPicker, Page, Ratio, Samples, Status } from "@/components/ui";
import { num, type Row, short, useQuery, when } from "@/lib/api";

function Benchmarks({ mission }: { mission: Row }) {
  const { data, error } = useQuery<{ suites: Row[]; runs: Row[] }>(`/benchmarks?mission_id=${mission.id}`);
  const [pick, setPick] = useState<{ a?: string; b?: string }>({});
  const runs = data?.runs ?? [];
  const latest = runs.find((r) => r.variant === "candidate" && r.decision === "accepted") ?? runs.find((r) => r.variant === "candidate");
  const b = runs.find((r) => r.id === pick.b)?.id ?? latest?.id;
  const a = runs.find((r) => r.id === pick.a)?.id ?? runs.find((r) => r.variant === "baseline" && r.experiment_number === latest?.experiment_number)?.id ?? runs.at(-1)?.id;
  const compare = useQuery<Row>(a && b && a !== b ? `/benchmarks/compare?control=${a}&candidate=${b}` : null);
  if (!data) return <Loading error={error} />;
  if (!runs.length) return <Section><Empty>No successful benchmark run yet.</Empty></Section>;
  const option = (r: Row) => <option key={r.id} value={r.id}>RUN-{r.number}, {r.variant}{r.experiment_number ? `, EXP-${r.experiment_number}` : ", first baseline"}, {num(r.summary.mean)} {r.metric.unit}</option>;
  const c = compare.data;
  return <>
    <Section title="Compare two runs">
      <div className="grid gap-4 md:grid-cols-2">
        <label><span className="mb-1.5 block font-medium">Control</span><select className="field" value={a} onChange={(e) => setPick({ ...pick, a: e.target.value })}>{runs.map(option)}</select></label>
        <label><span className="mb-1.5 block font-medium">Candidate</span><select className="field" value={b} onChange={(e) => setPick({ ...pick, b: e.target.value })}>{runs.map(option)}</select></label>
      </div>
      <div className="mt-5">{a === b ? <p className="text-dim">Choose two different runs.</p> : !c ? <Loading error={compare.error} /> : <>
        {c.warnings.map((w: string) => <p key={w} role="alert" className="mb-3 border-l-2 border-warn pl-3 text-warn">{w}</p>)}
        <Samples unit={c.metric.unit} rows={[{ name: "baseline", label: `RUN-${c.control.number}`, values: c.control.values, mean: c.control.summary.mean, stddev: c.control.summary.stddev }, { name: "candidate", label: `RUN-${c.candidate.number}`, values: c.candidate.values, mean: c.candidate.summary.mean, stddev: c.candidate.summary.stddev }]} />
        <p className="mt-4 flex flex-wrap items-center gap-3 text-lg"><Ratio value={c.speedup} /><Status value={c.compatible ? "passed" : "interrupted"} label={c.compatible ? "same environment and suite" : "not comparable"} /></p>
      </>}</div>
    </Section>
    <Section title="Benchmark runs"><div className="overflow-x-auto"><table className="w-full"><thead className="border-b"><tr>{["Run", "Variant", "Gate", "Mean", "Median", "Std. dev.", "n", "Outliers", "Commit", "Environment", "When"].map((h) => <th key={h} scope="col" className="th">{h}</th>)}</tr></thead><tbody className="divide-y divide-line/60">{runs.map((r) => (
      <tr key={r.id}><td className="td"><Link className="link" href={`/runs/${r.id}`}>RUN-{r.number}</Link></td><td className="td">{r.variant}</td><td className="td">{r.variant === "candidate" && r.decision ? <Status value={r.decision} /> : <span className="text-dim">control</span>}</td>{[r.summary.mean, r.summary.median, r.summary.stddev].map((v, i) => <td key={i} className="td">{num(v)}</td>)}<td className="td">{r.summary.n}</td><td className="td">{r.summary.outliers}</td><td className="td font-mono text-[13px]">{short(r.commit_sha)}</td><td className="td font-mono text-[13px]">{r.env_fingerprint.slice(0, 8)}</td><td className="td whitespace-nowrap text-dim">{when(r.started_at)}</td></tr>
    ))}</tbody></table></div></Section>
    <Section title="Suites" hint="A suite version is the hash of its files and command.">
      <ul className="space-y-3">{data.suites.map((s) => <li key={s.id}><p><span className="font-mono">{s.suite_hash}</span>, {s.repository}</p><p className="text-dim"><code>{s.command}</code>, files: {s.paths.join(", ")}</p></li>)}</ul>
    </Section>
  </>;
}

export default function BenchmarksPage() {
  return <Page title="Benchmark Center" sub="Raw samples, spread and compatibility before any ratio."><MissionPicker>{(m) => <Benchmarks key={m.id} mission={m} />}</MissionPicker></Page>;
}
