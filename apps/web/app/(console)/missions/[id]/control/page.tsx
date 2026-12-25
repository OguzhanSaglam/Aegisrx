"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ApprovalCard } from "@/components/approval";
import { EvidenceScale, Preparation } from "@/components/evidence";
import { Button, Section, Dialog, Empty, ErrorText, Field, Loading, Meter, Page, Status } from "@/components/ui";
import { api, num, remember, type Row, useAction, useLive, useQuery, words } from "@/lib/api";

const LIVE = ["planning", "researching", "implementing", "testing", "evaluating", "checkpointing", "continuing"];

export default function Control() {
  const { id } = useParams<{ id: string }>();
  const { data: m, error, reload } = useQuery<Row>(`/missions/${id}`, 10_000);
  const tasks = useQuery<{ items: Row[]; dependencies: Row[] }>(`/missions/${id}/tasks`);
  const experiments = useQuery<{ items: Row[] }>(`/missions/${id}/experiments`);
  const events = useQuery<{ items: Row[] }>(`/events?mission_id=${id}&limit=8`);
  const { busy, error: failed, run } = useAction();
  const [dialog, setDialog] = useState<"cancel" | "budget" | null>(null);
  useEffect(() => remember(id), [id]);
  const owner = useLive().user!.role === "owner";
  if (!m) return <Page title="Mission Control"><Loading error={error} /></Page>;

  const act = (name: string) => run(async () => {
    await api(`/missions/${id}/${name}`, "POST");
    await reload();
  });
  const live = LIVE.includes(m.status);
  const target = m.criteria.find((c: Row) => c.kind === "metric_ratio")?.target ?? null;
  const items = tasks.data?.items ?? [];
  const best = m.best?.speedup;
  const now = m.active_tasks[0];

  return (
    <Page
      title={m.title}
      sub={m.objective}
      actions={owner && <>
        {m.status === "draft" && <Button tone="primary" disabled={busy || m.repository.status !== "ready"} onClick={() => act("start")}>{["importing", "awaiting_approval"].includes(m.repository.status) ? "Preparing the repository" : "Draft the plan"}</Button>}
        {(live || m.status === "awaiting_approval") && <Button disabled={busy} onClick={() => act("pause")}>Pause</Button>}
        {["paused", "blocked"].includes(m.status) && <Button tone="primary" disabled={busy} onClick={() => act("resume")}>Resume</Button>}
        {m.status !== "draft" && <Button disabled={busy} onClick={() => act("checkpoints")}>Save checkpoint</Button>}
        {!["completed", "failed", "cancelled"].includes(m.status) && <Button tone="danger" disabled={busy} onClick={() => setDialog("cancel")}>Cancel</Button>}
      </>}
    >
      <ErrorText>{failed || (m.status === "draft" && m.repository.status === "failed" && `The repository could not be imported: ${m.repository.error}`)}</ErrorText>
      {m.approvals.map((a: Row) => <ApprovalCard key={a.id} approval={a} onDone={reload} />)}

      <div className="grid gap-x-10 gap-y-7 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
        <div>
          <p className="text-lg"><Status value={m.status} /></p>
          <p className="mt-1 max-w-[46ch] text-dim">{m.status_reason ?? "Nothing has run yet. The plan comes first, and you approve it before any code is executed."}</p>
          {now && <p className="mt-3">{now.agent} is working on: {now.title}.</p>}
          {m.next_action && live && <p className="mt-1 text-dim">Next: {m.next_action}</p>}
          {best && <p className="mt-6"><span className="figure text-[4.25rem] leading-none">{best.ratio.toFixed(2)}×</span><span className="mt-2 block max-w-[40ch] text-dim">the speed of the original code, measured. The 95% interval runs from {best.low.toFixed(2)}× to {best.high.toFixed(2)}×.</span></p>}
        </div>
        <div>
          <h2 className="mb-1">What counts as done</h2>
          <ul>{m.criteria.map((c: Row) => (
            <li key={c.id} className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-4 border-b border-line/60 py-3 last:border-0"><Status value={c.status} label={c.status === "pending" ? "Open" : undefined} /><span>{c.description}</span></li>
          ))}</ul>
        </div>
      </div>

      <Section title="Evidence" hint={experiments.data?.items.length ? undefined : "Every tested hypothesis gets a row here: the gates it passed and what was measured."}>
        {!tasks.data || !experiments.data ? <Loading error={tasks.error || experiments.error} /> : <>
          {experiments.data.items.length > 0 && <EvidenceScale experiments={experiments.data.items} tasks={items} target={target} />}
          {items.length > 0 && <div className={experiments.data.items.length ? "mt-9" : ""}><h3 className="mb-2">Preparation</h3><Preparation tasks={items} /></div>}
        </>}
      </Section>

      <div className="grid gap-x-10 gap-y-11 lg:grid-cols-2">
        <Section title="Latest runs">
          {m.latest_runs.length ? <table className="w-full"><tbody className="divide-y divide-line/60">{m.latest_runs.map((r: Row) => (
            <tr key={r.id}><td className="td"><Link className="link" href={`/runs/${r.id}`}>RUN-{r.number}</Link></td><td className="td w-full">{words(r.kind)} <span className="text-dim">on {r.variant}</span></td><td className="td pr-0! text-right">{r.mean !== null ? `${num(r.mean)} ${m.metric.unit}` : <Status value={r.status} />}</td></tr>
          ))}</tbody></table> : <Empty>No runs yet.</Empty>}
        </Section>
        <Section title="Budget" actions={owner && !["cancelled", "completed"].includes(m.status) && <button type="button" className="link" onClick={() => setDialog("budget")}>Change</button>}>
          <div className="grid gap-x-10 gap-y-6 pt-1 sm:grid-cols-2">
            <Meter label="Runtime" used={m.usage.runtime_s} limit={m.budget.max_runtime_s} unit=" s" />
            <Meter label="Runs" used={m.usage.runs} limit={m.budget.max_runs} />
            <Meter label="Hypotheses" used={m.usage.iterations} limit={m.budget.max_iterations} />
            <Meter label="Model tokens" used={m.usage.tokens} limit={m.budget.max_tokens} />
          </div>
        </Section>
      </div>
      <Section title="Log" actions={<Link className="link" href={`/timeline?mission=${id}`}>Full timeline</Link>}>
        <ol className="space-y-1.5">{events.data?.items.map((e) => <li key={e.id} className="grid grid-cols-[5rem_minmax(0,1fr)] gap-x-4"><time className="text-dim" dateTime={e.created_at}>{new Date(e.created_at).toLocaleTimeString("en-GB")}</time><span className="break-words">{e.message}</span></li>)}</ol>
      </Section>

      {dialog === "cancel" && <Dialog title={`Cancel ${m.key}?`} onClose={() => setDialog(null)}>
        <p>Running containers are removed and open tasks are closed. The record stays. A cancelled mission cannot be resumed.</p>
        <div className="mt-6 flex justify-end gap-2"><Button onClick={() => setDialog(null)}>Keep mission</Button><Button tone="danger" onClick={() => { setDialog(null); void act("cancel"); }}>Cancel mission</Button></div>
      </Dialog>}
      {dialog === "budget" && <BudgetDialog mission={m} onClose={() => setDialog(null)} onSaved={reload} />}
    </Page>
  );
}

function BudgetDialog({ mission, onClose, onSaved }: { mission: Row; onClose: () => void; onSaved: () => void }) {
  const [budget, setBudget] = useState<Row>(mission.budget);
  const { busy, error, run } = useAction();
  const save = async () => {
    const ok = await run(() => api(`/missions/${mission.id}`, "PATCH", { budget: Object.fromEntries(Object.entries(budget).map(([k, v]) => [k, Number(v)])) }));
    if (ok) {
      onSaved();
      onClose();
    }
  };
  return (
    <Dialog title="Change budget" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="grid gap-4 sm:grid-cols-2">
          {[["max_runtime_s", "Container runtime (s)"], ["max_runs", "Runs"], ["max_iterations", "Hypotheses to test"], ["max_tokens", "Model tokens"]].map(([k, label]) => <Field key={k} label={label}><input className="field" inputMode="numeric" value={budget[k]} onChange={(e) => setBudget({ ...budget, [k]: e.target.value })} /></Field>)}
        </div>
        <ErrorText>{error}</ErrorText>
        <p className="text-dim">The change is recorded in the timeline.{mission.status === "blocked" && " Resume the mission afterwards."}</p>
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Close</Button><Button type="submit" tone="primary" disabled={busy}>Save budget</Button></div>
      </form>
    </Dialog>
  );
}
