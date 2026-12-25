"use client";
import Link from "next/link";
import { type Row } from "@/lib/api";
import { Mark } from "./ui";

const GATES = [["implement", "Patch"], ["review", "Review"], ["test", "Tests"], ["benchmark", "Bench"], ["evaluate", "Verdict"]] as const;
const COLS = "lg:grid lg:grid-cols-[minmax(0,1.1fr)_15rem_minmax(0,1.5fr)] lg:gap-x-8";

const toneOf = (t?: Row) => (!t ? "dim" : t.status === "verified" ? "ok" : t.status === "running" ? "run" : t.status === "failed" ? "bad" : "dim");
const verdict = (e: Row, tasks: Row[]) => {
  if (e.status === "rolled_back") return ["Rolled back", "text-warn"];
  if (e.status === "awaiting_approval") return ["Waiting for your approval", "text-warn"];
  if (e.decision === "accepted") return ["Accepted", "text-ok"];
  if (e.decision === "inconclusive") return ["No clear gain", "text-warn"];
  const stop = tasks.find((t) => t.result?.rejected);
  if (e.decision === "rejected") return [stop ? `Stopped at ${GATES.find(([k]) => k === stop.kind)?.[1].toLowerCase()}` : "Slower", "text-bad"];
  const now = tasks.find((t) => t.status === "running");
  return [now ? `Now: ${GATES.find(([k]) => k === now.kind)?.[1].toLowerCase() ?? "checkpoint"}` : "In the queue", "text-ink"];
};

/**
 * All experiments of a mission on one logarithmic speedup scale against the original code.
 * Left to right each row reads: the idea, the gates it went through, what was measured.
 */
export function EvidenceScale({ experiments, tasks, target }: { experiments: Row[]; tasks: Row[]; target: number | null }) {
  const rows = [...experiments].reverse();
  const measured = rows.map((e) => e.comparison?.vs_baseline).filter(Boolean);
  const low = Math.min(0.8, ...measured.map((m) => m.low)) * 0.96;
  const high = Math.max((target ?? 1.5) * 1.15, ...measured.map((m) => m.high * 1.12), 2);
  const at = (v: number) => (Math.log(v / low) / Math.log(high / low)) * 100;
  const marks = [0.1, 0.25, 0.5, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30, 50, 100].filter((v) => v >= low && v <= high && (!target || Math.abs(at(v) - at(target)) > 5 || v === 1));
  const labelled = marks.filter((v, i) => v === 1 || i === 0 || at(v) - at(marks[i - 1]) > 4.5);
  const guides = <>
    <i aria-hidden className="absolute inset-y-0 w-px bg-dim/70" style={{ left: `${at(1)}%` }} />
    {target && <i aria-hidden className="absolute inset-y-0 border-l border-dashed border-ink" style={{ left: `${at(target)}%` }} />}
  </>;
  return (
    <div>
      <div className={`${COLS} items-end text-[13px] text-dim`}>
        <span className="hidden lg:block">Hypothesis</span>
        <span className="hidden grid-cols-5 lg:grid">{GATES.map(([k, label]) => <span key={k}>{label}</span>)}</span>
        <div aria-hidden className="relative h-11">
          {target && <span className="absolute top-0 whitespace-nowrap text-ink" style={{ left: `${at(target)}%`, transform: "translateX(-50%)" }}>Target {target}×</span>}
          {labelled.map((v) => <span key={v} className="absolute bottom-1.5 -translate-x-1/2" style={{ left: `${at(v)}%` }}>{v}×</span>)}
          <span className="absolute inset-x-0 bottom-0 h-px bg-dim" />
          {marks.map((v) => <i key={v} className="absolute bottom-0 h-1 w-px bg-dim" style={{ left: `${at(v)}%` }} />)}
        </div>
      </div>
      <ol>
        {rows.map((e) => {
          const own = tasks.filter((t) => t.experiment_id === e.id);
          const [text, color] = verdict(e, own);
          const m = e.comparison?.vs_baseline;
          const kept = e.decision === "accepted" && e.status !== "rolled_back";
          return (
            <li key={e.id} className={`${COLS} border-b border-line/60 max-lg:pt-4`}>
              <div className="min-w-0 self-center lg:py-4">
                <Link href={`/experiments?mission=${e.mission_id}&exp=${e.id}`} className="line-clamp-2 hover:underline hover:underline-offset-[3px]">{e.independent_variable}</Link>
                <p className="mt-0.5 text-sm"><span className={color}>{text}</span> <span className="ml-2 text-dim">EXP-{e.number}</span></p>
              </div>
              <ol className="grid grid-cols-5 self-center max-lg:mt-3" aria-label="Gates">
                {GATES.map(([kind, label]) => {
                  const t = own.find((x) => x.kind === kind);
                  const tone = kind === "evaluate" && e.decision ? (e.decision === "accepted" ? "ok" : e.decision === "inconclusive" ? "warn" : "bad") : toneOf(t);
                  return <li key={kind} title={t?.result?.rejected ?? t?.error ?? undefined} className="flex items-center gap-1.5"><Mark tone={tone} /><span className="text-[13px] text-dim lg:sr-only">{label}</span><span className="sr-only">: {t?.result?.rejected ? "failed" : (t?.status ?? "not started")}</span></li>;
                })}
              </ol>
              <div className="relative h-16 lg:h-auto lg:min-h-[4.5rem]" role="img" aria-label={m ? `${m.ratio.toFixed(2)} times the original, interval ${m.low.toFixed(2)} to ${m.high.toFixed(2)}` : "Not measured"}>
                {guides}
                {m && <div className={kept ? "text-accent" : "text-control"}>
                  <i className="absolute top-1/2 h-[3px] -translate-y-1/2 bg-current" style={{ left: `${at(m.low)}%`, width: `${at(m.high) - at(m.low)}%` }} />
                  {[m.low, m.high].map((v) => <i key={v} className="absolute top-1/2 h-3.5 w-[3px] -translate-1/2 bg-current" style={{ left: `${at(v)}%` }} />)}
                  <i className={`absolute top-1/2 size-3.5 -translate-1/2 rotate-45 border-[3px] border-current ${kept ? "bg-current" : "bg-bg"}`} style={{ left: `${at(m.ratio)}%` }} />
                  <span className="absolute top-1.5 -translate-x-1/2 bg-bg px-1 text-[13px] font-semibold" style={{ left: `${at(m.ratio)}%` }}>{m.ratio.toFixed(2)}×</span>
                </div>}
              </div>
            </li>
          );
        })}
      </ol>
      <p className="mt-3 max-w-[78ch] text-sm text-dim">Speedup over the original code, logarithmic scale. A diamond is the measured mean, the bar its 95% interval. Filled means the change was kept.</p>
    </div>
  );
}

/** The four steps before the first experiment. */
export function Preparation({ tasks }: { tasks: Row[] }) {
  const steps = tasks.filter((t) => !t.experiment_id && t.kind !== "rerun" && t.status !== "cancelled");
  return (
    <ol className="grid gap-x-8 gap-y-3 sm:grid-cols-2 xl:grid-cols-4">
      {steps.map((t) => <li key={t.id} className="flex items-baseline gap-2.5"><Mark tone={toneOf(t)} className="size-2.5" /><span className={t.status === "pending" ? "text-dim" : ""}>{t.title}{t.attempts > 1 && <span className="text-dim"> (attempt {t.attempts})</span>}</span></li>)}
    </ol>
  );
}
