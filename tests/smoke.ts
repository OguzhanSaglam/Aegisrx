/** Drives the guided example through the public address of a running installation. */
const base = process.env.APP_URL ?? "http://localhost:3000";
let cookie = "";
const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${base}/api/v1${path}`, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response;
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

for (let i = 0; ; i++) {
  if (await fetch(`${base}/api/v1/health`).then((r) => r.ok, () => false)) break;
  if (i > 60) throw new Error("the installation did not become healthy");
  await wait(2000);
}
const login = await call("POST", "/auth/login", { email: process.env.ADMIN_EMAIL ?? "admin@example.com", password: process.env.ADMIN_PASSWORD });
cookie = login.headers.get("set-cookie")!.split(";")[0];
const { id }: any = await (await call("POST", "/missions/example")).json();
for (let i = 0; i < 60 && !((await (await call("GET", "/repositories")).json()) as any).items.every((r: any) => r.status === "ready"); i++) await wait(1000);
await call("POST", `/missions/${id}/start`);

let last = "";
for (const end = Date.now() + 8 * 60_000; ; await wait(1000)) {
  if (Date.now() > end) throw new Error(`timed out in ${last}`);
  const mission: any = await (await call("GET", `/missions/${id}`)).json();
  if (mission.status !== last) console.log((last = mission.status), "|", mission.status_reason);
  if (mission.status === "awaiting_approval") for (const a of mission.approvals) await call("POST", `/approvals/${a.id}/decision`, { decision: "approve" });
  if (mission.status === "completed") break;
  if (["blocked", "failed"].includes(mission.status)) throw new Error(mission.status_reason);
}
const patch = await (await call("GET", `/missions/${id}/patch`)).text();
if (!patch.includes("textindex/core.py")) throw new Error("the patch is empty");
console.log(`completed with a patch of ${patch.length} characters`);
