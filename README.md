# AEGIS-RX

**Improve code with evidence.** You set a goal you can measure and the limits. AEGIS-RX tests one idea
at a time in an isolated sandbox and keeps only what your tests and the numbers support.

[![CI](https://github.com/OguzhanSaglam/Aegisrx/actions/workflows/ci.yml/badge.svg)](https://github.com/OguzhanSaglam/Aegisrx/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![Mission Control: four tested ideas on one speedup scale, two of them accepted](docs/screenshots/mission-control.png)

An agent that says "this is faster" is not evidence. Here, a change counts only when

- your test suite passes on it in isolation,
- it was measured against the original and the current code, in two sessions with mirrored order,
- the 95% interval of the gain is above 1 in both sessions,
- and it touches only the files you allowed.

Rejected ideas stay on record with the reason. The accepted ones leave as a patch for `git am`.

## Quick start

You need Docker with Compose 2.24 or newer, on Linux, macOS or Windows (WSL 2).

```bash
git clone https://github.com/OguzhanSaglam/Aegisrx.git
cd Aegisrx
cp .env.example .env      # set POSTGRES_PASSWORD and ADMIN_PASSWORD
docker compose up --build -d
```

Open <http://localhost:3000>, sign in with `admin@example.com` and your password, and choose
**Try the guided example**. It needs no model and takes about two minutes.

## Use it on your code

1. **Teach the sandbox your tools.** Runs have no network, so dependencies go into
   [`worker-image/Dockerfile`](worker-image/Dockerfile).
2. **Print one line per benchmark run:** `AEGIS_METRIC {"name":"latency_ms","value":12.3,"unit":"ms"}`
3. **Connect the repository** in Settings, by https URL (private ones with a read-only token) or from
   the `import/` folder.
4. **Connect a model** (optional): any OpenAI-compatible endpoint, such as Ollama, vLLM or a gateway.
   Without one, you write the hypotheses and patches and the same gates apply.

The [guide to your own code](docs/USING_YOUR_CODE.md) has complete examples for Python, Node.js and C.

## What you get

| | |
|---|---|
| **Mission Control** | Every idea on one scale, with its gates, its interval and your target |
| **Approvals** | Nothing runs before you approve the plan. Final results, network access and, if you want, each code change need a person too |
| **Experiment Lab** | Every trial, exact commit, image digest, environment fingerprint, logs |
| **Limits** | Runtime, runs, ideas and model tokens per mission; memory, CPU and processes per run |
| **Recovery** | A crashed worker leaves an interrupted run on record, and the task continues elsewhere |
| **History** | Runs, measurements, events and checkpoints cannot be changed, enforced by the database |
| **API** | OpenAPI at `/api/docs`, live events, Prometheus metrics |

![Experiment Lab: every trial of three variants on a shared axis](docs/screenshots/experiment-lab.png)

## Security

Repository code runs without network, capabilities or root, on a read-only file system, with hard limits.
The worker needs the Docker socket, which equals root on its host: **give it a dedicated machine or VM**
and put the console behind TLS. Containers share the host kernel; do not run code from people you distrust
on a machine that matters. AEGIS-RX has not had an external security audit.
Details are in [Operations](docs/OPERATIONS.md); report problems as described in [SECURITY.md](SECURITY.md).

## Scope

- One worker host, one workspace per installation.
- Artifacts are stored on the local volume.
- Sandboxes have no GPU and no network.
- Agents read the repository and what you add to Research. They do not browse the web.

## Documentation

[Using your own code](docs/USING_YOUR_CODE.md) | [Operations](docs/OPERATIONS.md) | [How evidence works](docs/EVIDENCE.md) | [Architecture](docs/ARCHITECTURE.md) | [Design system](docs/DESIGN_SYSTEM.md) | [Changelog](CHANGELOG.md)

Contributions are welcome: start with [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
