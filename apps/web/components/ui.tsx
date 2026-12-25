"use client";
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useId, useRef } from "react";
import { num, type Row, useMission, words } from "@/lib/api";

type Tone = "ok" | "run" | "warn" | "bad" | "dim";
const TONE: Record<string, Tone> = {
  completed: "ok", verified: "ok", succeeded: "ok", passed: "ok", accepted: "ok", ready: "ok", approved: "ok", online: "ok",
  running: "run", planning: "run", researching: "run", implementing: "run", testing: "run", evaluating: "run", checkpointing: "run", continuing: "run", importing: "run",
  awaiting_approval: "warn", blocked: "warn", inconclusive: "warn", interrupted: "warn", timeout: "warn", paused: "warn", rolled_back: "warn",
  failed: "bad", rejected: "bad", offline: "bad",
};
const INK: Record<Tone, string> = { ok: "text-ok", run: "text-ink", warn: "text-warn", bad: "text-bad", dim: "text-dim" };

/** Shape carries the state as well as colour: tick, cross, bar, ring, moving disc. */
export function Mark({ tone, className = "size-3" }: { tone: Tone; className?: string }) {
  const line = { fill: "none", stroke: "currentColor", strokeWidth: 2 } as const;
  return (
    <svg viewBox="0 0 12 12" aria-hidden className={`shrink-0 ${INK[tone]} ${tone === "run" ? "running" : ""} ${className}`}>
      {tone === "ok" && <path d="M1.5 6.5 4.6 9.6 10.5 2.6" {...line} />}
      {tone === "bad" && <path d="M2 2l8 8M10 2l-8 8" {...line} />}
      {tone === "warn" && <path d="M6 1v6.4M6 9v2" {...line} />}
      {tone === "run" && <circle cx="6" cy="6" r="4.5" fill="currentColor" />}
      {tone === "dim" && <circle cx="6" cy="6" r="4" {...line} strokeWidth={1.4} />}
    </svg>
  );
}
const sentence = (s: string) => s[0].toUpperCase() + s.slice(1);
export function Status({ value, label }: { value: string; label?: string }) {
  const tone = TONE[value] ?? "dim";
  return <span className={`inline-flex items-baseline gap-1.5 whitespace-nowrap ${INK[tone]}`}><Mark tone={tone} className="size-2.5 translate-y-px" />{sentence(label ?? words(value))}</span>;
}

/** Says where a number or claim comes from. */
export function Basis({ value }: { value: "measured" | "inferred" | "user" | "target" }) {
  const text = { measured: "Measured", inferred: "Inferred, not measured", user: "Stated by a person", target: "Target" }[value];
  return <span className={value === "measured" ? "text-parent" : "text-dim italic"}>{text}</span>;
}

const BUTTON = {
  primary: "bg-ink text-bg hover:opacity-85",
  plain: "border border-dim/50 hover:border-ink",
  danger: "border border-bad/60 text-bad hover:border-bad",
};
export function Button({ tone = "plain", className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: keyof typeof BUTTON }) {
  return <button type="button" {...props} className={`inline-flex min-h-10 items-center justify-center whitespace-nowrap rounded-(--radius-control) px-4 font-medium transition-[opacity,border-color] disabled:opacity-40 ${BUTTON[tone]} ${className}`} />;
}

/** A ruled section, not a box. `sheet` turns it into a light page that asks for input. */
export function Section({ title, hint, actions, children, className = "", sheet }: { title?: ReactNode; hint?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; sheet?: boolean }) {
  return (
    <section className={`min-w-0 ${sheet ? "sheet p-5 sm:p-8" : "border-t pt-4"} ${className}`}>
      {title && (
        <header className="mb-4 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0 max-w-[72ch]"><h2>{title}</h2>{hint && <p className="mt-0.5 text-dim">{hint}</p>}</div>
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

export function Page({ title, sub, actions, children }: { title: string; sub?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  useEffect(() => {
    document.title = `${title} | AEGIS-RX`;
  }, [title]);
  return (
    <div className="mx-auto max-w-[1360px] px-4 pt-7 pb-20 sm:px-10 sm:pt-10">
      <div className="mb-9 flex flex-wrap items-start justify-between gap-x-8 gap-y-5">
        <div className="min-w-0 max-w-[68ch]"><h1>{title}</h1>{sub && <div className="mt-2 text-dim">{sub}</div>}</div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      <div className="space-y-11">{children}</div>
    </div>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="max-w-[60ch] py-3 text-dim">{children}</p>;
export const ErrorText = ({ children }: { children?: ReactNode }) => (children ? <p role="alert" className="border-l-2 border-bad pl-3 text-bad">{children}</p> : null);
export function Loading({ error }: { error?: string }) {
  return error ? <ErrorText>{error}</ErrorText> : <p role="status" className="py-8 text-dim">Loading…</p>;
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="block"><span className="mb-1.5 block font-medium">{label}</span>{children}{hint && <span className="mt-1.5 block text-sm text-dim">{hint}</span>}</label>;
}

/** Name and value on one line, like a specification sheet. */
export function Facts({ items }: { items: [string, ReactNode][] }) {
  return <dl>{items.map(([k, v]) => <div key={k} className="grid gap-x-6 border-b border-line/60 py-2 last:border-0 sm:grid-cols-[10rem_1fr]"><dt className="text-dim">{k}</dt><dd className="min-w-0 break-words">{v ?? "–"}</dd></div>)}</dl>;
}

export function Meter({ label, used, limit, unit = "" }: { label: string; used: number; limit: number; unit?: string }) {
  const share = limit ? Math.min(1, used / limit) : 0;
  const tone = share > 0.9 ? "bg-bad" : share > 0.7 ? "bg-warn" : "bg-ink";
  return (
    <div>
      <div className="flex justify-between gap-4"><span>{label}</span><span className="shrink-0 whitespace-nowrap text-dim"><span className="text-ink">{num(used, 3)}</span> of {limit.toLocaleString("en-US")}{unit}</span></div>
      <div role="meter" aria-label={label} aria-valuenow={Math.round(share * 100)} aria-valuemin={0} aria-valuemax={100} className="relative mt-2 h-px bg-line"><div className={`absolute -top-px h-[3px] ${tone}`} style={{ width: `${share * 100}%` }} /></div>
    </div>
  );
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
  }, []);
  return <dialog ref={ref} aria-labelledby={id} onClose={onClose} className="sheet m-auto w-[min(660px,calc(100vw-1.5rem))] p-6 backdrop:bg-[#0c0d0f]/75 sm:p-8"><h2 id={id} className="mb-5 text-xl!">{title}</h2>{children}</dialog>;
}

/** Gives the page the mission chosen in the navigation. */
export function MissionPicker({ children }: { children: (mission: Row) => ReactNode }) {
  const { mission, loading, error } = useMission();
  if (loading || error) return <Loading error={error} />;
  if (!mission) return <Empty>There is no mission yet. Create one on the Missions page.</Empty>;
  return <>{children(mission)}</>;
}

/** Round axis steps so the labels are numbers a person would write on a ruler. */
export function ticks(max: number, count = 5): number[] {
  const raw = max / count;
  const base = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * base).find((s) => s >= raw)!;
  return Array.from({ length: Math.floor(max / step) + 1 }, (_, i) => Number((i * step).toPrecision(6)));
}

const VARIANT: Record<string, string> = { baseline: "var(--color-control)", parent: "var(--color-parent)", candidate: "var(--color-accent)" };
/** Every trial is one hairline on a shared zero-based scale; the taller mark is the mean. */
export function Samples({ rows, unit }: { rows: { name: string; label: ReactNode; values: number[]; mean: number; stddev?: number }[]; unit: string }) {
  const max = Math.max(...rows.flatMap((r) => r.values)) * 1.04;
  const at = (v: number) => `${(v / max) * 100}%`;
  return (
    <div>
      {rows.map((r) => (
        <div key={r.name} className="grid gap-x-8 sm:grid-cols-[11rem_1fr_8.5rem]">
          <div className="self-center pt-3 sm:pt-0">{r.label}</div>
          <div className="relative order-last h-14 border-b border-line/60 sm:order-none" role="img" aria-label={`Mean ${num(r.mean)} ${unit} over ${r.values.length} trials`} style={{ color: VARIANT[r.name] ?? VARIANT.candidate }}>
            {r.values.map((v, i) => <i key={i} className="absolute bottom-0 h-5 w-[1.5px] bg-current opacity-60" style={{ left: at(v) }} />)}
            <i className="absolute bottom-0 h-10 w-[3px] -translate-x-px bg-current" style={{ left: at(r.mean) }} />
          </div>
          <div className="self-center sm:text-right"><span className="figure text-lg">{num(r.mean)}</span> {unit}{r.stddev !== undefined && <span className="block text-sm text-dim">±{num(r.stddev, 2)}</span>}</div>
        </div>
      ))}
      <div className="grid gap-x-8 sm:grid-cols-[11rem_1fr_8.5rem]"><span className="hidden sm:block" /><div aria-hidden className="relative h-7 text-[13px] text-dim">{ticks(max).filter((t) => t / max < 0.96).map((t) => <span key={t} className="absolute top-0 pt-2 before:absolute before:top-0 before:left-0 before:h-1.5 before:w-px before:bg-dim" style={{ left: at(t) }}>{t}</span>)}</div></div>
    </div>
  );
}

export const Ratio = ({ value }: { value: { ratio: number; low: number; high: number } }) => (
  <span className="whitespace-nowrap"><span className="font-semibold">{value.ratio.toFixed(2)}×</span> <span className="text-dim">({value.low.toFixed(2)} to {value.high.toFixed(2)})</span></span>
);

export function DiffView({ text }: { text: string }) {
  if (!text) return <Empty>No differences.</Empty>;
  return (
    <pre tabIndex={0} aria-label="Diff" className="max-h-[75vh] overflow-auto border-y py-3 font-mono text-[13px] leading-6">
      {text.split("\n").map((line, i) => {
        const tone = /^(diff|index|---|\+\+\+|new file|deleted)/.test(line) ? "text-dim" : line.startsWith("@@") ? "mt-3 text-parent" : line.startsWith("+") ? "bg-ok/10 text-ok" : line.startsWith("-") ? "bg-bad/10 text-bad" : "";
        return <span key={i} className={`block w-max min-w-full px-3 ${tone}`}>{line || " "}</span>;
      })}
    </pre>
  );
}
