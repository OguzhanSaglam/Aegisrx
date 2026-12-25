"use client";
import { useRouter } from "next/navigation";
import type { FormEvent } from "react";
import { Wordmark } from "@/components/shell";
import { Button, ErrorText, Field } from "@/components/ui";
import { api, useAction } from "@/lib/api";

export default function Login() {
  const router = useRouter();
  const { busy, error, run } = useAction();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => {
      await api("/auth/login", "POST", { email: form.get("email"), password: form.get("password") });
      router.replace("/missions");
    });
  };
  return (
    <main className="grid min-h-screen lg:grid-cols-[1.35fr_1fr]">
      <div className="flex flex-col justify-between gap-12 p-6 sm:p-12">
        <Wordmark />
        <div>
          <h1 className="max-w-[13ch] text-[clamp(2.4rem,5.6vw,5.25rem)]! leading-[0.98]!">No claim without a measurement.</h1>
          <p className="mt-6 max-w-[46ch] text-lg text-dim">Set an objective and its limits. AEGIS-RX tests one idea at a time in isolation and keeps only what the numbers support.</p>
        </div>
        <Ruler />
      </div>
      <form onSubmit={submit} className="sheet flex flex-col justify-center p-6 py-12 sm:p-12">
        <div className="w-full max-w-sm space-y-5">
          <h2 className="text-2xl!">Sign in</h2>
          <Field label="Email"><input className="field" name="email" type="email" autoComplete="username" required /></Field>
          <Field label="Password"><input className="field" name="password" type="password" autoComplete="current-password" required /></Field>
          <ErrorText>{error}</ErrorText>
          <Button type="submit" tone="primary" className="w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
          <p className="text-sm text-dim">The setup command creates the first account. An owner can add more in Settings.</p>
        </div>
      </form>
    </main>
  );
}

/** A plain rule with one mark: the instrument the whole product is built around. No values, so it claims nothing. */
const Ruler = () => (
  <div aria-hidden className="relative hidden h-10 border-b border-dim sm:block">
    {Array.from({ length: 61 }, (_, i) => <i key={i} className="absolute bottom-0 w-px bg-dim" style={{ left: `${(Math.log10(1 + i * 0.15) / 1) * 100}%`, height: i % 10 === 0 ? 16 : i % 5 === 0 ? 10 : 5 }} />)}
    <i className="absolute bottom-0 h-10 w-[3px] bg-accent" style={{ left: "61%" }} />
  </div>
);
