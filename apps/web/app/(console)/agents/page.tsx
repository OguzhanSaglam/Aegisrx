"use client";
import { type FormEvent, useState } from "react";
import { Button, Section, Empty, ErrorText, Field, Loading, Page, Status } from "@/components/ui";
import { api, ms, num, type Row, useAction, useQuery, when } from "@/lib/api";

export default function Agents() {
  const { data, error, reload } = useQuery<{ items: Row[]; sessions: Row[]; tasks: Row[] }>("/agents");
  const providers = useQuery<{ items: Row[] }>("/providers");
  const [selected, setSelected] = useState("");
  if (!data || !providers.data) return <Page title="Agents"><Loading error={error || providers.error} /></Page>;
  const a = data.items.find((x) => x.id === selected) ?? data.items.find((x) => x.role === "engineer")!;
  const noModel = data.items.some((x) => x.uses_model && x.provider_kind === "builtin");
  return (
    <Page title="Agents" sub="Roles are permission profiles. Several roles can share one model.">
      {noModel && <p className="max-w-[78ch] border-l-2 border-warn pl-3 text-warn">No language model is connected to some roles. Missions still plan, test and measure, but you supply the hypotheses and patches. Connect a model in Settings to let the agents propose them.</p>}
      <div className="grid gap-x-12 gap-y-11 xl:grid-cols-2">
        <Section title="Roster"><ul>{data.items.map((x) => (
          <li key={x.id} className="border-b border-line/60 last:border-0"><button type="button" onClick={() => setSelected(x.id)} aria-current={x.id === a.id} className={`grid w-full grid-cols-[1fr_auto] gap-x-4 gap-y-1 py-3 text-left ${x.id === a.id ? "" : "text-dim hover:text-ink"}`}>
            <span className="font-medium">{x.name}</span><span>{x.current ? <Status value="running" /> : <span className="text-sm text-dim">idle</span>}</span>
            <span className="text-dim">{x.current ? x.current.title : x.uses_model ? `${x.provider_name}${x.provider_kind === "builtin" ? "" : `, ${x.model}`}` : "Deterministic service, no model calls"}</span><span className="text-right text-sm text-dim">{x.tasks_verified} verified, {x.tasks_failed} failed</span>
          </button></li>))}</ul></Section>
        <Detail key={`${a.id}-${a.version}`} agent={a} providers={providers.data.items} onSaved={reload} sessions={data.sessions.filter((s) => s.agent_id === a.id)} tasks={data.tasks.filter((t) => t.role === a.role)} />
      </div>
    </Page>
  );
}

function Detail({ agent: a, providers, sessions, tasks, onSaved }: { agent: Row; providers: Row[]; sessions: Row[]; tasks: Row[]; onSaved: () => void }) {
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      await api(`/agents/${a.id}`, "PATCH", { system_prompt: f.get("system_prompt"), provider_id: f.get("provider_id"), token_budget: Number(f.get("token_budget")) });
      onSaved();
    });
  };
  return (
    <div className="space-y-5">
      <Section title={a.name} hint={`Configuration version ${a.version}`}>
        <p className="mb-4 flex flex-wrap gap-x-4">{a.permissions.map((p: string) => <code key={p} className="text-dim">{p}</code>)}</p>
        {a.uses_model ? <form className="space-y-4" onSubmit={submit}>
          <Field label="Instructions" hint="Output format and data-handling rules are added by the system and cannot be edited."><textarea className="field" name="system_prompt" rows={4} defaultValue={a.system_prompt} required minLength={10} /></Field>
          <div className="grid gap-4 sm:grid-cols-2"><Field label="Provider"><select className="field" name="provider_id" defaultValue={a.provider_id}>{providers.map((p) => <option key={p.id} value={p.id}>{p.name}, {p.model}</option>)}</select></Field><Field label="Token budget per mission"><input className="field" name="token_budget" inputMode="numeric" defaultValue={a.token_budget} /></Field></div>
          <ErrorText>{error}</ErrorText><Button type="submit" tone="primary" disabled={busy}>Save as version {a.version + 1}</Button>
        </form> : <p className="text-dim">{a.system_prompt}</p>}
      </Section>
      <Section title="Task history">{tasks.length ? <ul className="max-h-80 divide-y overflow-y-auto">{tasks.slice(0, 30).map((t) => <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5"><Status value={t.status} label={t.result?.rejected ? "gate failed" : undefined} /><span className="min-w-0 flex-1 basis-48">{t.title}</span><span className="text-sm text-dim">{when(t.finished_at)}</span>{(t.result?.rejected || t.error) && <p className="basis-full text-dim">{t.result?.rejected ?? t.error}</p>}</li>)}</ul> : <Empty>No finished tasks yet.</Empty>}</Section>
      {a.uses_model && <Section title="Model sessions">{sessions.length ? <ul className="max-h-96 divide-y overflow-y-auto">{sessions.map((s) => <li key={s.id} className="py-2.5"><details><summary className="flex flex-wrap items-center gap-x-3 gap-y-1"><Status value={s.status} /><span>{s.provider_kind === "builtin" ? "Built-in rules" : s.model}</span><span className="text-sm text-dim">prompt v{s.prompt_version}, {num(s.tokens_in + s.tokens_out)} tokens, {ms(s.duration_ms)}, {when(s.created_at)}</span></summary><pre className="mt-2 max-h-72 overflow-auto border-y py-3 font-mono text-xs whitespace-pre-wrap">{s.error ?? JSON.stringify(s.output, null, 2)}</pre></details></li>)}</ul> : <Empty>No model calls yet.</Empty>}</Section>}
    </div>
  );
}
