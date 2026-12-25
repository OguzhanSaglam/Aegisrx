"use client";
import { Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, Suspense, useEffect, useState } from "react";
import { api, LiveProvider, useLive, useMission, useQuery } from "@/lib/api";
import { Status } from "./ui";

export const Wordmark = () => (
  <span className="flex items-center gap-2.5 text-[17px] font-[650] tracking-[0.01em] [font-stretch:118%]">
    <svg viewBox="4 4 24 23" className="h-6 w-6" aria-hidden><path d="M6 25 16 6l10 19" fill="none" stroke="currentColor" strokeWidth="2.6" /><path d="M8 19h16M8 16.4v5.2M24 16.4v5.2" stroke="var(--color-accent)" strokeWidth="2.2" /></svg>
    AEGIS-RX
  </span>
);

function Nav() {
  const path = usePathname();
  const router = useRouter();
  const { mission, missions, select } = useMission();
  const waiting = useQuery<{ items: unknown[] }>("/approvals").data?.items.length ?? 0;
  const inControl = path.endsWith("/control");
  const current = inControl ? (missions.find((m) => path.includes(m.id)) ?? mission) : mission;
  const q = current ? `?mission=${current.id}` : "";
  const item = (href: string, label: string, active = path.startsWith(href.split("?")[0]), badge = 0) => (
    <li key={label}>
      <Link href={href} aria-current={active ? "page" : undefined} className={`flex min-h-9 items-center justify-between rounded-(--radius-control) px-3 -mx-3 max-lg:min-h-11 ${active ? "bg-raised font-semibold" : "text-dim hover:text-ink"}`}>
        {label}{badge > 0 && <span className="sheet min-w-6 rounded-(--radius-control) px-1.5 text-center text-[13px] font-semibold" aria-label={`${badge} waiting`}>{badge}</span>}
      </Link>
    </li>
  );
  return (
    <nav aria-label="Main" className="space-y-7">
      <ul>{item("/missions", "All missions", path === "/missions" || path === "/missions/new")}{item("/approvals", "Approvals", undefined, waiting)}{item("/agents", "Agents")}{item("/settings", "Settings")}</ul>
      {current && <div className="border-t pt-5">
        <label className="block"><span className="sr-only">Mission</span>
          <select className="-ml-1 w-full truncate bg-transparent py-1 text-base font-semibold [&>option]:bg-surface" value={current.id} onChange={(e) => (inControl ? router.push(`/missions/${e.target.value}/control`) : select(e.target.value))}>{missions.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}</select>
        </label>
        <p className="mb-3 flex justify-between text-sm"><Status value={current.status} /><span className="text-dim">{current.key}</span></p>
        <ul>
          {item(`/missions/${current.id}/control`, "Mission Control", inControl)}
          {item(`/research${q}`, "Research")}{item(`/experiments${q}`, "Experiment Lab", path.startsWith("/experiments") || path.startsWith("/runs"))}{item(`/benchmarks${q}`, "Benchmarks")}
          {item(`/code${q}`, "Code")}{item(`/evaluation${q}`, "Evaluation")}{item(`/memory${q}`, "Memory")}{item(`/timeline${q}`, "Timeline")}
        </ul>
      </div>}
    </nav>
  );
}

function Frame({ children }: { children: ReactNode }) {
  const { user, connected } = useLive();
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const router = useRouter();
  useEffect(() => setOpen(false), [path]);
  const signOut = async () => {
    await api("/auth/logout", "POST").catch(() => {});
    router.replace("/login");
  };
  return (
    <div className="lg:grid lg:min-h-screen lg:grid-cols-[256px_minmax(0,1fr)]">
      <a href="#main" className="sheet sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-4 focus:py-2">Skip to content</a>
      <header className="sticky top-0 z-20 flex items-center justify-between border-b bg-bg py-1.5 pr-2 pl-4 lg:hidden">
        <Link href="/missions"><Wordmark /></Link>
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="sidebar" aria-label={open ? "Close menu" : "Open menu"} className="grid size-11 place-items-center">{open ? <X /> : <Menu />}</button>
      </header>
      <aside id="sidebar" className={`${open ? "block" : "hidden"} border-b px-6 py-5 lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col lg:overflow-y-auto lg:border-r lg:border-b-0 lg:py-8`}>
        <Link href="/missions" className="mb-8 hidden lg:block"><Wordmark /></Link>
        <Suspense><Nav /></Suspense>
        <div className="mt-8 text-sm text-dim lg:mt-auto lg:pt-8">
          {!connected && <p className="mb-2 text-warn">Reconnecting. Data may be out of date.</p>}
          <p className="flex justify-between gap-3"><span className="truncate">{user!.email}</span><button type="button" onClick={signOut} className="link shrink-0">Sign out</button></p>
        </div>
      </aside>
      <main id="main" className="min-w-0"><Suspense fallback={<p className="p-10 text-dim">Loading…</p>}>{children}</Suspense></main>
    </div>
  );
}

export const Shell = ({ children }: { children: ReactNode }) => <LiveProvider><Frame>{children}</Frame></LiveProvider>;
