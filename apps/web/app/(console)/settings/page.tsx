"use client";
import { type FormEvent, useState } from "react";
import { Button, Section, Dialog, Empty, ErrorText, Facts, Field, Loading, Page, Status } from "@/components/ui";
import { api, type Row, useAction, useLive, useQuery, when } from "@/lib/api";
import { Password, People } from "./people";

type Kind = "repository" | "profile" | "provider";
const PATHS: Record<Kind, string> = { repository: "/repositories", profile: "/execution-profiles", provider: "/providers" };

export default function Settings() {
  const system = useQuery<Row>("/system", 10_000);
  const repositories = useQuery<{ items: Row[] }>("/repositories");
  const profiles = useQuery<{ items: Row[] }>("/execution-profiles");
  const providers = useQuery<{ items: Row[] }>("/providers");
  const owner = useLive().user!.role === "owner";
  const [dialog, setDialog] = useState<Kind | null>(null);
  const [edited, setEdited] = useState<Row | null>(null);
  const [source, setSource] = useState("git");
  const { busy, error, run, setError } = useAction();
  const [done, setDone] = useState("");
  const s = system.data;
  if (!s || !repositories.data || !profiles.data || !providers.data) return <Page title="Settings"><Loading error={system.error || repositories.error || profiles.error || providers.error} /></Page>;

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim();
    const body = dialog === "repository"
      ? { name: text("name"), source_type: source, source_ref: text("source_ref"), token_env: (source === "git" && text("token_env")) || null, test_cmd: text("test_cmd"), bench_cmd: text("bench_cmd"), profile_cmd: text("profile_cmd") || null, suite_paths: text("suite_paths").split(",").map((p) => p.trim()).filter(Boolean) }
      : dialog === "profile"
        ? { name: text("name"), image: text("image"), ...Object.fromEntries(["memory_mb", "cpus", "pids", "tmpfs_mb", "timeout_s"].map((k) => [k, Number(text(k))])) }
        : { name: text("name"), base_url: text("base_url"), model: text("model"), api_key_env: text("api_key_env") || null, allow_repository_content: f.get("allow") === "on", max_input_chars: Number(text("max_input_chars")) };
    const ok = await run(() => (edited ? api(`${PATHS[dialog!]}/${edited.id}`, "PATCH", dialog === "repository" ? Object.fromEntries(Object.entries(body).filter(([k]) => !["name", "source_type", "source_ref"].includes(k))) : body) : api(PATHS[dialog!], "POST", body)));
    if (ok) {
      setDialog(null);
      await Promise.all([repositories.reload(), profiles.reload(), providers.reload()]);
    }
  };
  const open = (kind: Kind, row: Row | null = null) => {
    setError("");
    setDone("");
    setEdited(row);
    if (kind === "repository") setSource(row?.source_type ?? "git");
    setDialog(kind);
  };
  const add = (kind: Kind) => owner && <Button onClick={() => open(kind)}>Add {kind}</Button>;
  const reloadAll = () => Promise.all([repositories.reload(), profiles.reload(), providers.reload()]);
  return (
    <Page title="Settings" sub="Repositories, sandboxes, models and system health.">
      <Section title="System health" hint={`Version ${s.version}. Network policy for runs: ${s.network_policy}`}>
        {s.workers.length ? <ul className="mb-5 space-y-3">{s.workers.map((w: Row) => <li key={w.id} className="flex flex-wrap items-center gap-x-3 gap-y-1"><Status value={w.online ? "online" : "offline"} /><span className="font-mono text-[13px]">{w.id}</span><span className="text-dim">{w.info.cpus} CPUs, {w.info.memory_mb} MB, {w.info.image_digest ? `image ${w.info.image}` : "worker image missing"}, seen {when(w.heartbeat_at)}</span></li>)}</ul> : <p className="mb-5 text-warn">No worker is connected. Missions wait until one starts.</p>}
        <Facts items={[["Tasks", `${s.queue.running} running, ${s.queue.pending} waiting`], ["Artifacts", `${s.storage.artifacts} records, ${(s.storage.bytes / 1024).toFixed(0)} KB, kept until deleted by an operator`], ["Highest runtime per mission", `${s.limits.max_runtime_s} s`], ["Highest memory per run", `${s.limits.max_memory_mb} MB`]]} />
      </Section>
      <Section title="Repositories" hint="AEGIS-RX works on its own copy and never writes to your source. Synchronize to use newer commits in new missions." actions={add("repository")}>
        <ul className="divide-y divide-line/60">{repositories.data.items.map((r) => <li key={r.id} className="py-3 first:pt-0"><p className="flex flex-wrap items-center gap-2"><span className="font-medium">{r.name}</span><Status value={r.status} />{r.head_commit && <span className="font-mono text-sm text-dim">{r.head_commit.slice(0, 8)}</span>}</p><p className="mt-1 text-dim">Tests <code>{r.test_cmd}</code>, Benchmark <code>{r.bench_cmd}</code></p>{r.error && <p className="mt-1 text-bad">{r.error}</p>}
          {owner && r.source_type !== "sample" && <p className="mt-2 flex flex-wrap gap-4"><button type="button" className="link" disabled={busy || !["ready", "failed"].includes(r.status)} onClick={() => run(async () => { await api(`/repositories/${r.id}/sync`, "POST"); await reloadAll(); })}>{r.head_commit ? "Synchronize" : "Try again"}</button><button type="button" className="link" onClick={() => open("repository", r)}>Edit commands</button>{r.synced_at && <span className="text-dim">Last synchronized {when(r.synced_at)}</span>}</p>}</li>)}{!repositories.data.items.length && <li><Empty>Connect the first repository to start measuring.</Empty></li>}</ul>
      </Section>
      <Section title="Execution profiles" actions={add("profile")}>
        <ul className="divide-y divide-line/60">{profiles.data.items.map((p) => <li key={p.id} className="py-3 first:pt-0"><p className="font-medium">{p.name}</p><p className="mt-0.5 text-dim"><code>{p.image}</code>, {p.cpus} CPU, {p.memory_mb} MB, {p.pids} processes, {p.tmpfs_mb} MB scratch, {p.timeout_s} s, no network</p></li>)}</ul>
      </Section>
      <Section title="Model providers" hint="Any OpenAI-compatible endpoint, for example Ollama or vLLM." actions={add("provider")}>
        {done && <p role="status" className="mb-3 text-ok">{done}</p>}{!dialog && <ErrorText>{error}</ErrorText>}
        <ul className="divide-y divide-line/60">{providers.data.items.map((p) => <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0"><div><p className="font-medium">{p.name}</p><p className="mt-0.5 text-dim">{p.kind === "builtin" ? "No language model. Plans and checks run; a person supplies the ideas and patches." : <>{p.model} at <code>{p.base_url}</code>, key {p.api_key_env ? <code>{p.api_key_env}</code> : "none"}, repository content {p.allow_repository_content ? "allowed" : "not allowed"}, up to {p.max_input_chars.toLocaleString("en-US")} characters per request</>}</p>{p.check_status && <p className="mt-1">{["requested", "running"].includes(p.check_status) ? <Status value="running" label="Testing the connection" /> : <Status value={p.check_status === "ok" ? "passed" : "failed"} label={p.check_message} />}</p>}</div>{owner && <div className="flex flex-wrap gap-2">{p.kind !== "builtin" && <><Button disabled={busy || ["requested", "running"].includes(p.check_status)} onClick={() => run(async () => { await api(`/providers/${p.id}/check`, "POST"); await reloadAll(); })}>Test connection</Button><Button onClick={() => open("provider", p)}>Edit</Button><Button tone="danger" disabled={busy} onClick={() => run(async () => { await api(`/providers/${p.id}`, "DELETE"); await reloadAll(); })}>Remove</Button></>}<Button disabled={busy} onClick={() => run(async () => { const r = await api("/agents", "POST", { provider_id: p.id }); setDone(r.changed ? `${r.changed} agents now use ${p.name}.` : `All agents already use ${p.name}.`); })}>Use for all agents</Button></div>}</li>)}</ul>
      </Section>
      <People />
      <Password />
      {dialog && <Dialog title={edited ? `Edit ${edited.name}` : { repository: "Add repository", profile: "Add execution profile", provider: "Add model provider" }[dialog]} onClose={() => setDialog(null)}><form className="space-y-4" onSubmit={submit}>
        {!(edited && dialog === "repository") && <Field label="Name"><input className="field" name="name" defaultValue={edited?.name} required /></Field>}
        {dialog === "repository" && <>
          {!edited && <><Field label="Source"><select className="field" value={source} onChange={(e) => setSource(e.target.value)}><option value="git">Git repository over https (needs approval)</option><option value="path">Folder below REPO_IMPORT_ROOT on the worker</option></select></Field>
          <Field label={source === "git" ? "URL" : "Folder"}><input className="field" name="source_ref" required /></Field></>}
          {source === "git" && <Field label="Access token variable (private repositories)" hint="Name of an environment variable on the worker that holds a read-only token."><input className="field font-mono" name="token_env" placeholder="AEGIS_SECRET_…" pattern="AEGIS_SECRET_[A-Z0-9_]+" defaultValue={edited?.token_env ?? ""} /></Field>}
          <Field label="Test command" hint="Must exit with 0 when everything is correct."><input className="field font-mono" name="test_cmd" defaultValue={edited?.test_cmd} required /></Field>
          <Field label="Benchmark command" hint={<>Runs once per trial and prints <code>{'AEGIS_METRIC {"name":"latency_ms","value":12.3,"unit":"ms"}'}</code></>}><input className="field font-mono" name="bench_cmd" defaultValue={edited?.bench_cmd} required /></Field>
          <Field label="Profile command (optional)"><input className="field font-mono" name="profile_cmd" defaultValue={edited?.profile_cmd ?? ""} /></Field>
          <Field label="Benchmark files" hint="Comma-separated; their hash is the suite version."><input className="field font-mono" name="suite_paths" defaultValue={edited?.suite_paths.join(", ") ?? "bench"} required /></Field>
        </>}
        {dialog === "profile" && <><Field label="Image" hint="Must already exist on the worker host."><input className="field font-mono" name="image" defaultValue="aegis-worker:dev" required /></Field><div className="grid gap-4 sm:grid-cols-2">{[["memory_mb", "Memory (MB)", 1024], ["cpus", "CPUs", 1], ["pids", "Processes", 128], ["tmpfs_mb", "Scratch space (MB)", 128], ["timeout_s", "Timeout per run (s)", 300]].map(([k, label, v]) => <Field key={k} label={label as string}><input className="field" name={k as string} type="number" step="any" defaultValue={v} required /></Field>)}</div></>}
        {dialog === "provider" && <><Field label="Base URL" hint="Reached from the worker, for example http://localhost:11434/v1"><input className="field" name="base_url" type="url" defaultValue={edited?.base_url} required /></Field><Field label="Model"><input className="field" name="model" defaultValue={edited?.model} required /></Field><Field label="Key variable (optional)" hint="Name of an environment variable on the worker. The key itself is never stored here."><input className="field font-mono" name="api_key_env" placeholder="AEGIS_SECRET_…" defaultValue={edited?.api_key_env ?? ""} /></Field><Field label="Characters per request" hint="Lower this for models with a small context window. Four characters are roughly one token."><input className="field" name="max_input_chars" type="number" min={4000} max={4000000} defaultValue={edited?.max_input_chars ?? 120000} required /></Field><label className="flex items-start gap-2"><input type="checkbox" name="allow" className="mt-1" defaultChecked={edited?.allow_repository_content} />Repository files and command output may be sent to this provider</label></>}
        <ErrorText>{error}</ErrorText><div className="flex justify-end gap-2"><Button onClick={() => setDialog(null)}>Close</Button><Button type="submit" tone="primary" disabled={busy}>{edited ? "Save" : "Add"}</Button></div>
      </form></Dialog>}
    </Page>
  );
}
