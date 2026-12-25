"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Button, Section, ErrorText, Facts, Field, Loading, Page, Samples, Status } from "@/components/ui";
import { api, ms, num, type Row, useAction, useQuery, when } from "@/lib/api";

export default function Run() {
  const { id } = useParams<{ id: string }>();
  const [polling, setPolling] = useState(true);
  const { data: r, error, reload } = useQuery<Row>(`/runs/${id}`, polling ? 1500 : 0);
  const { busy, error: failed, run } = useAction();
  const [note, setNote] = useState("");
  useEffect(() => setPolling(!r || r.status === "running"), [r]);
  if (!r) return <Page title="Run"><Loading error={error} /></Page>;
  const env = r.environment ?? {};
  const values = r.results.filter((x: Row) => !x.warmup && x.metric === r.mission_metric.name).map((x: Row) => x.value);
  return (
    <Page
      title={`RUN-${r.number}`}
      sub={<span className="flex flex-wrap items-center gap-2"><Status value={r.status} /><span>{r.kind} on {r.variant}</span>{r.experiment_number && <Link className="link" href={`/experiments?mission=${r.mission_id}`}>EXP-{r.experiment_number}</Link>}</span>}
      actions={r.status === "running" && <Button tone="danger" disabled={busy || r.cancel_requested} onClick={() => run(async () => { await api(`/runs/${id}/cancel`, "POST"); await reload(); })}>{r.cancel_requested ? "Stopping…" : "Cancel run"}</Button>}
    >
      <ErrorText>{failed || r.error}</ErrorText>
      {r.summary && <Section title={r.mission_metric.name} hint={`Each hairline is one trial, the tall mark is the mean. ${r.mission_metric.direction === "lower" ? "Lower" : "Higher"} is better.`}>
        <Samples unit={r.mission_metric.unit} rows={[{ name: r.variant, label: `${r.summary.n} trials`, values, mean: r.summary.mean, stddev: r.summary.stddev }]} />
        <p className="mt-4 text-dim">Median {num(r.summary.median)}, range {num(r.summary.min)} to {num(r.summary.max)}, variation {(r.summary.cv * 100).toFixed(1)}%, {r.summary.outliers || "no"} outlier{r.summary.outliers === 1 ? "" : "s"}.</p>
      </Section>}
      <div className="grid gap-x-12 gap-y-11 xl:grid-cols-2">
        <Section title="Provenance" hint={r.status === "running" ? "Frozen as soon as the run ends." : "Frozen. The database refuses changes."}>
          <Facts items={[
            ["Command", <code key="c">{r.command}</code>], ["Exit code", r.exit_code ?? "–"], ["Commit", <span key="s" className="font-mono text-[13px] break-all">{r.commit_sha}</span>], ["Working tree", "Clean export of the commit"],
            ["Image", <span key="i" className="font-mono text-[13px] break-all">{r.image} {r.image_digest}</span>], ["Benchmark suite", <span key="b" className="font-mono text-[13px]">{r.suite_hash}</span>],
            ["Started", when(r.started_at)], ["Duration", ms(r.duration_ms)], ["Trials", `${r.config.trials} + ${r.config.warmups} warmup`], ["Seed", r.seed],
            ["CPU time", r.usage?.cpu_ms ? ms(r.usage.cpu_ms) : "Not available"], ["Peak memory", r.usage?.peak_memory_bytes ? `${(r.usage.peak_memory_bytes / 1048576).toFixed(1)} MB` : "Not available"],
          ]} />
        </Section>
        <Section title="Environment" hint={<>Fingerprint <span className="font-mono">{r.env_fingerprint ?? "–"}</span></>}>
          <Facts items={[
            ["System", env.os], ["Kernel", env.kernel], ["CPU", env.cpu], ["Host", env.host_cpus ? `${env.host_cpus} CPUs, ${env.host_memory_mb} MB` : "–"], ["Python", env.python || "none"], ["Node.js", env.node || "none"], ["Accelerator", env.accelerator],
            ["Sandbox limits", `${r.config.limits.cpus} CPU, ${r.config.limits.memory_mb} MB, ${r.config.limits.pids} processes, network ${r.config.limits.network}, ${ms(r.config.timeout_ms)} timeout`],
          ]} />
        </Section>
      </div>
      {r.status === "running" ? <Section title="Live output"><pre className="max-h-96 overflow-auto border-y py-3 font-mono text-[13px] leading-6" aria-live="off">{r.log_tail || "Waiting for output…"}</pre></Section> : r.artifacts.map((a: Row) => <Log key={a.id} artifact={a} />)}
      <Section title="Annotations" hint="Corrections are added next to the record, never into it.">
        <ul className="mb-4 space-y-3">{r.annotations.map((n: Row) => <li key={n.id}><p>{n.body}</p><p className="text-sm text-dim">{n.author}, {when(n.created_at)}</p></li>)}</ul>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(`/runs/${id}/annotations`, "POST", { body: note }); setNote(""); await reload(); }); }}>
          <div className="min-w-60 flex-1"><Field label="Add annotation"><input className="field" value={note} onChange={(e) => setNote(e.target.value)} required /></Field></div><Button type="submit" className="min-h-11!" disabled={busy}>Add</Button>
        </form>
      </Section>
    </Page>
  );
}

function Log({ artifact }: { artifact: Row }) {
  const { data, error } = useQuery<string>(artifact.size ? `/artifacts/${artifact.id}` : null);
  return (
    <Section title={artifact.name} hint={<span className="font-mono text-[13px] break-all">sha256 {artifact.sha256}</span>} actions={artifact.size > 0 && <a className="link" href={`/api/v1/artifacts/${artifact.id}`} target="_blank" rel="noreferrer">Open raw</a>}>
      {artifact.size ? <pre tabIndex={0} className="max-h-96 overflow-auto border-y py-3 font-mono text-[13px] leading-6">{data === null ? error || "Loading…" : typeof data === "string" ? data : JSON.stringify(data)}</pre> : <p className="text-dim">Empty.</p>}
    </Section>
  );
}
