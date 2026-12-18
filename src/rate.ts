import type { Measurement, RateStats } from './types';

function wrapOffset(seconds: number): number {
  const span = 12 * 60 * 60;
  return ((seconds + span / 2) % span + span) % span - span / 2;
}

export function calculateRate(measurements: Measurement[]): RateStats {
  const sorted = [...measurements].sort((a, b) => a.capturedAt - b.capturedAt);
  const points: RateStats['points'] = [];
  const segmentRates: number[] = [];
  let running = 0;
  let previous: Measurement | undefined;

  for (const item of sorted) {
    if (previous && item.seriesId === previous.seriesId) {
      const dt = item.capturedAt - previous.capturedAt;
      const offsetDelta = wrapOffset(item.offsetSeconds - previous.offsetSeconds);
      if (dt > 0) running += offsetDelta;
      if (dt >= 6 * 60 * 60 * 1000) segmentRates.push(offsetDelta / (dt / 86_400_000));
    } else {
      running = item.offsetSeconds;
    }
    points.push({ x: (item.capturedAt - (sorted[0]?.capturedAt ?? item.capturedAt)) / 86_400_000, y: running, time: item.capturedAt });
    previous = item;
  }

  if (points.length < 2) return { rate: null, standardDeviation: null, count: points.length, points, segmentRates };

  const meanX = points.reduce((sum, point) => sum + point.x, 0) / points.length;
  const meanY = points.reduce((sum, point) => sum + point.y, 0) / points.length;
  const denominator = points.reduce((sum, point) => sum + (point.x - meanX) ** 2, 0);
  const rate = denominator === 0
    ? null
    : points.reduce((sum, point) => sum + (point.x - meanX) * (point.y - meanY), 0) / denominator;
  const rateMean = segmentRates.length ? segmentRates.reduce((sum, value) => sum + value, 0) / segmentRates.length : null;
  const standardDeviation = segmentRates.length > 1 && rateMean !== null
    ? Math.sqrt(segmentRates.reduce((sum, value) => sum + (value - rateMean) ** 2, 0) / segmentRates.length)
    : null;

  return { rate, standardDeviation, count: points.length, points, segmentRates };
}
