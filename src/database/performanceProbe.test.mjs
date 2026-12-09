import assert from "node:assert/strict";
import test from "node:test";
import {
  databasePerformanceSamples,
  markFirstBatchReceived,
  markFirstRowVisible,
  markInputStart,
  markInputVisible,
  percentile,
  resetDatabasePerformanceProbe,
  summarizeDatabasePerformance,
} from "./performanceProbe.ts";

test("performance probe is inert unless explicitly enabled", () => {
  resetDatabasePerformanceProbe();
  globalThis.__DSSH_DATABASE_PERF__ = false;
  markFirstBatchReceived(10);
  markFirstRowVisible(20);
  markInputStart(30);
  markInputVisible(40);
  assert.deepEqual(databasePerformanceSamples(), []);
});

test("performance probe records first batch to visible and input latency without content", () => {
  resetDatabasePerformanceProbe();
  globalThis.__DSSH_DATABASE_PERF__ = true;
  markFirstBatchReceived(100);
  markFirstBatchReceived(200);
  markFirstRowVisible(250);
  markFirstRowVisible(300);
  markInputStart(400);
  markInputVisible(450);
  assert.deepEqual(databasePerformanceSamples(), [
    { marker: "first_row_visible", durationMs: 150 },
    { marker: "input_to_visible", durationMs: 50 },
  ]);
  assert.ok(!JSON.stringify(databasePerformanceSamples()).includes("SELECT"));
  globalThis.__DSSH_DATABASE_PERF__ = false;
  resetDatabasePerformanceProbe();
});

test("percentile is nearest-rank and ignores no samples silently", () => {
  assert.equal(percentile([10, 20, 30, 40, 50], 0.5), 30);
  assert.equal(percentile([10, 20, 30, 40, 50], 0.95), 50);
  assert.throws(() => percentile([], 0.95), /无法汇总/);
});

test("summary is grouped by marker and keeps sample counts explicit", () => {
  const summary = summarizeDatabasePerformance([
    { marker: "first_row_visible", durationMs: 40 },
    { marker: "first_row_visible", durationMs: 60 },
    { marker: "input_to_visible", durationMs: 80 },
  ]);
  assert.deepEqual(summary.firstRowVisible, { count: 2, p50: 40, p95: 60 });
  assert.deepEqual(summary.inputToVisible, { count: 1, p50: 80, p95: 80 });
  assert.equal(summarizeDatabasePerformance([]).firstRowVisible, null);
});
