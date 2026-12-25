"use client";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";

export type Row = Record<string, any>;
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api(path: string, method = "GET", body?: unknown): Promise<any> {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, "The server cannot be reached");
  }
  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!response.ok) throw new ApiError(response.status, data?.error?.message ?? `Request failed (${response.status})`);
  return data;
}

interface Live { version: number; connected: boolean; user: Row | null }
const LiveContext = createContext<Live>({ version: 0, connected: false, user: null });
export const useLive = () => useContext(LiveContext);

/** Holds the signed-in user and one event stream. Every event makes mounted queries reload. */
export function LiveProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Row | null>(null);
  const [version, setVersion] = useState(0);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();

  useEffect(() => {
    api("/auth/me").then(setUser, (e: ApiError) => (e.status === 401 ? router.replace("/login") : setError(e.message)));
  }, [router]);
  useEffect(() => {
    if (!user) return;
    const source = new EventSource("/api/v1/events/stream");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bump = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        setVersion((v) => v + 1);
      }, 350);
    };
    source.onopen = () => {
      setConnected(true);
      bump();
    };
    source.onerror = () => setConnected(false);
    source.onmessage = bump;
    return () => {
      source.close();
      clearTimeout(timer);
    };
  }, [user]);

  if (error) return <p role="alert" className="p-8 text-bad">{error}. Reload the page to try again.</p>;
  if (!user) return <p className="p-8 text-dim">Loading…</p>;
  return <LiveContext.Provider value={{ version, connected, user }}>{children}</LiveContext.Provider>;
}

export function useQuery<T = any>(path: string | null, poll = 0) {
  const { version } = useLive();
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string }>({ path: null, data: null, error: "" });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const ticket = ++latest.current;
    try {
      const data = await api(path);
      if (ticket === latest.current) setState({ path, data, error: "" });
    } catch (e) {
      if (ticket === latest.current) setState((s) => ({ path, data: s.path === path ? s.data : null, error: (e as Error).message }));
    }
  }, [path]);
  useEffect(() => void reload(), [reload, version]);
  useEffect(() => {
    if (!poll) return;
    const timer = setInterval(reload, poll);
    return () => clearInterval(timer);
  }, [poll, reload]);
  const current = state.path === path;
  return { data: current ? state.data : null, error: current ? state.error : "", reload };
}

/** Run a mutation once at a time and keep its error message. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run, setError };
}

/** Mission shared by all mission-scoped pages: ?mission= wins, then the last one used, then the newest. */
export function useMission() {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const list = useQuery<{ items: Row[] }>("/missions");
  const [stored, setStored] = useState<string | null>(null);
  useEffect(() => {
    try {
      setStored(localStorage.getItem("aegis.mission"));
    } catch {}
  }, []);
  const wanted = params.get("mission");
  const missions = list.data?.items ?? [];
  const mission = missions.find((m) => m.id === wanted) ?? missions.find((m) => m.id === stored) ?? missions[0] ?? null;
  const select = (id: string) => {
    remember(id);
    router.replace(`${pathname}?mission=${id}`);
  };
  return { mission, missions, select, loading: !list.data && !list.error, error: list.error };
}
export function remember(id: string) {
  try {
    localStorage.setItem("aegis.mission", id);
  } catch {}
}

export const short = (sha?: string | null) => sha?.slice(0, 8) ?? "–";
export const num = (v: number | null | undefined, digits = 4) => (v === null || v === undefined ? "–" : Number(v.toPrecision(digits)).toLocaleString("en-US", { maximumFractionDigits: 6 }));
export const ms = (v: number | null | undefined) => (v === null || v === undefined ? "–" : v < 1000 ? `${Math.round(v)} ms` : v < 60_000 ? `${(v / 1000).toFixed(1)} s` : `${Math.floor(v / 60_000)} min ${Math.round((v % 60_000) / 1000)} s`);
export const when = (v?: string | null) => (v ? new Date(v).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "–");
export const words = (v: string) => v.replaceAll("_", " ");
