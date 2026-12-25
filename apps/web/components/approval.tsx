"use client";
import Link from "next/link";
import { useState } from "react";
import { api, type Row, short, useAction, useLive, when } from "@/lib/api";
import { Button, Section, ErrorText, Field, Status } from "./ui";

export function ApprovalCard({ approval: a, onDone }: { approval: Row; onDone: () => void }) {
  const [note, setNote] = useState("");
  const { busy, error, run } = useAction();
  const decide = (decision: string) => run(async () => {
    await api(`/approvals/${a.id}/decision`, "POST", { decision, note });
    onDone();
  });
  const d = a.detail;
  const pending = a.status === "pending";
  const owner = useLive().user!.role === "owner";
  return (
    <Section sheet={pending} title={a.title} hint={`Requested ${when(a.created_at)}`} actions={!pending && <Status value={a.status} />}>
      <div className="max-w-[78ch] space-y-5">
        {a.kind === "plan" && <>
          <p>{d.summary}</p>
          <ol className="list-decimal space-y-1 pl-5">{d.steps.map((s: string) => <li key={s}>{s}</li>)}</ol>
          {d.risks.length > 0 && <div><h3 className="font-medium">Known risks</h3><ul className="mt-1 list-disc space-y-1 pl-5 text-dim">{d.risks.map((s: string) => <li key={s}>{s}</li>)}</ul></div>}
          <div className="border-t pt-4">
            <h3 className="font-medium">You allow</h3>
            <ul className="mt-1 space-y-1">
              <li>Commands in isolated containers: {d.permissions.commands.map((c: string) => <code key={c} className="mr-3">{c}</code>)}</li>
              <li>Code changes in <code className="text-ink">{d.constraints.allowed_paths.join(", ")}</code>, never in <code className="text-ink">{d.constraints.protected_paths.join(", ") || "(none)"}</code></li>
              <li>Up to {d.budget.max_runtime_s} s of runtime, {d.budget.max_runs} runs and {d.budget.max_iterations} hypotheses. No network.</li>
            </ul>
          </div>
        </>}
        {a.kind === "code_change" && <p>{d.reason}. Commit <code>{short(d.commit)}</code> on <code>{d.branch}</code>. <Link className="link" href={`/code?mission=${a.mission_id}`}>Read the diff</Link></p>}
        {a.kind === "final_review" && <p>The measured criteria passed. Compare <code>{short(d.baseline_commit)}</code> with <code>{short(d.tip_commit)}</code> in the <Link className="link" href={`/code?mission=${a.mission_id}`}>Code Workspace</Link> and read the <Link className="link" href={`/evaluation?mission=${a.mission_id}`}>evidence</Link> before you decide.</p>}
        {a.kind === "repository_import" && <p>The worker will contact <code className="break-all">{d.url}</code> to clone it{d.token_env ? <>, using the token in <code>{d.token_env}</code></> : null}.</p>}
        {pending && !owner ? <p className="text-dim">An owner decides this.</p> : pending ? <>
          <Field label="Note (optional)"><input className="field" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} /></Field>
          <ErrorText>{error}</ErrorText>
          <div className="flex gap-2"><Button tone="primary" disabled={busy} onClick={() => decide("approve")}>Approve</Button><Button tone="danger" disabled={busy} onClick={() => decide("reject")}>Reject</Button></div>
        </> : a.decided_at && <p className="text-dim">Decided by {a.decided_by_name} on {when(a.decided_at)}{a.note ? `: ${a.note}` : ""}</p>}
      </div>
    </Section>
  );
}
