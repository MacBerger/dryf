import type { DialEstimate } from './types';

interface AnalyzeRequest {
  id: number;
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  radius: number;
}

interface Ray {
  angle: number;
  score: number;
  reach: number;
  width: number;
  continuity: number;
  radialStrength: number[];
}

function luminance(data: Uint8ClampedArray, width: number, x: number, y: number): number {
  const px = Math.max(0, Math.min(width - 1, Math.round(x)));
  const py = Math.max(0, Math.min(data.length / 4 / width - 1, Math.round(y)));
  const index = (py * width + px) * 4;
  return data[index] * 0.2126 + data[index + 1] * 0.7152 + data[index + 2] * 0.0722;
}

function angularDistance(a: number, b: number): number {
  const delta = Math.abs(a - b) % 360;
  return Math.min(delta, 360 - delta);
}

function estimate(data: AnalyzeRequest): DialEstimate {
  const { pixels, width, centerX, centerY, radius } = data;
  const step = Math.max(2, radius * 0.02);
  const radii: number[] = [];
  // Hour indices sit close to the dial edge. Restrict the scan to the hand roots
  // and middle of the dial so a bright 12 marker cannot masquerade as a hand.
  for (let r = radius * 0.12; r <= radius * 0.54; r += step) radii.push(r);
  const radialStrength = Array.from({ length: 360 }, () => [] as number[]);
  const scores = new Array<number>(360).fill(0);

  for (let degree = 0; degree < 360; degree += 1) {
    const angle = (degree * Math.PI) / 180;
    for (const r of radii) {
      const x = centerX + Math.sin(angle) * r;
      const y = centerY - Math.cos(angle) * r;
      const center = luminance(pixels, width, x, y);
      const neighbors = [
        luminance(pixels, width, centerX + Math.sin(angle - 0.055) * r, centerY - Math.cos(angle - 0.055) * r),
        luminance(pixels, width, centerX + Math.sin(angle + 0.055) * r, centerY - Math.cos(angle + 0.055) * r),
        luminance(pixels, width, centerX + Math.sin(angle - 0.14) * r, centerY - Math.cos(angle - 0.14) * r),
        luminance(pixels, width, centerX + Math.sin(angle + 0.14) * r, centerY - Math.cos(angle + 0.14) * r),
      ].sort((a, b) => a - b);
      const background = (neighbors[1] + neighbors[2]) / 2;
      const contrast = Math.max(0, Math.abs(center - background) - 10);
      radialStrength[degree].push(contrast);
      scores[degree] += contrast * (1.25 - r / radius);
    }
  }

  const rays: Ray[] = [];
  for (let degree = 0; degree < 360; degree += 1) {
    const left = scores[(degree + 359) % 360];
    const right = scores[(degree + 1) % 360];
    if (scores[degree] < left || scores[degree] < right) continue;
    const strengths = radialStrength[degree];
    const active = strengths.map((value) => value > 20);
    const activeIndexes = active.flatMap((isActive, index) => isActive ? [index] : []);
    let longestRun = 0;
    let currentRun = 0;
    for (const isActive of active) {
      currentRun = isActive ? currentRun + 1 : 0;
      longestRun = Math.max(longestRun, currentRun);
    }
    if (activeIndexes.length < 6 || longestRun < 5) continue;
    const reach = radii[activeIndexes[activeIndexes.length - 1]] / radius;
    const continuity = longestRun / radii.length;
    let widthDegrees = 1;
    const threshold = scores[degree] * 0.58;
    for (let delta = 1; delta < 12; delta += 1) {
      if (scores[(degree + delta) % 360] >= threshold) widthDegrees += 1;
      else break;
    }
    for (let delta = 1; delta < 12; delta += 1) {
      if (scores[(degree - delta + 360) % 360] >= threshold) widthDegrees += 1;
      else break;
    }
    rays.push({ angle: degree, score: scores[degree], reach, width: widthDegrees, continuity, radialStrength: strengths });
  }

  rays.sort((a, b) => b.score * b.continuity - a.score * a.continuity);
  const candidates: Ray[] = [];
  for (const ray of rays) {
    if (candidates.every((candidate) => angularDistance(candidate.angle, ray.angle) > 5)) candidates.push(ray);
    if (candidates.length >= 12) break;
  }
  if (candidates.length < 2) return { hour: 12, minute: 0, second: 0, confidence: 0.12, angles: { hour: 0, minute: 0, second: 0 } };

  const seconds = candidates
    .filter((ray) => ray.reach > 0.35 && ray.width <= 4.5 && ray.continuity > 0.28)
    .sort((a, b) => (b.reach * b.continuity) / Math.max(1, b.width) - (a.reach * a.continuity) / Math.max(1, a.width))[0];
  const minute = candidates
    .filter((ray) => ray !== seconds && ray.reach > 0.42 && ray.width >= 2 && ray.width <= 20 && ray.continuity > 0.28)
    .sort((a, b) => b.reach * b.continuity - a.reach * a.continuity)[0];

  const secondAngle = seconds?.angle ?? candidates[2]?.angle ?? candidates[1].angle;
  const minuteAngle = minute?.angle ?? candidates.find((ray) => ray !== seconds)?.angle ?? candidates[1].angle;
  const minuteFloat = (minuteAngle / 6) % 60;
  const secondFloat = (secondAngle / 6) % 60;
  const minuteValue = (minuteFloat - secondFloat / 60 + 60) % 60;
  const expectedMinuteOffset = minuteValue * 0.5;
  const hourResidual = (angle: number) => {
    const nearestHour = Math.round((angle - expectedMinuteOffset) / 30) * 30 + expectedMinuteOffset;
    return angularDistance(angle, ((nearestHour % 360) + 360) % 360);
  };
  const hourCandidates = candidates
    .filter((ray) => ray !== seconds && ray !== minute && ray.reach > 0.2 && ray.continuity > 0.2)
    .sort((a, b) => hourResidual(a.angle) - hourResidual(b.angle) || b.score * b.continuity - a.score * a.continuity);
  const hour = hourCandidates[0];

  const usable = [hour, minute, seconds].filter((ray): ray is Ray => Boolean(ray));
  const averageContinuity = usable.length ? usable.reduce((sum, ray) => sum + ray.continuity, 0) / usable.length : 0;
  const confidence = Math.max(0.08, Math.min(0.78, usable.length * 0.15 + averageContinuity * 0.3 + (hour ? Math.max(0, 1 - hourResidual(hour.angle) / 15) * 0.05 : 0)));
  const hourAngle = hour?.angle ?? candidates[0].angle;
  const hourFloat = ((hourAngle / 30) % 12 + 12) % 12;
  const hourValue = (hourFloat - minuteValue / 60 + 12) % 12;
  let hourNumber = Math.floor(hourValue);
  if (minuteValue <= 3) hourNumber = Math.round(hourFloat) % 12;
  else if (minuteValue >= 57) hourNumber = (Math.round(hourFloat) + 11) % 12;
  return {
    hour: hourNumber || 12,
    minute: Math.round(minuteValue) % 60,
    second: Math.round(secondFloat) % 60,
    confidence,
    angles: { hour: hourAngle, minute: minuteAngle, second: secondAngle },
  };
}

const workerScope = self as unknown as DedicatedWorkerGlobalScope;
workerScope.onmessage = (event: MessageEvent<AnalyzeRequest>) => {
  try {
    const result = estimate(event.data);
    workerScope.postMessage({ id: event.data.id, result });
  } catch (error) {
    workerScope.postMessage({ id: event.data.id, error: error instanceof Error ? error.message : 'Nie udało się odczytać tarczy.' });
  }
};
