"use client";
import { type FormEvent, useState } from "react";
import { Button, Section, Dialog, Empty, ErrorText, Field, Loading, MissionPicker, Page, Status } from "@/components/ui";
import { api, type Row, short, useAction, useQuery, when, words } from "@/lib/api";

const KINDS = [["decision", "Decisions"], ["finding", "Verified findings"], ["failed_approach", "Approaches that did not hold up"], ["procedure", "Reusable procedures"]];

function Memory({ mission }: { mission: Row }) {
  const memory = useQuery<{ items: Row[] }>(`/missions/${mission.id}/memory`);
  const checkpoints = useQuery<{ items: Row[] }>(`/missions/${mission.id}/checkpoints`);
  const [edit, setEdit] = useState<Row | null>(null);
  const [preview, setPreview] = useState<Row | null>(null);
  const [history, setHistory] = useState(false);
  const { busy, error, run } = useAction();
  if (!memory.data || !checkpoints.data) return <Loading error={memory.error || checkpoints.error} />;
  const items = memory.data.items.filter((i) => history || !i.superseded_by);
  const summary = memory.data.items.find((i) => i.kind === "summary" && !i.superseded_by);
  const entry = (i: Row) => (
    <li key={i.id} className={`py-3 first:pt-0 ${i.superseded_by ? "opacity-60" : ""}`}>
      <div className="flex items-start justify-between gap-3"><p className="font-medium">{i.title}</p>{!i.superseded_by && <button type="button" className="link shrink-0 text-sm" onClick={() => setEdit(i)}>Edit</button>}</div>
      <p className="mt-1 text-dim">{i.body}</p><p className="mt-1 text-sm text-dim">{words(i.author)}, {when(i.created_at)}{i.superseded_by && ", replaced by a newer version"}</p>
    </li>);
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const ok = await run(() => api(`/missions/${mission.id}/memory`, "POST", { kind: edit!.kind ?? f.get("kind"), title: f.get("title"), body: f.get("body"), supersedes_id: edit!.id ?? null }));
    if (ok) {
      setEdit(null);
      await memory.reload();
    }
  };
  return <>
    <Section title="Current summary" actions={<div className="flex flex-wrap items-center gap-3"><label className="flex items-center gap-2 text-dim"><input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} />Show older versions</label><Button onClick={() => setEdit({})}>Add entry</Button></div>}>
      {summary ? <><p className="max-w-4xl leading-relaxed">{summary.body}</p><button type="button" className="link mt-2 text-sm" onClick={() => setEdit(summary)}>Edit</button></> : <p className="text-dim">Written after the first experiment.</p>}
    </Section>
    {!edit && !preview && <ErrorText>{error}</ErrorText>}
    <div className="grid gap-x-12 gap-y-11 xl:grid-cols-2">{KINDS.map(([kind, title]) => {
      const list = items.filter((i) => i.kind === kind);
      return <Section key={kind} title={title}>{list.length ? <ul className="max-h-96 divide-y overflow-y-auto">{list.map(entry)}</ul> : <p className="text-dim">None yet.</p>}</Section>;
    })}</div>
    <Section title="Checkpoints" hint="A restore changes the accepted code and the queue. It never removes history.">
      {checkpoints.data.items.length ? <ul className="divide-y divide-line/60">{checkpoints.data.items.map((c) => (
        <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0"><div className="min-w-0 flex-1 basis-72"><p className="font-medium">v{c.version}, {c.reason}</p><p className="mt-0.5 line-clamp-2 text-dim">{c.summary}</p><p className="mt-0.5 text-sm text-dim">{when(c.created_at)}, tip <span className="font-mono">{short(c.snapshot.source.tip_commit)}</span>, next: {c.snapshot.next_action}</p></div>
          <Button disabled={busy} onClick={() => run(async () => setPreview(await api(`/checkpoints/${c.id}/restore-preview`, "POST")))}>Verify and preview</Button></li>
      ))}</ul> : <Empty>No checkpoints yet.</Empty>}
    </Section>
    {edit && <Dialog title={edit.id ? "Edit entry" : "Add entry"} onClose={() => setEdit(null)}><form className="space-y-4" onSubmit={save}>
      {!edit.id && <Field label="Kind"><select className="field" name="kind">{KINDS.map(([k]) => <option key={k} value={k}>{words(k)}</option>)}</select></Field>}
      <Field label="Title"><input className="field" name="title" defaultValue={edit.title} required /></Field><Field label="Text"><textarea className="field" name="body" rows={6} defaultValue={edit.body} required /></Field>
      {edit.id && <p className="text-dim">The older version stays visible in the history.</p>}<ErrorText>{error}</ErrorText>
      <div className="flex justify-end gap-2"><Button onClick={() => setEdit(null)}>Close</Button><Button type="submit" tone="primary" disabled={busy}>Save</Button></div>
    </form></Dialog>}
    {preview && <Dialog title={`Checkpoint v${preview.checkpoint.version}`} onClose={() => setPreview(null)}>
      <ul className="space-y-2">{preview.checks.map((c: Row) => <li key={c.name} className="flex items-center gap-3"><Status value={c.ok ? "passed" : "failed"} />{c.name}</li>)}</ul>
      <h3 className="mt-5 font-medium">What restoring would change</h3>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-dim"><li>Accepted code: <code>{short(preview.changes.tip_from)}</code> to <code>{short(preview.changes.tip_to)}</code></li><li>{preview.changes.experiments_after.length ? `${preview.changes.experiments_after.map((e: Row) => `EXP-${e.number}`).join(", ")} would be set aside; their hypotheses become open again` : "No later experiments"}</li></ul>
      {!preview.restorable && <p className="mt-4 text-warn">{preview.valid ? "Pause the mission to restore this checkpoint." : "This checkpoint cannot be restored."}</p>}
      <ErrorText>{error}</ErrorText>
      <div className="mt-6 flex justify-end gap-2"><Button onClick={() => setPreview(null)}>Close</Button><Button tone="danger" disabled={!preview.restorable || busy} onClick={() => run(async () => { await api(`/checkpoints/${preview.checkpoint.id}/restore`, "POST"); setPreview(null); })}>Restore</Button></div>
    </Dialog>}
  </>;
}

export default function MemoryPage() {
  return <Page title="Memory" sub="What the mission knows, and the points it can return to."><MissionPicker>{(m) => <Memory key={m.id} mission={m} />}</MissionPicker></Page>;
}
