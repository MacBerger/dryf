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
  const step = Math.max(2, radius * 0.024);
  const radii: number[] = [];
  for (let r = radius * 0.16; r <= radius * 0.72; r += step) radii.push(r);
  const radialStrength = Array.from({ length: 360 }, () => [] as number[]);
  const scores = new Array<number>(360).fill(0);

  for (let degree = 0; degree < 360; degree += 1) {
    const angle = (degree * Math.PI) / 180;
    for (const r of radii) {
      const x = centerX + Math.sin(angle) * r;
      const y = centerY - Math.cos(angle) * r;
      const center = luminance(pixels, width, x, y);
      const before = luminance(pixels, width, centerX + Math.sin(angle - 0.07) * r, centerY - Math.cos(angle - 0.07) * r);
      const after = luminance(pixels, width, centerX + Math.sin(angle + 0.07) * r, centerY - Math.cos(angle + 0.07) * r);
      const background = (before + after) / 2;
      const contrast = Math.max(0, center - background - 8);
      radialStrength[degree].push(contrast);
      scores[degree] += contrast * (0.7 + r / radius);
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
    if (activeIndexes.length < 5) continue;
    const reach = radii[activeIndexes[activeIndexes.length - 1]] / radius;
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
    rays.push({ angle: degree, score: scores[degree], reach, width: widthDegrees, radialStrength: strengths });
  }

  rays.sort((a, b) => b.score - a.score);
  const candidates: Ray[] = [];
  for (const ray of rays) {
    if (candidates.every((candidate) => angularDistance(candidate.angle, ray.angle) > 5)) candidates.push(ray);
    if (candidates.length >= 12) break;
  }
  if (candidates.length < 2) return { hour: 12, minute: 0, second: 0, confidence: 0.12, angles: { hour: 0, minute: 0, second: 0 } };

  const seconds = candidates
    .filter((ray) => ray.reach > 0.52 && ray.width <= 5)
    .sort((a, b) => b.reach / Math.max(1, b.width) - a.reach / Math.max(1, a.width))[0];
  const minute = candidates
    .filter((ray) => ray !== seconds && ray.reach > 0.54)
    .sort((a, b) => b.reach * b.width - a.reach * a.width)[0];
  const hour = candidates
    .filter((ray) => ray !== seconds && ray !== minute && ray.reach > 0.26)
    .sort((a, b) => a.reach - b.reach)[0];

  const usable = [hour, minute, seconds].filter((ray): ray is Ray => Boolean(ray));
  const strengthRatio = usable.length ? Math.min(...usable.map((ray) => ray.score)) / Math.max(1, scores.reduce((sum, value) => sum + value, 0) / scores.length) : 1;
  const confidence = Math.max(0.08, Math.min(0.58, usable.length * 0.12 + Math.min(0.1, strengthRatio / 12)));
  const hourAngle = hour?.angle ?? candidates[0].angle;
  const minuteAngle = minute?.angle ?? candidates[1].angle;
  const secondAngle = seconds?.angle ?? candidates[2]?.angle ?? candidates[1].angle;
  const minuteFloat = (minuteAngle / 6) % 60;
  const secondFloat = (secondAngle / 6) % 60;
  const hourFloat = ((hourAngle / 30) % 12 + 12) % 12;
  const minuteValue = (minuteFloat - secondFloat / 60 + 60) % 60;
  const hourValue = (hourFloat - minuteValue / 60 + 12) % 12;
  return {
    hour: Math.floor(hourValue) || 12,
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
