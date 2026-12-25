# Architecture

```text
browser ─► web (Next.js) ─► api (Fastify) ─► PostgreSQL ◄─ worker ─► sandbox containers
                                                             └────► model endpoint, git remote
```

| Part | Responsibility |
|---|---|
| `apps/web` | Console. Talks only to the API through a same-origin rewrite. |
| `apps/api` | Accounts, validation, reads, approvals, live events. Runs no repository code and has no Docker access. |
| `apps/worker` | Claims tasks, calls models, commits patches, starts one container per run, recovers lost work. |
| `packages/core` | State machine, workflow, statistics, policy, redaction, provider client, artifact store. |
| `db/migrations` | Schema, including the triggers that protect history. |

TypeScript runs directly on Node.js 22; only the console has a build step.

## Decisions

**PostgreSQL is the queue.** Tasks are claimed with `SKIP LOCKED`, a lease and a fencing token. A result and the state
change it causes commit in one transaction, so there is no second system to keep in step. `LISTEN/NOTIFY` wakes the
event stream, and the events table is the source of truth.

**The mission row is the lock.** Every transition locks the mission first, then its tasks. Pause, cancel, recovery and
completion therefore cannot interleave or deadlock.

**A worker that loses its lease loses its result.** Lost work is recorded as interrupted and never counted as success.

**One run at a time per host.** Parallel benchmarks disturb each other. Other tasks may run side by side.

**Model output is untrusted.** Each role has a strict schema. Paths are checked before writing and again from git.
Symbolic links are refused. A model never sees a tool, a shell or a secret.

**Without a model,** the `builtin` provider writes a standard plan and leaves ideas and code to a person. For the
bundled example it also knows four fixed patches, so the tour works offline. Those patches are scripted; the
measurements are not.

## Data

`missions` own `hypotheses`, `experiments`, `tasks` and `experiment_runs`; runs own `benchmark_results` and `artifacts`.
Artifacts are stored by SHA-256 and verified on every read. `events`, `benchmark_results`, `artifacts`, `checkpoints`,
`evaluations`, `memory_entries` and finished runs reject changes. The API is described in [`openapi.json`](openapi.json).
