"use client";
import { useEffect, useState } from "react";
import { Button, Section, Empty, ErrorText, Loading, MissionPicker, Page } from "@/components/ui";
import { api, type Row, useAction, useQuery, when, words } from "@/lib/api";

const FILTERS = [["", "All events"], ["mission", "Mission"], ["task", "Tasks"], ["run", "Runs"], ["experiment", "Experiments"], ["code", "Code"], ["approval", "Approvals"], ["checkpoint", "Checkpoints"]];

function Events({ mission }: { mission: Row }) {
  const [type, setType] = useState("");
  const query = `/events?mission_id=${mission.id}${type ? `&type=${type}` : ""}`;
  const { data, error } = useQuery<{ items: Row[]; next_cursor: number | null }>(query);
  const [older, setOlder] = useState<{ items: Row[]; next: number | null } | null>(null);
  const { busy, error: failed, run } = useAction();
  useEffect(() => setOlder(null), [query]);
  if (!data) return <Loading error={error} />;
  const seen = new Set<number>();
  const items = [...data.items, ...(older?.items ?? [])].filter((e) => !seen.has(e.id) && seen.add(e.id));
  const next = older ? older.next : data.next_cursor;
  return (
    <Section>
      <div role="group" aria-label="Filter events" className="mb-4 flex flex-wrap gap-2">{FILTERS.map(([v, label]) => <button key={v} type="button" aria-pressed={type === v} onClick={() => setType(v)} className={`min-h-9 rounded-(--radius-control) px-3 ${type === v ? "bg-raised font-semibold" : "text-dim hover:bg-raised"}`}>{label}</button>)}</div>
      {!items.length && <Empty>No events of this kind.</Empty>}
      <ol className="divide-y divide-line/60">
        {items.map((e) => (
          <li key={e.id} className="grid gap-x-4 gap-y-0.5 py-2.5 md:grid-cols-[150px_150px_1fr]">
            <time className="text-dim" dateTime={e.created_at}>{when(e.created_at)}</time>
            <span className="truncate text-dim">{words(e.actor)}</span>
            <span className="min-w-0 break-words">{e.message}<span className="ml-2 font-mono text-sm text-dim">{e.type}</span></span>
          </li>
        ))}
      </ol>
      <ErrorText>{failed}</ErrorText>
      {next && <Button className="mt-4" disabled={busy} onClick={() => run(async () => {
        const page = await api(`${query}&before=${next}`);
        setOlder((o) => ({ items: [...(o?.items ?? []), ...page.items], next: page.next_cursor }));
      })}>Load older events</Button>}
    </Section>
  );
}

export default function Timeline() {
  return <Page title="Timeline" sub="Append-only. The database refuses changes to this record."><MissionPicker>{(m) => <Events key={m.id} mission={m} />}</MissionPicker></Page>;
}
