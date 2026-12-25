"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Empty, ErrorText, Loading, Page, Status } from "@/components/ui";
import { api, ms, num, remember, type Row, useAction, useLive, useQuery, when } from "@/lib/api";

const LIVE = ["planning", "researching", "implementing", "testing", "evaluating", "checkpointing", "continuing", "awaiting_approval"];
const nextStep = (m: Row) =>
  m.status === "draft" ? "Not started yet" : m.status === "awaiting_approval" ? "Waiting for your decision" : ["completed", "cancelled"].includes(m.status) ? m.status_reason : (m.next_action ?? m.status_reason);

export default function Missions() {
  const router = useRouter();
  const owner = useLive().user!.role === "owner";
  const [archived, setArchived] = useState(false);
  const { data, error, reload } = useQuery<{ items: Row[] }>(`/missions?archived=${archived}`);
  const { busy, error: failed, run } = useAction();
  const act = (m: Row, action: string) => run(async () => {
    if (action === "archive") await api(`/missions/${m.id}`, "PATCH", { archived: !m.archived });
    else await api(`/missions/${m.id}/${action}`, "POST");
    await reload();
  });
  return (
    <Page
      title="Missions"
      sub="Each one is an objective with limits, criteria and a record of evidence."
      actions={owner && <Link href="/missions/new" className="inline-flex min-h-10 items-center rounded-(--radius-control) bg-ink px-4 font-medium text-bg hover:opacity-85">New mission</Link>}
    >
      <div>
        <ErrorText>{failed}</ErrorText>
        {!data ? <Loading error={error} /> : (
          <ul className="border-t">
            {!data.items.length && <li className="py-8">{archived ? <Empty>Nothing is archived.</Empty> : <div className="max-w-[62ch]">
              <h2>Start with something you can measure</h2>
              <ol className="mt-3 list-decimal space-y-1.5 pl-5"><li><Link className="link" href="/settings">Connect a repository</Link> that has a test command and a benchmark command.</li><li>Connect a model to let agents propose changes, or bring your own patches.</li><li>Create a mission with a target and limits, then approve its plan.</li></ol>
              {owner && <p className="mt-5"><Button disabled={busy} onClick={() => run(async () => { const m = await api("/missions/example", "POST"); remember(m.id); router.push(`/missions/${m.id}/control`); })}>Try the guided example</Button><span className="mt-2 block text-dim">Runs on a small bundled repository in about two minutes. No model needed.</span></p>}
            </div>}</li>}
            {data.items.map((m) => (
              <li key={m.id} className="grid gap-x-10 gap-y-4 border-b py-6 lg:grid-cols-[minmax(0,1fr)_17rem_8rem]">
                <div className="min-w-0">
                  <Link href={`/missions/${m.id}/control`} onClick={() => remember(m.id)} className="text-xl font-[580] tracking-[-0.01em] [font-stretch:108%] hover:underline hover:decoration-1 hover:underline-offset-4">{m.title}</Link>
                  <p className="mt-1 max-w-[68ch] text-dim">{m.objective}</p>
                  <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1"><Status value={m.status} />{m.target_reached && m.status !== "completed" && <Status value="passed" label="Target reached" />}<span>{nextStep(m)}</span></p>
                </div>
                <dl className="grid grid-cols-[6rem_1fr] content-start gap-y-1 text-sm">
                  <dt className="text-dim">Criteria</dt><dd>{m.criteria_passed} of {m.criteria_total} passed</dd>
                  <dt className="text-dim">Runtime</dt><dd>{ms(m.runtime_s * 1000)} of {num(m.budget.max_runtime_s / 60)} min</dd>
                  <dt className="text-dim">Owner</dt><dd>{m.owner}</dd>
                  <dt className="text-dim">Last active</dt><dd>{when(m.last_activity)}</dd>
                </dl>
                {owner && <div className="flex items-start gap-2 lg:justify-end">
                  {LIVE.includes(m.status) && <Button disabled={busy} onClick={() => act(m, "pause")}>Pause</Button>}
                  {["paused", "blocked"].includes(m.status) && <Button disabled={busy} onClick={() => act(m, "resume")}>Resume</Button>}
                  {["draft", "completed", "failed", "cancelled"].includes(m.status) && <Button disabled={busy} onClick={() => act(m, "archive")}>{m.archived ? "Unarchive" : "Archive"}</Button>}
                </div>}
              </li>
            ))}
          </ul>
        )}
        <label className="mt-5 flex w-fit items-center gap-2.5 text-dim"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />Show archived missions</label>
      </div>
    </Page>
  );
}
