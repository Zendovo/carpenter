export function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (n: number) => Number(sorted[Math.ceil(sorted.length * n) - 1]?.toFixed(3));
  return { n: sorted.length, p50: percentile(0.50), p95: percentile(0.95), min: percentile(0.01), max: percentile(1) };
}
