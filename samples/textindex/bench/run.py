"""Benchmark: rank the 25 most frequent terms of a fixed synthetic corpus."""
import json
import os
import random
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from textindex import top_terms  # noqa: E402

rng = random.Random(int(os.environ.get("AEGIS_SEED", "0")))
vocabulary = [f"measurement{i}" for i in range(110)] + ["çiçek", "ağaç", "Şehir"]
weights = [1 / (i + 1) for i in range(len(vocabulary))]
texts = [" ".join(rng.choices(vocabulary, weights, k=300)) + "." for _ in range(300)]

start = time.perf_counter()
result = top_terms(texts, 25)
elapsed = (time.perf_counter() - start) * 1000
assert len(result) == 25
print("AEGIS_METRIC " + json.dumps({"name": "latency_ms", "value": round(elapsed, 4), "unit": "ms"}))
