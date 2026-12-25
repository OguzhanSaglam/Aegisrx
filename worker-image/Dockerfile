# The image that untrusted runs execute in. Runs have no network, so every tool and every
# dependency your tests and benchmarks need must be installed here. See docs/USING_YOUR_CODE.md.
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip python3-venv build-essential git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
USER 65534:65534
