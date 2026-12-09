/**
 * Opt-in, content-free UI latency markers for release measurements.
 *
 * Markers are kept only for the current page. Recording is disabled unless
 * `__DSSH_DATABASE_PERF__` is true, so normal users pay no storage or event
 * overhead and no SQL, value, host or credential reaches this module.
 */
export type DatabasePerformanceMarker =
  | "first_batch_received"
  | "first_row_visible"
  | "input_to_visible";

export interface DatabasePerformanceSample {
  marker: DatabasePerformanceMarker;
  durationMs: number;
}

interface ProbeState {
  batchAt: number | null;
  samples: DatabasePerformanceSample[];
  inputAt: number | null;
}

const MAX_SAMPLES = 512;
const probe: ProbeState = { batchAt: null, samples: [], inputAt: null };

function enabled() {
  return typeof globalThis !== "undefined"
    && (globalThis as { __DSSH_DATABASE_PERF__?: boolean }).__DSSH_DATABASE_PERF__ === true;
}

export function resetDatabasePerformanceProbe() {
  probe.batchAt = null;
  probe.inputAt = null;
  probe.samples.length = 0;
}

export function markFirstBatchReceived(now = performance.now()) {
  if (!enabled()) return;
  if (probe.batchAt === null) probe.batchAt = now;
}

/** Resolves the driver-first-batch to the first painted grid frame. */
export function markFirstRowVisible(now = performance.now()) {
  if (!enabled() || probe.batchAt === null) return;
  const durationMs = Math.max(0, now - probe.batchAt);
  probe.batchAt = null;
  record({ marker: "first_row_visible", durationMs });
}

export function markInputStart(now = performance.now()) {
  if (!enabled()) return;
  probe.inputAt = now;
}

export function markInputVisible(now = performance.now()) {
  if (!enabled() || probe.inputAt === null) return;
  const durationMs = Math.max(0, now - probe.inputAt);
  probe.inputAt = null;
  record({ marker: "input_to_visible", durationMs });
}

export function databasePerformanceSamples(): DatabasePerformanceSample[] {
  return probe.samples.slice();
}

function record(sample: DatabasePerformanceSample) {
  if (sample.durationMs < 0 || !Number.isFinite(sample.durationMs)) return;
  probe.samples.push(sample);
  if (probe.samples.length > MAX_SAMPLES) probe.samples.shift();
}

export function percentile(values: number[], fraction: number) {
  if (!values.length || fraction < 0 || fraction > 1) throw new Error("无法汇总空的性能样本。");
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)];
}

export function summarizeDatabasePerformance(samples: DatabasePerformanceSample[]) {
  const summarize = (marker: DatabasePerformanceMarker) => {
    const values = samples.filter(sample => sample.marker === marker).map(sample => sample.durationMs);
    return values.length
      ? { count: values.length, p50: percentile(values, 0.5), p95: percentile(values, 0.95) }
      : null;
  };
  return {
    firstRowVisible: summarize("first_row_visible"),
    inputToVisible: summarize("input_to_visible"),
  };
}
