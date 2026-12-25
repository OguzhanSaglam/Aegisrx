"use client";
import { useState } from "react";
import { ApprovalCard } from "@/components/approval";
import { Section, Empty, Loading, Page } from "@/components/ui";
import { type Row, useQuery } from "@/lib/api";

export default function Approvals() {
  const [all, setAll] = useState(false);
  const { data, error, reload } = useQuery<{ items: Row[] }>(`/approvals?status=${all ? "all" : "pending"}`);
  return (
    <Page title="Approvals" sub="Decisions the system must not take on its own.">
      <label className="flex w-fit items-center gap-2 text-dim"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Show decided requests</label>
      {!data ? <Loading error={error} /> : data.items.length ? data.items.map((a) => (
        <div key={a.id}>{a.mission_title && <p className="mb-2 text-dim">RX-{String(a.mission_number).padStart(4, "0")}, {a.mission_title}</p>}<ApprovalCard approval={a} onDone={reload} /></div>
      )) : <Section><Empty>Nothing is waiting for you.</Empty></Section>}
    </Page>
  );
}
