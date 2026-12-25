"use client";
import Link from "next/link";
import { Section, Empty, Loading, MissionPicker, Page, Ratio, Status } from "@/components/ui";
import { type Row, useQuery, when } from "@/lib/api";

const VERDICT: Record<string, [string, string]> = {
  complete: ["All mandatory criteria passed", "Every criterion below is linked to evidence for the accepted code."],
  target_reached: ["Target reached, mission not complete", "The metric target is met. At least one other mandatory criterion is still open."],
  continue: ["Keep going", "The evidence does not support completion yet."],
};

function Evaluation({ mission }: { mission: Row }) {
  const { data, error } = useQuery<Row>(`/missions/${mission.id}/evaluation`);
  if (!data) return <Loading error={error} />;
  const [title, text] = VERDICT[data.recommendation];
  return <>
    <Section title={title} hint={text}>
      <ul className="divide-y divide-line/60">{data.criteria.map((c: Row) => (
        <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3"><Status value={c.status} /><span className="min-w-0 flex-1 basis-64">{c.description}{!c.mandatory && <span className="text-dim"> (optional)</span>}</span>
          {c.evidence.ratio && <Ratio value={c.evidence} />}{c.evidence.run_id && <Link className="link" href={`/runs/${c.evidence.run_id}`}>Test run</Link>}{c.evidence.reviewer && <span className="text-dim">{c.evidence.reviewer}</span>}
        </li>))}</ul>
    </Section>
    <Section title="Unresolved risks">
      {data.unresolved_runs.length ? <ul className="space-y-2">{data.unresolved_runs.map((r: Row) => <li key={r.id}><Link className="link" href={`/runs/${r.id}`}>RUN-{r.number}</Link> <Status value={r.status} /> <span className="text-dim">{r.error}</span></li>)}</ul> : <p className="text-dim">No interrupted or timed-out runs. Results describe the benchmark workload only.</p>}
    </Section>
    <h2 className="pt-2 text-lg font-semibold">Verdicts</h2>
    {data.evaluations.length ? data.evaluations.map((v: Row) => (
      <Section key={v.id} title={`EXP-${v.experiment_number}`} hint={v.independent_variable} actions={<div className="flex gap-2"><Status value={v.verdict} />{v.experiment_status === "rolled_back" && <Status value="rolled_back" />}</div>}>
        <ul className="divide-y divide-line/60">{v.findings.map((f: Row) => (
          <li key={f.gate} className="flex flex-wrap items-start gap-x-4 gap-y-1 py-2.5"><span className="w-28"><Status value={f.passed === null ? "skipped" : f.passed ? "passed" : "failed"} label={f.passed === null ? "not reached" : undefined} /></span><span className="w-44 font-medium">{f.gate}</span><span className="min-w-0 flex-1 basis-64 text-dim">{f.detail}{f.run_ids?.length > 0 && <span className="ml-2">{[...new Set(f.run_ids as string[])].map((id, i) => <Link key={id} className="mr-2 link" href={`/runs/${id}`}>evidence {i + 1}</Link>)}</span>}</span></li>
        ))}</ul>
        <p className="mt-2 text-sm text-dim">{when(v.created_at)}</p>
      </Section>
    )) : <Section><Empty>No experiment has been evaluated yet.</Empty></Section>}
  </>;
}

export default function EvaluationPage() {
  return <Page title="Evaluation Center" sub="Gates, evidence and the completion verdict."><MissionPicker>{(m) => <Evaluation key={m.id} mission={m} />}</MissionPicker></Page>;
}
