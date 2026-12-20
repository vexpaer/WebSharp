export const computeThreshold = 0.9;
export function compare(row) {
  const direct = row.directSamples[0]?.throughput;
  const runtime = row.positronSamples[0]?.throughput;
  const monitored = row.monitoredSamples[0]?.throughput;
  row.targetRatio = computeThreshold;
  if (!(direct > 0) || !Number.isFinite(runtime) || !Number.isFinite(monitored))
    return;
  row.ratio = runtime / direct;
  row.monitoredRatio = monitored / direct;
  row.observedAtOrAboveTarget = row.ratio >= computeThreshold;
  row.monitoredAtOrAboveTarget = row.monitoredRatio >= computeThreshold;
  // A single point estimate does not establish sustained performance.
}
