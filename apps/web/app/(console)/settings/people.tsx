"use client";
import { type FormEvent, useState } from "react";
import { Button, Dialog, ErrorText, Field, Loading, Section, Status } from "@/components/ui";
import { api, type Row, useAction, useLive, useQuery } from "@/lib/api";

export function People() {
  const { user } = useLive();
  const { data, error, reload } = useQuery<{ items: Row[] }>("/users");
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<Row | null>(null);
  const { busy, error: failed, run, setError } = useAction();
  if (!data) return <Section title="People"><Loading error={error} /></Section>;
  const owner = user!.role === "owner";
  const change = (id: string, body: Row) => run(async () => {
    await api(`/users/${id}`, "PATCH", body);
    await reload();
  });
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.currentTarget));
    void run(async () => {
      setSecret(await api("/users", "POST", body));
      setAdding(false);
      await reload();
    });
  };
  return (
    <Section title="People" hint="Owners decide and change settings. Viewers can only read." actions={owner && <Button onClick={() => { setError(""); setAdding(true); }}>Add person</Button>}>
      {!adding && <ErrorText>{failed}</ErrorText>}
      <ul className="divide-y divide-line/60">{data.items.map((p) => (
        <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3 first:pt-0">
          <div><p className="font-medium">{p.name}{p.id === user!.id && <span className="font-normal text-dim"> (you)</span>}</p><p className="text-dim">{p.email}, {p.role}{p.disabled && <span className="ml-3"><Status value="blocked" label="No access" /></span>}</p></div>
          {owner && p.id !== user!.id && <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => change(p.id, { role: p.role === "owner" ? "viewer" : "owner" })}>Make {p.role === "owner" ? "viewer" : "owner"}</Button>
            <Button disabled={busy} onClick={() => run(async () => setSecret(await api(`/users/${p.id}/reset-password`, "POST")))}>Reset password</Button>
            <Button tone={p.disabled ? "plain" : "danger"} disabled={busy} onClick={() => change(p.id, { disabled: !p.disabled })}>{p.disabled ? "Restore access" : "Remove access"}</Button>
          </div>}
        </li>))}</ul>
      {adding && <Dialog title="Add person" onClose={() => setAdding(false)}><form className="space-y-4" onSubmit={add}>
        <Field label="Name"><input className="field" name="name" required /></Field><Field label="Email"><input className="field" name="email" type="email" required /></Field>
        <Field label="Role"><select className="field" name="role" defaultValue="viewer"><option value="viewer">Viewer: read only</option><option value="owner">Owner: full control</option></select></Field>
        <ErrorText>{failed}</ErrorText><div className="flex justify-end gap-2"><Button onClick={() => setAdding(false)}>Close</Button><Button type="submit" tone="primary" disabled={busy}>Add person</Button></div>
      </form></Dialog>}
      {secret && <Dialog title="Temporary password" onClose={() => setSecret(null)}>
        <p>Give this to {secret.email} over a safe channel. It is shown only once; they should change it after signing in.</p>
        <p className="mt-4 border-y py-3 font-mono text-lg select-all">{secret.temporary_password}</p>
        <div className="mt-6 flex justify-end"><Button tone="primary" onClick={() => setSecret(null)}>I have copied it</Button></div>
      </Dialog>}
    </Section>
  );
}

export function Password() {
  const { busy, error, run, setError } = useAction();
  const [done, setDone] = useState(false);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setDone(false);
    if (f.get("next") !== f.get("repeat")) return setError("The new passwords do not match");
    void run(async () => {
      await api("/auth/password", "POST", { current: f.get("current"), next: f.get("next") });
      form.reset();
      setDone(true);
    });
  };
  return (
    <Section title="Your password" hint="Changing it signs you out everywhere else.">
      <form onSubmit={submit} className="grid max-w-3xl items-start gap-4 sm:grid-cols-3">
        <Field label="Current password"><input className="field" name="current" type="password" autoComplete="current-password" required /></Field>
        <Field label="New password" hint="At least 12 characters"><input className="field" name="next" type="password" autoComplete="new-password" minLength={12} required /></Field>
        <Field label="Repeat new password"><input className="field" name="repeat" type="password" autoComplete="new-password" minLength={12} required /></Field>
        <div className="space-y-3 sm:col-span-3"><ErrorText>{error}</ErrorText>{done && <p role="status" className="text-ok">Password changed.</p>}<Button type="submit" disabled={busy}>Change password</Button></div>
      </form>
    </Section>
  );
}
