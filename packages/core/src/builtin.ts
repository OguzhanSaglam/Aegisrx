/**
 * The built-in rules used when no model is configured. This is NOT a language model.
 * It writes the standard plan and leaves ideas and code to a person. For the bundled
 * example repository it also knows four fixed patches, so the tour runs offline.
 */
import type { AgentRequest } from "./providers.ts";

interface Play {
  ref: string;
  statement: string;
  rationale: string;
  prediction: string;
  impact: number;
  confidence: number;
  cost: number;
  risk: number;
  summary: string;
  edits: [RegExp, string][];
}

const FILE = "textindex/core.py";
const body = (name: string) => new RegExp(`(def ${name}\\([^)]*\\):\\n    """[^"]*"""\\n)[\\s\\S]*?(?=\\n\\n\\ndef |$)`);

// Module head, with or without imports added by an earlier patch.
const HEAD = /("""\n)((?:\nimport \w+\n)*)(\n\ndef tokenize)/;

const PLAYS: Play[] = [
  {
    ref: "ascii-regex-tokenizer",
    statement: "Replacing the character loop in tokenize() with an ASCII regular expression removes most tokenization cost.",
    rationale: "tokenize() runs Python bytecode for every character. A compiled pattern does the scan in C.",
    prediction: "Mean latency drops noticeably; all tests keep passing.",
    impact: 0.9, confidence: 0.8, cost: 0.3, risk: 0.3,
    summary: "tokenize(): use re.findall with [a-z0-9]+ on lower-cased text.",
    edits: [
      [HEAD, `$1$2\nimport re\n\n_WORD = re.compile(r"[a-z0-9]+")\n$3`],
      [body("tokenize"), `$1    return _WORD.findall(text.lower())`],
    ],
  },
  {
    ref: "dict-term-counts",
    statement: "term_counts() scans a list for every token; a dictionary makes each lookup constant time.",
    rationale: "`token in terms` and `terms.index(token)` are linear in the vocabulary size and run once per token.",
    prediction: "Mean latency drops; output order is unchanged because dictionaries keep insertion order.",
    impact: 0.9, confidence: 0.9, cost: 0.4, risk: 0.4,
    summary: "term_counts(): count with a dict instead of parallel lists.",
    edits: [
      [body("term_counts"), `$1    counts = {}\n    for token in tokens:\n        counts[token] = counts.get(token, 0) + 1\n    return list(counts.items())`],
    ],
  },
  {
    ref: "heap-top-k",
    statement: "Selecting the top k with a heap is faster than sorting every term.",
    rationale: "A full sort is O(n log n) in vocabulary size; heapq.nsmallest is O(n log k).",
    prediction: "A small latency drop, if ranking is a visible share of the total.",
    impact: 0.5, confidence: 0.6, cost: 0.4, risk: 0.3,
    summary: "top_terms(): rank with heapq.nsmallest.",
    edits: [
      [HEAD, `$1$2\nimport heapq\n$3`],
      [/    ranked = sorted\(term_counts\(tokens\), key=(.*)\)\n    return ranked\[:k\]/, `    return heapq.nsmallest(k, term_counts(tokens), key=$1)`],
    ],
  },
  {
    ref: "unicode-regex-tokenizer",
    statement: "A Unicode-aware regular expression keeps tokenization semantics and moves the character scan into C.",
    rationale: "[^\\W_] matches exactly the characters isalnum() accepts. Lower-casing per character is only needed for non-ASCII words.",
    prediction: "Mean latency drops; the Unicode tests pass, unlike the ASCII variant.",
    impact: 0.7, confidence: 0.5, cost: 0.5, risk: 0.5,
    summary: "tokenize(): use re.findall with [^\\W_]+ and per-character lower-casing for non-ASCII words.",
    edits: [
      [HEAD, `$1$2\nimport re\n\n_WORD = re.compile(r"[^\\W_]+")\n$3`],
      [
        body("tokenize"),
        `$1    return [\n        w.lower() if w.isascii() else "".join(ch.lower() for ch in w)\n        for w in _WORD.findall(text)\n    ]`,
      ],
    ],
  },
];

export function applyPlay(ref: string, source: string): { summary: string; content: string } {
  const play = PLAYS.find((p) => p.ref === ref);
  if (!play) throw new Error("no model is configured to write this code; attach a patch to the hypothesis or add a model provider");
  let content = source;
  for (const [pattern, replacement] of play.edits) {
    if (!pattern.test(content)) throw new Error("the example patch does not apply to the current code");
    content = content.replace(pattern, replacement);
  }
  return { summary: play.summary, content: content.trimEnd() + "\n" };
}

export function builtinAgent(request: AgentRequest): unknown {
  const files: { path: string; content: string }[] = request.input.files ?? [];
  const source = files.find((f) => f.path === FILE && f.content.includes("aegis-sample: textindex"));
  switch (request.role) {
    case "orchestrator":
      return {
        summary: "Measure first, then test one change at a time against the measured baseline.",
        steps: [
          "Inventory the repository and record source files with content hashes.",
          "Run the test suite, a profile and the benchmark at the baseline commit.",
          "Rank hypotheses by expected impact, confidence, cost and risk.",
          "For each hypothesis: isolated patch, review, correctness tests, benchmark, evaluation, checkpoint.",
          "Stop when the acceptance criteria pass or a budget limit is reached.",
        ],
        risks: ["Shared-host noise can hide small effects.", "The benchmark covers one workload only."],
      };
    case "researcher":
      return {
        claims: source
          ? [
              { body: "tokenize() visits every character in interpreted code and builds words by string concatenation.", file: FILE },
              { body: "term_counts() performs two linear list scans per repeated token.", file: FILE },
              { body: "The tests require Unicode words to stay whole and underscores to separate words.", file: "tests/test_core.py" },
            ].filter((claim) => files.some((f) => f.path === claim.file))
          : [],
        questions: source ? ["Which share of the benchmark is tokenization and which is counting?"] : [],
      };
    case "hypothesis_analyst": {
      const known = new Set<string>(request.input.known_refs ?? []);
      return {
        hypotheses: source
          ? PLAYS.filter((p) => !known.has(p.ref)).map(({ ref, statement, rationale, prediction, impact, confidence, cost, risk }) => ({
              ref, statement, rationale, prediction, impact, confidence, cost, risk,
            }))
          : [],
      };
    }
    case "engineer": {
      if (!source) throw new Error("no model is configured to write this code; attach a patch to the hypothesis or add a model provider");
      const { summary, content } = applyPlay(request.input.hypothesis.ref, source.content);
      return { summary, files: [{ path: FILE, content }] };
    }
    case "reviewer":
      return {
        approve: true,
        summary: "No model reviewed this patch. Only the automatic policy checks were applied.",
        findings: [],
      };
    case "memory_curator":
      return { summary: request.input.facts.join(" ") };
    default:
      throw new Error(`the built-in rules have no output for ${request.role}`);
  }
}
