import type { DialEstimate } from '../types';

// Reads the time from a framed watch photo. Pure TypeScript: runs in a Web Worker and in Node (npm run eval).
//
// 1. Concentric circles (bezel, dial edge) give a rough centre.
// 2. The inner ends of the hour markers give the exact dial plane: centre, scale, rotation and tilt. Everything
//    after that is measured in dial units, so it does not matter whether the user framed the dial or the whole case.
// 3. Hands are searched inside the marker ring, where nothing else runs from the centre outwards.

export interface DialFrame {
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Maps dial coordinates (marker ring radius = 1, y towards 12) to image pixels. */
interface DialPlane {
  cx: number;
  cy: number;
  xx: number;
  xy: number;
  yx: number;
  yy: number;
  /** Hour markers that agree with this plane, 0–12. */
  markers: number;
  /** Typical brightness step between a marker and the dial. */
  contrast: number;
}

const RAD = Math.PI / 180;
const ANGLES = 720;
const RHO_START = 0.12;
const RHO_STEP = 0.01;
const RHO_COUNT = 126;

const wrapDegrees = (value: number) => ((value + 180) % 360 + 360) % 360 - 180;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

class Gray {
  readonly data: Float32Array;
  readonly width: number;
  readonly height: number;

  constructor(data: Float32Array, width: number, height: number) {
    this.data = data;
    this.width = width;
    this.height = height;
  }

  static from(frame: DialFrame): Gray {
    const data = new Float32Array(frame.width * frame.height);
    for (let i = 0, j = 0; i < data.length; i += 1, j += 4) {
      data[i] = frame.pixels[j] * 0.2126 + frame.pixels[j + 1] * 0.7152 + frame.pixels[j + 2] * 0.0722;
    }
    return new Gray(data, frame.width, frame.height);
  }

  at(x: number, y: number): number {
    const px = clamp(x, 0, this.width - 1.001);
    const py = clamp(y, 0, this.height - 1.001);
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    const i = iy * this.width + ix;
    const fx = px - ix;
    const fy = py - iy;
    return (this.data[i] * (1 - fx) + this.data[i + 1] * fx) * (1 - fy)
      + (this.data[i + this.width] * (1 - fx) + this.data[i + this.width + 1] * fx) * fy;
  }

  /** Averages factor × factor blocks. */
  shrink(factor: number): Gray {
    const width = Math.floor(this.width / factor);
    const height = Math.floor(this.height / factor);
    const data = new Float32Array(width * height);
    for (let y = 0; y < height * factor; y += 1) {
      for (let x = 0; x < width * factor; x += 1) {
        data[Math.floor(y / factor) * width + Math.floor(x / factor)] += this.data[y * this.width + x] / (factor * factor);
      }
    }
    return new Gray(data, width, height);
  }
}

/** Every edge of a circle points at its centre, so gradient lines of all the watch rings cross there. */
function findCentre(gray: Gray): { x: number; y: number } {
  const factor = 3;
  const small = gray.shrink(factor);
  const { width, height, data } = small;
  const reach = Math.round(width * 0.14);
  const size = reach * 2 + 1;
  const votes = new Float32Array(size * size);
  const midX = width / 2;
  const midY = height / 2;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const dx = x - midX;
      const dy = y - midY;
      const distance = Math.hypot(dx, dy);
      if (distance < width * 0.2 || distance > width * 0.55) continue;
      const i = y * width + x;
      const gx = data[i + 1] - data[i - 1] + (data[i + 1 - width] - data[i - 1 - width] + data[i + 1 + width] - data[i - 1 + width]) / 2;
      const gy = data[i + width] - data[i - width] + (data[i + width - 1] - data[i - width - 1] + data[i + width + 1] - data[i - width + 1]) / 2;
      const strength = Math.hypot(gx, gy);
      if (strength < 10) continue;
      const ux = gx / strength;
      const uy = gy / strength;
      const along = -(dx * ux + dy * uy);
      if (Math.abs(dx * uy - dy * ux) > reach) continue;
      const weight = Math.min(strength, 80) ** 0.5;
      for (let t = along - reach; t <= along + reach; t += 1) {
        const vx = Math.round(dx + ux * t) + reach;
        const vy = Math.round(dy + uy * t) + reach;
        if (vx >= 0 && vy >= 0 && vx < size && vy < size) votes[vy * size + vx] += weight;
      }
    }
  }
  let best = -1;
  let bestX = reach;
  let bestY = reach;
  const blur = 2;
  for (let y = blur; y < size - blur; y += 1) {
    for (let x = blur; x < size - blur; x += 1) {
      let sum = 0;
      for (let v = -blur; v <= blur; v += 1) for (let u = -blur; u <= blur; u += 1) sum += votes[(y + v) * size + x + u];
      if (sum > best) {
        best = sum;
        bestX = x;
        bestY = y;
      }
    }
  }
  return { x: (bestX - reach + midX + 0.5) * factor, y: (bestY - reach + midY + 0.5) * factor };
}

/** How much a spot looks like the inner end of an hour marker: brighter than the dial beside it and below it. */
function markerEnd(gray: Gray, x: number, y: number, angle: number, radius: number): number {
  const outX = Math.sin(angle);
  const outY = -Math.cos(angle);
  const box = (along: number, across: number) => {
    let sum = 0;
    for (const a of [-0.018, 0, 0.018]) {
      for (const b of [-0.025, 0, 0.025]) {
        const s = (along + a) * radius;
        const t = (across + b) * radius;
        sum += gray.at(x + outX * s - outY * t, y + outY * s + outX * t);
      }
    }
    return sum / 9;
  };
  return box(0.025, 0) - Math.max(box(0.02, -0.17), box(0.02, 0.17), box(-0.07, 0));
}

function solve3(m: number[][], v: number[]): number[] | undefined {
  const a = m.map((row, i) => [...row, v[i]]);
  for (let i = 0; i < 3; i += 1) {
    const pivot = [i, i + 1, i + 2].filter((r) => r < 3).reduce((p, r) => (Math.abs(a[r][i]) > Math.abs(a[p][i]) ? r : p), i);
    [a[i], a[pivot]] = [a[pivot], a[i]];
    if (Math.abs(a[i][i]) < 1e-9) return undefined;
    for (let r = 0; r < 3; r += 1) {
      if (r === i) continue;
      const f = a[r][i] / a[i][i];
      for (let c = i; c < 4; c += 1) a[r][c] -= f * a[i][c];
    }
  }
  return a.map((row, i) => row[3] / row[i]);
}

/** The rough centre can be several pixels off, which blurs the marker ring, so try its neighbours too. */
function findPlane(gray: Gray): DialPlane {
  const rough = findCentre(gray);
  const nudge = gray.width * 0.012;
  const rings: Ring[] = [];
  for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
    rings.push(findRing(gray, rough.x + dx * nudge, rough.y + dy * nudge));
  }
  const planes = rings.sort((a, b) => b.score - a.score).slice(0, 2).map((ring) => fitPlane(gray, ring));
  return planes[0].markers * planes[0].contrast >= planes[1].markers * planes[1].contrast ? planes[0] : planes[1];
}

interface Ring { x: number; y: number; radius: number; turn: number; score: number }

function findRing(gray: Gray, x: number, y: number): Ring {
  // Rough ring radius and rotation: the 12 marker ends light up together. The lower-middle scores of the 12 are
  // averaged, so hands, glare and the date window can hide a few without breaking it.
  const minRadius = gray.width * 0.12;
  const maxRadius = gray.width * 0.3;
  const rings: Ring[] = [];
  for (let radius = minRadius; radius <= maxRadius; radius += 2) {
    let best = { x, y, radius, turn: 0, score: 0 };
    for (let turn = -14; turn <= 14; turn += 1) {
      const scores: number[] = [];
      for (let k = 0; k < 12; k += 1) {
        const angle = (k * 30 + turn) * RAD;
        scores.push(markerEnd(gray, x + Math.sin(angle) * radius, y - Math.cos(angle) * radius, angle, radius));
      }
      scores.sort((a, b) => a - b);
      const score = (scores[3] + scores[4] + scores[5] + scores[6] + scores[7]) / 5;
      if (score > best.score) best = { x, y, radius, turn, score };
    }
    rings.push(best);
  }
  const top = Math.max(...rings.map((ring) => ring.score));
  // The bezel repeats the 12-fold pattern further out, so take the innermost clear ring.
  for (let i = 1; i < rings.length - 1; i += 1) {
    if (rings[i].score >= top * 0.6 && rings[i].score >= rings[i - 1].score && rings[i].score >= rings[i + 1].score) return rings[i];
  }
  return rings.reduce((a, b) => (b.score > a.score ? b : a));
}

function fitPlane(gray: Gray, ring: Ring): DialPlane {
  const c = Math.cos(ring.turn * RAD) * ring.radius;
  const s = Math.sin(ring.turn * RAD) * ring.radius;
  let plane: DialPlane = { cx: ring.x, cy: ring.y, xx: c, xy: s, yx: s, yy: -c, markers: 0, contrast: ring.score };
  // Snap each marker end to its best position and fit the plane through them; repeat with a tighter search.
  for (const reach of [0.11, 0.07, 0.045, 0.03]) {
    const points: Array<{ u: number; v: number; x: number; y: number; score: number; weight: number }> = [];
    for (let k = 0; k < 12; k += 1) {
      const u = Math.sin(k * 30 * RAD);
      const v = Math.cos(k * 30 * RAD);
      const px = plane.cx + plane.xx * u + plane.xy * v;
      const py = plane.cy + plane.yx * u + plane.yy * v;
      const angle = Math.atan2(px - plane.cx, plane.cy - py);
      const radius = ring.radius;
      let best = { x: px, y: py, score: 0 };
      const span = reach * radius;
      for (let a = -span; a <= span; a += 1) {
        for (let b = -span; b <= span; b += 1) {
          const score = markerEnd(gray, px + a, py + b, angle, radius) * (1 - 0.25 * Math.hypot(a, b) / span);
          if (score > best.score) best = { x: px + a, y: py + b, score };
        }
      }
      points.push({ u, v, x: best.x, y: best.y, score: best.score, weight: clamp(best.score / Math.max(4, ring.score), 0, 1) });
    }
    let fit = plane;
    let residuals: number[] = [];
    for (let pass = 0; pass < 8; pass += 1) {
      const weights = points.map((p, i) => (pass === 0 ? p.weight : p.weight / (1 + (residuals[i] / (0.015 * ring.radius)) ** 2)) + 1e-6);
      const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      const bx = [0, 0, 0];
      const by = [0, 0, 0];
      points.forEach((p, i) => {
        const row = [p.u, p.v, 1];
        for (let r = 0; r < 3; r += 1) {
          for (let q = 0; q < 3; q += 1) m[r][q] += weights[i] * row[r] * row[q];
          bx[r] += weights[i] * row[r] * p.x;
          by[r] += weights[i] * row[r] * p.y;
        }
      });
      const sx = solve3(m, bx);
      const sy = solve3(m, by);
      if (!sx || !sy) break;
      fit = { ...plane, xx: sx[0], xy: sx[1], cx: sx[2], yx: sy[0], yy: sy[1], cy: sy[2] };
      residuals = points.map((p) => Math.hypot(fit.cx + fit.xx * p.u + fit.xy * p.v - p.x, fit.cy + fit.yx * p.u + fit.yy * p.v - p.y));
    }
    const ends = points.map((p) => p.score).sort((a, b) => a - b);
    plane = { ...fit, contrast: ends[6], markers: points.filter((p, i) => p.weight > 0.25 && residuals[i] < 0.035 * ring.radius).length };
  }
  return plane;
}

/** The dial unrolled: brightness by distance from the centre (rho) and clock angle. */
class Unrolled {
  private readonly rows: Float32Array[] = [];

  constructor(gray: Gray, plane: DialPlane) {
    for (let i = 0; i < RHO_COUNT; i += 1) {
      const rho = RHO_START + i * RHO_STEP;
      const row = new Float32Array(ANGLES);
      for (let j = 0; j < ANGLES; j += 1) {
        const angle = (j * 360 / ANGLES) * RAD;
        const u = Math.sin(angle) * rho;
        const v = Math.cos(angle) * rho;
        row[j] = gray.at(plane.cx + plane.xx * u + plane.xy * v, plane.cy + plane.yx * u + plane.yy * v);
      }
      this.rows.push(row);
    }
  }

  at(row: number, degrees: number): number {
    const position = ((degrees % 360) + 360) % 360 * ANGLES / 360;
    const j = Math.floor(position);
    const f = position - j;
    const data = this.rows[row];
    return data[j % ANGLES] * (1 - f) + data[(j + 1) % ANGLES] * f;
  }

  /** Mean brightness over [from, to] measured sideways from the ray, in dial units. */
  across(row: number, degrees: number, from: number, to: number): number {
    const perUnit = 1 / ((RHO_START + row * RHO_STEP) * RAD);
    let sum = 0;
    const steps = 4;
    for (let i = 0; i <= steps; i += 1) sum += this.at(row, degrees + (from + (to - from) * i / steps) * perUnit);
    return sum / (steps + 1);
  }
}

const rowOf = (rho: number) => clamp(Math.round((rho - RHO_START) / RHO_STEP), 0, RHO_COUNT - 1);

interface Profile { angle: number; score: number }

/** Local maxima of a profile over all angles, best first, at least `gap` degrees apart. */
function peaks(profile: Float32Array, gap: number, limit: number): Profile[] {
  const order = Array.from(profile, (score, i) => ({ angle: i * 360 / profile.length, score })).sort((a, b) => b.score - a.score);
  const picked: Profile[] = [];
  for (const item of order) {
    if (picked.length >= limit) break;
    if (picked.every((p) => Math.abs(wrapDegrees(p.angle - item.angle)) >= gap)) picked.push(item);
  }
  return picked;
}

export interface ReadTrace { plane: DialPlane; broad: Profile[]; thin: Profile[] }

export function readDial(frame: DialFrame, trace?: (data: ReadTrace) => void): DialEstimate {
  const gray = Gray.from(frame);
  const plane = findPlane(gray);
  const dial = new Unrolled(gray, plane);
  const level = Math.max(6, plane.contrast);

  const mean = (from: number, to: number, value: (row: number) => number) => {
    let sum = 0;
    let count = 0;
    for (let row = rowOf(from); row <= rowOf(to); row += 2) {
      sum += value(row);
      count += 1;
    }
    return sum / count;
  };
  /** Brightness at a sideways distance from a ray, in dial units. */
  const beside = (row: number, angle: number, side: number) => dial.at(row, angle + side / ((RHO_START + row * RHO_STEP) * RAD));

  // Hour and minute hands: a solid bright body, wider than the second hand, with something darker (dial or the hand's
  // steel frame) on both sides. The very middle is skipped, because the second hand may lie on top.
  const bodyAt = (row: number, angle: number) => {
    let body = Infinity;
    for (const side of [0.018, 0.027, 0.036]) body = Math.min(body, beside(row, angle, -side), beside(row, angle, side));
    return body;
  };
  const edgeAt = (row: number, angle: number) => {
    let left = Infinity;
    let right = Infinity;
    for (let side = 0.06; side < 0.155; side += 0.015) {
      left = Math.min(left, beside(row, angle, -side));
      right = Math.min(right, beside(row, angle, side));
    }
    return Math.max(left, right);
  };
  const broadAt = (row: number, angle: number) => clamp((bodyAt(row, angle) - edgeAt(row, angle)) / (level * 0.4), 0, 1);
  /** Direction of a hand body. The camera sees the hands slightly off the dial's centre, so the fitted line need not cross it. */
  const direction = (angle: number, from: number, to: number) => {
    let n = 0;
    let sr = 0;
    let sx = 0;
    let srr = 0;
    let srx = 0;
    for (let row = rowOf(from); row <= rowOf(to); row += 1) {
      const rho = RHO_START + row * RHO_STEP;
      const body = bodyAt(row, angle);
      const edge = edgeAt(row, angle);
      if (body - edge < level * 0.2) continue;
      const limit = (body + edge) / 2;
      let left = 0.03;
      let right = 0.03;
      while (left < 0.15 && beside(row, angle, -left) > limit) left += 0.004;
      while (right < 0.15 && beside(row, angle, right) > limit) right += 0.004;
      const x = (right - left) / 2;
      n += 1;
      sr += rho;
      sx += x;
      srr += rho * rho;
      srx += rho * x;
    }
    if (n < 10) return angle;
    // The offset from the centre is known to be small, hence the extra term that holds the line near it.
    const hold = n * 0.05;
    const slope = ((n + hold) * srx - sr * sx) / ((n + hold) * srr - sr * sr);
    return angle + Math.atan(slope) / RAD;
  };

  /** Share of a hand-shaped area that is evenly bright: lume is, digits in the date window and logos are not. */
  const solidity = (angle: number) => {
    const values: number[] = [];
    let edge = 0;
    let rows = 0;
    for (let row = rowOf(0.52); row <= rowOf(0.9); row += 1) {
      for (let side = -0.045; side <= 0.046; side += 0.009) if (Math.abs(side) > 0.012) values.push(beside(row, angle, side));
      edge += edgeAt(row, angle);
      rows += 1;
    }
    values.sort((x, y) => x - y);
    const bright = values[Math.floor(values.length * 0.8)];
    const limit = edge / rows + (bright - edge / rows) * 0.6;
    return values.filter((value) => value > limit).length / values.length;
  };

  // The second hand's counterweight ends at about 0.5, so start beyond it.
  const inner = new Float32Array(ANGLES);
  for (let j = 0; j < ANGLES; j += 1) {
    const angle = j * 360 / ANGLES;
    inner[j] = mean(0.5, 0.9, (row) => broadAt(row, angle));
  }
  const broad = peaks(inner, 9, 8).map((peak) => {
    // A wide hand gives a flat top: start from its middle.
    let left = 0;
    let right = 0;
    const same = (offset: number) => inner[(Math.round(peak.angle * ANGLES / 360) + offset + ANGLES) % ANGLES] >= peak.score * 0.95;
    while (left > -20 && same(left - 1)) left -= 1;
    while (right < 20 && same(right + 1)) right += 1;
    const angle = direction(peak.angle + (left + right) / 2 * 360 / ANGLES, 0.45, 0.92);
    return { angle, score: peak.score * clamp((solidity(angle) - 0.55) / 0.25, 0, 1) };
  });

  // Hour and minute hands must agree with each other: the hour hand moves 1/12 of the minute hand's angle. When one
  // covers the other, only the common direction is known, so the agreement can be looser.
  const hands = broad.filter((peak, i) => i === 0 || peak.score > 0.1);
  let best = { hour: hands[0], minute: hands[0], total: -Infinity, mismatch: 15 };
  for (const minute of hands) {
    const outside = mean(1.04, 1.24, (row) => broadAt(row, minute.angle));
    for (const hour of hands) {
      const mismatch = Math.abs(wrapDegrees((hour.angle - minute.angle / 12) * 12) / 12);
      const total = minute.score + outside + (hour === minute ? 0.15 : hour.score) - (Math.max(0, mismatch - (hour === minute ? 8 : 3)) / 5) ** 2;
      if (total > best.total) best = { hour, minute, total, mismatch };
    }
  }
  const minuteAngle = direction(best.minute.angle, 0.45, 1.25);

  // Second hand: a thin line that runs from the centre past the marker ring. Rows where it would lie on another
  // hand or on an hour marker say little, because their own steel edges look just like it.
  const hidden = (row: number, angle: number) => {
    const rho = RHO_START + row * RHO_STEP;
    if (rho > 0.98 && Math.abs(angle - Math.round(angle / 30) * 30) * RAD * rho < 0.09) return true;
    const under = (hand: number, length: number) => {
      const away = wrapDegrees(angle - hand);
      return rho < length && Math.abs(away) < 90 && Math.abs(Math.sin(away * RAD)) * rho < 0.06 + 0.1 * Math.min(rho, 0.8);
    };
    return under(best.hour.angle, 1.02) || under(minuteAngle, 1.44);
  };
  const thinLimit = level * 0.13;
  const thinAt = (row: number, angle: number) => {
    const body = dial.across(row, angle, -0.007, 0.007);
    return clamp(body - Math.max(dial.across(row, angle, -0.055, -0.035), dial.across(row, angle, 0.035, 0.055)), -thinLimit * 0.4, thinLimit) / thinLimit;
  };
  // Its wide counterweight on the other side shows even when the needle hides over another hand.
  const tailAt = (row: number, angle: number) => {
    const left = dial.across(row, angle, -0.13, -0.1);
    const right = dial.across(row, angle, 0.1, 0.13);
    let brighter = Infinity;
    let darker = Infinity;
    for (const side of [-0.04, -0.02, 0, 0.02, 0.04]) {
      const value = beside(row, angle, side);
      brighter = Math.min(brighter, value - Math.max(left, right));
      darker = Math.min(darker, Math.min(left, right) - value);
    }
    return clamp(Math.max(brighter, darker) / thinLimit, 0, 1);
  };
  const thin = new Float32Array(ANGLES);
  for (let j = 0; j < ANGLES; j += 1) {
    const angle = j * 360 / ANGLES;
    const needle = (row: number) => (hidden(row, angle) ? 0.4 : thinAt(row, angle));
    thin[j] = 0.5 * mean(0.2, 0.9, needle) + 0.5 * mean(0.9, 1.3, needle)
      + 0.4 * mean(0.2, 0.46, (row) => (hidden(row, angle + 180) ? 0.3 : tailAt(row, angle + 180)));
  }
  const thinPeaks = peaks(thin, 4, 8);
  trace?.({ plane, broad, thin: thinPeaks });
  const second = thinPeaks[0];

  // Refine the second hand: fit a line through its sharpest points; far points weigh most.
  let sumW = 0;
  let sumShift = 0;
  for (let row = rowOf(0.3); row <= rowOf(1.3); row += 1) {
    if (hidden(row, second.angle)) continue;
    let peak = { shift: 0, value: 0 };
    for (let shift = -2; shift <= 2; shift += 0.1) {
      const value = thinAt(row, second.angle + shift);
      if (value > peak.value) peak = { shift, value };
    }
    const weight = peak.value * (RHO_START + row * RHO_STEP) ** 2;
    sumW += weight;
    sumShift += weight * peak.shift;
  }
  const secondAngle = second.angle + (sumW > 0 ? sumShift / sumW : 0);

  const secondValue = ((secondAngle / 6) % 60 + 60) % 60;
  const minuteValue = minuteAngle / 6;
  const minuteNumber = Math.round(minuteValue - secondValue / 60);
  const hourNumber = Math.round((best.hour.angle - minuteAngle / 12) / 30);
  const total = ((Math.round(hourNumber * 3600 + minuteNumber * 60 + secondValue)) % 43200 + 43200) % 43200;

  const separation = clamp((second.score - (thinPeaks[1]?.score ?? 0)) / Math.max(0.05, second.score), 0, 1);
  // Half a minute between the hands means either minute could be right (no hacking: they are never set exactly).
  const phase = Math.abs(minuteValue - secondValue / 60 - minuteNumber);
  const confidence = Math.min(1, plane.markers / 8)
    * clamp(Math.min(best.hour.score, best.minute.score) / 0.4, 0, 1)
    * clamp(1.5 - best.mismatch / 8, 0, 1)
    * clamp(0.4 + separation * 1.5, 0, 1)
    * clamp(1 - (phase - 0.38) * 4, 0.6, 1);
  const inImage = (angle: number) => {
    const u = Math.sin(angle * RAD);
    const v = Math.cos(angle * RAD);
    const degrees = Math.atan2(plane.xx * u + plane.xy * v, -(plane.yx * u + plane.yy * v)) / RAD;
    return (degrees + 360) % 360;
  };
  return {
    hour: Math.floor(total / 3600) || 12,
    minute: Math.floor(total / 60) % 60,
    second: total % 60,
    confidence,
    angles: { hour: inImage(best.hour.angle), minute: inImage(minuteAngle), second: inImage(secondAngle) },
    centre: { x: plane.cx / frame.width, y: plane.cy / frame.height },
    ring: Math.hypot(plane.xy, plane.yy) / frame.width,
  };
}
