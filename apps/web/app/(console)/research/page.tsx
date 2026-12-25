"use client";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import { Basis, Button, Section, Dialog, Empty, ErrorText, Field, Loading, MissionPicker, Page, Status } from "@/components/ui";
import { api, type Row, useAction, useQuery, when, words } from "@/lib/api";

function Research({ mission }: { mission: Row }) {
  const { data, error, reload } = useQuery<Row>(`/missions/${mission.id}/research`);
  const [dialog, setDialog] = useState<"hypothesis" | "source" | "note" | null>(null);
  const { busy, error: failed, run } = useAction();
  if (!data) return <Loading error={error} />;
  const submit = (path: string, build: (f: FormData) => Row) => (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = build(new FormData(e.currentTarget));
    void run(async () => {
      await api(`/missions/${mission.id}/${path}`, "POST", body);
      setDialog(null);
      await reload();
    });
  };
  const footer = <><ErrorText>{failed}</ErrorText><div className="flex justify-end gap-2"><Button onClick={() => setDialog(null)}>Close</Button><Button type="submit" tone="primary" disabled={busy}>Add</Button></div></>;
  return <>
    <Section title="Hypotheses" hint="Ranked by impact × confidence, divided by cost and risk. These four values are estimates." actions={<Button tone="primary" onClick={() => setDialog("hypothesis")}>Add hypothesis</Button>}>
      {!dialog && <ErrorText>{failed}</ErrorText>}
      {data.hypotheses.length ? <ul className="divide-y divide-line/60">{data.hypotheses.map((h: Row) => (
        <li key={h.id} className="py-4 first:pt-1">
          <div className="flex flex-wrap items-center gap-2"><Status value={h.status} label={h.status === "proposed" ? "untested" : undefined} />{h.experiment_number && <Link className="font-mono text-xs link" href={`/experiments?mission=${mission.id}`}>EXP-{h.experiment_number}</Link>}<span className="text-sm text-dim">score {h.score.toFixed(2)}, {words(h.author)}{h.proposed_files ? `, ${h.proposed_files.length} file(s) attached` : ""}</span>
            {h.status === "proposed" && !["completed", "cancelled", "failed"].includes(mission.status) && <Button className="ml-auto min-h-8!" disabled={busy || h.priority > 0} onClick={() => run(async () => { await api(`/missions/${mission.id}/experiments`, "POST", { hypothesis_id: h.id }); await reload(); })}>{h.priority > 0 ? "Next in line" : "Test next"}</Button>}
          </div>
          <p className="mt-2 font-medium">{h.statement}</p>
          {h.rationale && <p className="mt-1 text-dim">{h.rationale}</p>}
          <p className="mt-1 text-dim">Prediction: {h.prediction}</p>
          {h.decision_reason && <p className="mt-2 ">{h.decision_reason}</p>}
        </li>))}</ul> : <Empty>No hypotheses yet. They appear after the baseline is measured, or you can add one.</Empty>}
    </Section>
    <div className="grid gap-x-12 gap-y-11 xl:grid-cols-2">
      <Section title="Claims, questions and notes" actions={<Button onClick={() => setDialog("note")}>Add note</Button>}>
        {data.notes.length ? <ul className="divide-y divide-line/60">{data.notes.map((n: Row) => (
          <li key={n.id} className="py-3 first:pt-0"><p className="flex flex-wrap items-center gap-2 text-sm text-dim"><span className="font-medium text-ink capitalize">{n.kind}</span><Basis value={n.basis} />{n.run_number && <Link className="link" href={`/runs/${n.run_id}`}>RUN-{n.run_number}</Link>}{n.source_title && <span>from {n.source_title}</span>}<span>{words(n.author)}</span></p><p className="mt-1">{n.body}</p></li>
        ))}</ul> : <Empty>Nothing recorded yet.</Empty>}
      </Section>
      <Section title="Sources" hint="Identified by address and content hash, so the same content is stored once." actions={<Button onClick={() => setDialog("source")}>Add source</Button>}>
        {data.sources.length ? <ul className="divide-y divide-line/60">{data.sources.map((s: Row) => (
          <li key={s.id} className="py-3 first:pt-0"><p className="font-medium">{s.kind === "url" ? <a className="hover:underline" href={s.url} target="_blank" rel="noreferrer noopener">{s.title}</a> : s.title}</p><p className="mt-0.5 truncate font-mono text-sm text-dim">{s.content_sha256 ? `sha256 ${s.content_sha256.slice(0, 16)}` : s.url}</p><p className="mt-0.5 text-sm text-dim">{s.trust}, {when(s.retrieved_at)}</p></li>
        ))}</ul> : <Empty>No sources yet.</Empty>}
      </Section>
    </div>
    {dialog === "source" && <Dialog title="Add source" onClose={() => setDialog(null)}><form className="space-y-4" onSubmit={submit("sources", (f) => Object.fromEntries(f))}>
      <Field label="URL"><input className="field" name="url" type="url" required /></Field><Field label="Title"><input className="field" name="title" required /></Field><Field label="Trust note" hint="Why should this be believed, and how far?"><input className="field" name="trust" required /></Field>{footer}
    </form></Dialog>}
    {dialog === "note" && <Dialog title="Add note" onClose={() => setDialog(null)}><form className="space-y-4" onSubmit={submit("notes", (f) => ({ kind: f.get("kind"), body: f.get("body"), source_id: f.get("source_id") || null }))}>
      <Field label="Kind"><select className="field" name="kind"><option>note</option><option>question</option><option>claim</option></select></Field><Field label="Text"><textarea className="field" name="body" rows={4} required /></Field>
      <Field label="Source (optional)"><select className="field" name="source_id"><option value="">None</option>{data.sources.map((s: Row) => <option key={s.id} value={s.id}>{s.title}</option>)}</select></Field>{footer}
    </form></Dialog>}
    {dialog === "hypothesis" && <HypothesisDialog mission={mission} onClose={() => setDialog(null)} onSaved={reload} />}
  </>;
}

function HypothesisDialog({ mission, onClose, onSaved }: { mission: Row; onClose: () => void; onSaved: () => void }) {
  const detail = useQuery<Row>(`/missions/${mission.id}`);
  const repo = detail.data?.repository;
  const commit = detail.data?.tip_commit ?? repo?.head_commit;
  const tree = useQuery<{ items: Row[] }>(commit ? `/repositories/${repo.id}/tree?commit=${commit}` : null);
  const [path, setPath] = useState("");
  const [content, setContent] = useState("");
  const { busy, error, run } = useAction();
  const load = (file: string) => run(async () => {
    const data = file ? await api(`/repositories/${repo.id}/file?commit=${commit}&path=${encodeURIComponent(file)}`) : null;
    if (data && data.content === null) throw new Error("This is a binary file.");
    setPath(file);
    setContent(data?.content ?? "");
  });
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const ok = await run(() => api(`/missions/${mission.id}/hypotheses`, "POST", {
      statement: f.get("statement"), prediction: f.get("prediction"), rationale: f.get("rationale"),
      ...Object.fromEntries(["impact", "confidence", "cost", "risk"].map((k) => [k, Number(f.get(k))])), ...(path ? { files: [{ path, content }] } : {}),
    }));
    if (ok) {
      onSaved();
      onClose();
    }
  };
  return (
    <Dialog title="Add hypothesis" onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <Field label="Statement" hint="One change, stated so that a measurement can prove it wrong."><textarea className="field" name="statement" rows={2} required minLength={5} /></Field>
        <Field label="Prediction"><input className="field" name="prediction" required /></Field>
        <Field label="Rationale (optional)"><input className="field" name="rationale" /></Field>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{["impact", "confidence", "cost", "risk"].map((k) => <Field key={k} label={k[0].toUpperCase() + k.slice(1)}><input className="field" name={k} type="number" min={0} max={1} step={0.1} defaultValue={0.5} /></Field>)}</div>
        <Field label="Your own patch (optional)" hint="Pick a file to edit. Without a patch, the Engineer agent writes the code.">
          <select className="field" value={path} onChange={(e) => void load(e.target.value)}><option value="">Let the agent write it</option>{tree.data?.items.map((t) => <option key={t.path}>{t.path}</option>)}</select>
        </Field>
        {path && <textarea aria-label={`Content of ${path}`} className="field font-mono text-[13px] leading-6" rows={14} spellCheck={false} value={content} onChange={(e) => setContent(e.target.value)} />}
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Close</Button><Button type="submit" tone="primary" disabled={busy}>Add hypothesis</Button></div>
      </form>
    </Dialog>
  );
}

export default function ResearchPage() {
  return <Page title="Research" sub="What is known, where it comes from, and what to test next."><MissionPicker>{(m) => <Research key={m.id} mission={m} />}</MissionPicker></Page>;
}
