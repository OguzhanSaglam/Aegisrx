export interface Summary {
  n: number;
  mean: number;
  median: number;
  stddev: number;
  cv: number;
  min: number;
  max: number;
  outliers: number;
}

const quantile = (sorted: number[], q: number) => {
  const pos = (sorted.length - 1) * q;
  const low = Math.floor(pos);
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (pos - low);
};

export function summarize(values: number[]): Summary {
  if (!values.length) throw new Error("no samples");
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.length > 1 ? values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1) : 0;
  const stddev = Math.sqrt(variance);
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);
  const fence = 1.5 * (q3 - q1);
  return {
    n: values.length,
    mean,
    median: quantile(sorted, 0.5),
    stddev,
    cv: mean ? stddev / Math.abs(mean) : 0,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    outliers: values.filter((v) => v < q1 - fence || v > q3 + fence).length,
  };
}

// Two-sided 95 % critical values of Student's t.
const T95: [number, number][] = [
  [1, 12.706], [2, 4.303], [3, 3.182], [4, 2.776], [5, 2.571], [6, 2.447], [7, 2.365], [8, 2.306], [9, 2.262],
  [10, 2.228], [12, 2.179], [15, 2.131], [20, 2.086], [30, 2.042], [60, 2.0], [120, 1.98],
];
/** Rounds the degrees of freedom down, so the interval is never too narrow. */
export const tCritical = (df: number): number => {
  if (df < 1) return Infinity;
  if (df > 1000) return 1.962;
  return T95.filter(([d]) => d <= df).at(-1)![1];
};

export type Direction = "lower" | "higher";
export interface Speedup {
  ratio: number;
  low: number;
  high: number;
}

/**
 * Ratio of means with a 95 % interval (Welch degrees of freedom, delta method on the log ratio).
 * Above 1 always means the candidate is better, whichever direction the metric has.
 */
export function speedup(control: number[], candidate: number[], direction: Direction): Speedup {
  if (control.length < 2 || candidate.length < 2) throw new Error("at least two samples per variant are required");
  const a = summarize(control);
  const b = summarize(candidate);
  if (a.mean <= 0 || b.mean <= 0) throw new Error("ratio comparison needs positive measurements");
  const ratio = direction === "lower" ? a.mean / b.mean : b.mean / a.mean;
  const va = a.cv ** 2 / a.n;
  const vb = b.cv ** 2 / b.n;
  const v = va + vb;
  if (v === 0) return { ratio, low: ratio, high: ratio };
  const df = v ** 2 / (va ** 2 / (a.n - 1) + vb ** 2 / (b.n - 1));
  const margin = tCritical(df) * Math.sqrt(v);
  return { ratio, low: ratio * Math.exp(-margin), high: ratio * Math.exp(margin) };
}
