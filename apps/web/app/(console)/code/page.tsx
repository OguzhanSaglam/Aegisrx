"use client";
import { useState } from "react";
import { Button, Section, Dialog, DiffView, Empty, ErrorText, Loading, MissionPicker, Page, Status } from "@/components/ui";
import { api, type Row, short, useAction, useQuery, when } from "@/lib/api";

function Code({ mission: listed }: { mission: Row }) {
  const { data: m, error, reload } = useQuery<Row>(`/missions/${listed.id}`);
  const experiments = useQuery<{ items: Row[] }>(`/missions/${listed.id}/experiments`);
  const repo = m?.repository;
  const base = m?.baseline_commit ?? repo?.head_commit;
  const [choice, setChoice] = useState("tip");
  const [tab, setTab] = useState<"changes" | "files" | "history">("changes");
  const [file, setFile] = useState("");
  const [confirm, setConfirm] = useState<Row | null>(null);
  const { busy, error: failed, run } = useAction();
  const candidates = (experiments.data?.items ?? []).filter((e) => e.candidate_commit);
  const picked = candidates.find((e) => e.id === choice);
  const to = picked?.candidate_commit ?? m?.tip_commit ?? base;
  const from = picked?.parent_commit ?? base;
  const at = repo?.status === "ready" && to ? `/repositories/${repo.id}` : null;
  const diff = useQuery<{ diff: string }>(at && tab === "changes" ? `${at}/diff?from=${from}&to=${to}` : null);
  const tree = useQuery<{ items: Row[] }>(at && tab === "files" ? `${at}/tree?commit=${to}` : null);
  const path = tree.data?.items.some((f) => f.path === file) ? file : (tree.data?.items[0]?.path ?? "");
  const content = useQuery<{ content: string | null }>(at && tab === "files" && path ? `${at}/file?commit=${to}&path=${encodeURIComponent(path)}` : null);
  const log = useQuery<{ items: Row[] }>(at && tab === "history" ? `${at}/commits?ref=${to}` : null);
  if (!m) return <Loading error={error} />;
  if (!at) return <Section><Empty>The repository is {repo.status.replaceAll("_", " ")}.</Empty></Section>;
  const newest = candidates.find((e) => e.status === "decided" && e.decision === "accepted" && e.candidate_commit === m.tip_commit);
  const canRoll = newest && ["paused", "blocked", "awaiting_approval"].includes(m.status);
  return <>
    <Section className="border-0! pt-0!">
      <div className="flex flex-wrap items-end gap-4">
        <label className="min-w-0 flex-1 basis-72"><span className="mb-1.5 block font-medium">Version</span>
          <select className="field" value={choice} onChange={(e) => setChoice(e.target.value)}><option value="tip">Accepted code {short(m.tip_commit ?? base)}, compared with the original</option>{candidates.map((e) => <option key={e.id} value={e.id}>EXP-{e.number} {short(e.candidate_commit)}: {e.decision ?? "open"}</option>)}</select>
        </label>
        {m.tip_commit && m.tip_commit !== m.baseline_commit && <a href={`/api/v1/missions/${m.id}/patch`} download className="inline-flex min-h-10 items-center rounded-(--radius-control) bg-ink px-4 font-medium text-bg hover:opacity-85">Download accepted patch</a>}
        {newest && <Button tone="danger" disabled={!canRoll || busy} title={canRoll ? undefined : "Pause the mission first"} onClick={() => setConfirm(newest)}>Roll back EXP-{newest.number}</Button>}
      </div>
      <p className="mt-3 flex flex-wrap items-center gap-3 text-dim"><span className="font-mono text-[13px]">{short(from)} to {short(to)}</span>{picked && <><span className="font-mono text-[13px]">{picked.branch}</span>Tests: {picked.comparison?.correctness ? <Status value={picked.comparison.correctness} /> : "not run"}</>}</p>
      <ErrorText>{failed}</ErrorText>
    </Section>
    <div role="tablist" aria-label="Code views" className="flex gap-2">{(["changes", "files", "history"] as const).map((t) => <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`min-h-10 rounded-(--radius-control) px-4 font-medium ${tab === t ? "bg-raised text-ink" : "text-dim hover:bg-raised/50"}`}>{t[0].toUpperCase() + t.slice(1)}</button>)}</div>
    {tab === "changes" && (diff.data ? <DiffView text={diff.data.diff} /> : <Loading error={diff.error} />)}
    {tab === "files" && (tree.data ? <div className="grid gap-5 lg:grid-cols-[260px_1fr]">
      <Section><ul className="max-h-72 overflow-y-auto lg:max-h-[70vh]">{tree.data.items.map((f) => <li key={f.path}><button type="button" aria-current={f.path === path} onClick={() => setFile(f.path)} className={`flex min-h-9 w-full items-center gap-2 rounded-(--radius-control) text-left font-mono text-[13px] ${f.path === path ? "font-semibold" : "text-dim hover:text-ink"}`}><span className="break-all">{f.path}</span></button></li>)}</ul></Section>
      {content.data ? content.data.content === null ? <Section><Empty>Binary file.</Empty></Section> : <pre tabIndex={0} aria-label={path} className="max-h-[70vh] min-w-0 overflow-auto border-y py-3 font-mono text-[13px] leading-6">{content.data.content.replace(/\n$/, "").split("\n").map((l, i) => <span key={i} className="block w-max min-w-full pr-4"><span aria-hidden className="mr-4 inline-block w-12 text-right text-dim/60 select-none">{i + 1}</span>{l || " "}</span>)}</pre> : <Loading error={content.error} />}
    </div> : <Loading error={tree.error} />)}
    {tab === "history" && (log.data ? <Section><ul className="divide-y divide-line/60">{log.data.items.map((c) => <li key={c.sha} className="py-2.5"><p>{c.subject}</p><p className="text-sm text-dim"><span className="font-mono">{short(c.sha)}</span>, {c.author}, {when(c.date)}</p></li>)}</ul></Section> : <Loading error={log.error} />)}
    {confirm && <Dialog title={`Roll back EXP-${confirm.number}?`} onClose={() => setConfirm(null)}>
      <p>The accepted code returns to <code>{short(confirm.parent_commit)}</code> and the criteria are checked again. The experiment, its runs and the commit stay on record.</p>
      <div className="mt-6 flex justify-end gap-2"><Button onClick={() => setConfirm(null)}>Keep change</Button><Button tone="danger" onClick={() => { const id = confirm.id; setConfirm(null); void run(async () => { await api(`/experiments/${id}/rollback`, "POST"); await reload(); }); }}>Roll back</Button></div>
    </Dialog>}
  </>;
}

export default function CodePage() {
  return <Page title="Code" sub="Every candidate lives on its own branch. Your original branch is never modified."><MissionPicker>{(m) => <Code key={m.id} mission={m} />}</MissionPicker></Page>;
}
