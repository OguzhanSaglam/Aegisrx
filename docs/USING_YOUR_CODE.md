# Using your own code

## What a repository needs

| | Rule |
|---|---|
| Test command | Exits with 0 only when everything is correct. This is the correctness gate, so weak tests mean weak guarantees. |
| Benchmark command | One process start is one trial. Prints exactly one `AEGIS_METRIC` line per metric. |
| Profile command | Optional. Its output helps a model find the slow part. |
| Benchmark files | Paths whose content defines the workload. Their hash is the suite version. |

Commands run with `sh -c` in the repository root. The repository is read-only; write to `/tmp`.
The commit is exported with `git archive`, so there is no `.git` directory, submodule or LFS content.

```text
AEGIS_METRIC {"name":"latency_ms","value":12.3,"unit":"ms"}
```

Name and unit must match the mission. A second line with the same name invalidates the run, because the
code under test could have printed it. Values must be above zero.

**Good benchmarks** take 50 ms to a few seconds, measure only the interesting part, and use fixed input.
`AEGIS_SEED` is always the same number, so use it for random data.

## The sandbox image

Runs have no network. Install tools and dependencies in `worker-image/Dockerfile`, then rebuild:

```bash
docker compose build worker-image
```

You can also build a separate image per project and create an execution profile for it in Settings.
The image must exist on the worker host; it is never pulled during a run.

### Python

```dockerfile
FROM python:3.13-slim
COPY requirements.txt /tmp/
RUN pip install --no-cache-dir -r /tmp/requirements.txt pytest
USER 65534:65534
```

Test: `python -m pytest -q -p no:cacheprovider`. Benchmark: `python bench/run.py`, with

```python
import json, time
from mypackage import work
start = time.perf_counter()
work()
print("AEGIS_METRIC " + json.dumps({"name": "latency_ms", "value": (time.perf_counter() - start) * 1000, "unit": "ms"}))
```

### Node.js

```dockerfile
FROM node:22-slim
WORKDIR /deps
COPY package.json package-lock.json ./
RUN npm ci
ENV NODE_PATH=/deps/node_modules PATH=/deps/node_modules/.bin:$PATH
USER 65534:65534
```

`NODE_PATH` works for `require`. ES modules do not use it; bundle first or place the dependencies in `/node_modules`,
which Node finds from `/workspace`.

### C, C++, Rust, Go

The default image has GCC; add other toolchains. Build into `/tmp` as part of the command:

```bash
gcc -O2 -o /tmp/bench bench/bench.c src/*.c && /tmp/bench
```

This compiles once per trial, outside the measured time if the program measures itself. Build tools must not download
anything: vendor the dependencies or place their cache in the image, and point the output to `/tmp`
(`CARGO_TARGET_DIR=/tmp/target cargo test --offline`, `GOCACHE=/tmp/go go test ./...`). Raise the scratch space of
the execution profile if a build needs it.

## Connecting the repository

- **https URL.** An owner approves the network access before the first clone. For private repositories, put a
  read-only token into `worker.env` as `AEGIS_SECRET_<NAME>` and enter that name.
- **Folder.** Copy or clone it into `import/` and enter the folder name. Its files must be readable by the worker.

**Synchronize** fetches newer commits for new missions. Running missions keep the commit they started with.

## Connecting a model

Settings, Model providers, Add. Common base URLs, as seen from the worker container:

| Server | Base URL |
|---|---|
| Ollama on the same machine | `http://host.docker.internal:11434/v1` |
| vLLM | `http://<host>:8000/v1` |
| OpenAI | `https://api.openai.com/v1` with a key variable |

1. Tick the permission to send repository content. Without it, missions stop instead of leaking code.
2. **Characters per request** must fit the context window. Four characters are roughly one token.
   Ollama must listen on all interfaces (`OLLAMA_HOST=0.0.0.0`) to be reachable from a container. Also raise `num_ctx`; its default is small.
3. **Test connection**, then **Use for all agents**. Roles can use different models on the Agents page.

The model must answer with JSON and return complete files. Small models often fail at that; such an idea is
rejected after three attempts and the mission goes on.

## Taking the result

On the Code page, **Download accepted patch**. In a clone of your repository, at the original commit:

```bash
git am rx-0001.patch
```
