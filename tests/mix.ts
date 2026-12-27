// Builds dials showing any time from two private photos: an empty dial plus the real hands cut out and turned.
// Writes tests/fixtures/mix-*.png and adds them to truth.json, where npm run eval picks them up.
//   node tests/mix.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { readDial, type ReadTrace } from '../src/dial/read.ts';

const dir = join(import.meta.dirname, 'fixtures');
const SIZE = 1500;
const UNIT = SIZE / 5; // marker ring radius in pixels
const RAD = Math.PI / 180;

type Pixels = Float32Array;
interface Hands { hour: number; minute: number; second: number }

/** The dial straightened with the plane found by the reader. */
async function straighten(file: string, crop: { cx: number; cy: number; bezel: number }): Promise<Pixels> {
  const photo = sharp(join(dir, file));
  const meta = await photo.metadata();
  const unit = meta.width / 2000;
  const half = crop.bezel * 1.12 * unit;
  const box = {
    left: Math.max(0, Math.round(crop.cx * unit - half)), top: Math.max(0, Math.round(crop.cy * unit - half * 1.25)),
    width: 0, height: 0,
  };
  box.width = Math.min(meta.width - box.left, Math.round(half * 2));
  box.height = Math.min(meta.height - box.top, Math.round((crop.cy * unit - box.top) * 2));
  const { data, info } = await photo.extract(box).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const small = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).resize(900).raw().toBuffer({ resolveWithObject: true });
  let trace: ReadTrace | undefined;
  readDial({ pixels: new Uint8ClampedArray(small.data), width: small.info.width, height: small.info.height }, (t) => { trace = t; });
  const p = trace!.plane;
  const k = info.width / 900;
  const out = new Float32Array(SIZE * SIZE * 3);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const u = (x - SIZE / 2) / UNIT;
      const v = (SIZE / 2 - y) / UNIT;
      const px = Math.max(0, Math.min(info.width - 1, Math.round((p.cx + p.xx * u + p.xy * v) * k)));
      const py = Math.max(0, Math.min(info.height - 1, Math.round((p.cy + p.yx * u + p.yy * v) * k)));
      for (let c = 0; c < 3; c += 1) out[(y * SIZE + x) * 3 + c] = data[(py * info.width + px) * 4 + c];
    }
  }
  return out;
}

/** Half-widths of the hands (steel frame included) against distance from the hub, for the Seiko SNZH53. */
const shape = {
  hour: (r: number) => (r < 0.05 || r > 1 ? -1 : r < 0.72 ? 0.05 + (r / 0.72) * 0.085 : 0.135 * (1 - r) / 0.28 + 0.01),
  minute: (r: number) => (r < 0.05 || r > 1.43 ? -1 : r < 1.12 ? 0.045 + (r / 1.12) * 0.07 : 0.115 * (1.43 - r) / 0.31 + 0.01),
  second: (r: number) => (r > 1.45 ? -1 : r < 0.11 ? 0.11 : r > 0.68 && r < 0.9 ? 0.055 : 0.016),
  tail: (r: number) => (r > 0.55 ? -1 : r < 0.11 ? 0.11 : 0.065),
};
const inside = (part: keyof typeof shape, u: number, v: number, angle: number, margin = 0) => {
  const along = u * Math.sin(angle * RAD) + v * Math.cos(angle * RAD);
  const across = Math.abs(u * Math.cos(angle * RAD) - v * Math.sin(angle * RAD));
  if (along < 0) return false;
  const half = Math.max(shape[part](along), margin ? shape[part](Math.max(0, along - 0.05)) : -1);
  return half > 0 && across <= half + margin;
};
const covered = (hands: Hands, u: number, v: number) => inside('hour', u, v, hands.hour, 0.03) || inside('minute', u, v, hands.minute, 0.03)
  || inside('second', u, v, hands.second, 0.02) || inside('tail', u, v, hands.second + 180, 0.03);

const main = await straighten('user-1037.jpg', { cx: 962, cy: 715, bezel: 500 });
const other = await straighten('user-1229.jpg', { cx: 1063, cy: 788, bezel: 690 });
const third = await straighten('user-1229-glare.jpg', { cx: 982, cy: 612, bezel: 605 });
const mainHands = { hour: 321.5, minute: 228.4, second: 138.3 };
const otherHands = { hour: 19, minute: 178.8, second: 310.2 };
const thirdHands = { second: 225 };

// Empty dial: fill what the hands hide from the other photo, or along the arc where both are hidden.
const empty = main.slice();
const at = (image: Pixels, u: number, v: number, c: number) => image[(Math.round(SIZE / 2 - v * UNIT) * SIZE + Math.round(SIZE / 2 + u * UNIT)) * 3 + c];
for (let y = 0; y < SIZE; y += 1) {
  for (let x = 0; x < SIZE; x += 1) {
    const u = (x - SIZE / 2) / UNIT;
    const v = (SIZE / 2 - y) / UNIT;
    const r = Math.hypot(u, v);
    if (r > 1.6 || !covered(mainHands, u, v)) continue;
    const angle = Math.atan2(u, v) / RAD;
    const free = !covered(otherHands, u, v);
    let left = 0;
    let right = 0;
    const blocked = (a: number) => covered(mainHands, r * Math.sin(a * RAD), r * Math.cos(a * RAD)) || covered(otherHands, r * Math.sin(a * RAD), r * Math.cos(a * RAD));
    while (left < 180 && blocked(angle - left)) left += 1;
    while (right < 180 && blocked(angle + right)) right += 1;
    for (let c = 0; c < 3; c += 1) {
      const sample = (image: Pixels, a: number) => at(image, r * Math.sin(a * RAD), r * Math.cos(a * RAD), c);
      const mix = (image: Pixels) => (sample(image, angle - left) * right + sample(image, angle + right) * left) / Math.max(1, left + right);
      empty[(y * SIZE + x) * 3 + c] = free ? Math.max(0, other[(y * SIZE + x) * 3 + c] + (mix(main) - mix(other)) * 0.7) : mix(main);
    }
  }
}

function paint(hands: Hands): Buffer {
  const out = Buffer.alloc(SIZE * SIZE * 3);
  const layers = [
    { part: 'hour', to: hands.hour, from: mainHands.hour, image: main },
    { part: 'minute', to: hands.minute, from: mainHands.minute, image: main },
    { part: 'tail', to: hands.second + 180, from: thirdHands.second + 180, image: third },
    { part: 'second', to: hands.second, from: thirdHands.second, image: third },
  ] as const;
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const u = (x - SIZE / 2) / UNIT;
      const v = (SIZE / 2 - y) / UNIT;
      const i = (y * SIZE + x) * 3;
      let image = empty;
      let from = i;
      if (Math.hypot(u, v) < 1.5) {
        for (const layer of layers) {
          if (!inside(layer.part, u, v, layer.to)) continue;
          const turn = (layer.from - layer.to) * RAD;
          const su = u * Math.cos(turn) + v * Math.sin(turn);
          const sv = v * Math.cos(turn) - u * Math.sin(turn);
          image = layer.image;
          from = (Math.round(SIZE / 2 - sv * UNIT) * SIZE + Math.round(SIZE / 2 + su * UNIT)) * 3;
        }
      }
      for (let c = 0; c < 3; c += 1) out[i + c] = Math.max(0, Math.min(255, image[from + c]));
    }
  }
  return out;
}

// Every hour and a spread of minutes and seconds, plus the awkward overlaps.
const times: number[][] = [];
for (let i = 0; i < 36; i += 1) times.push([i % 12, (i * 23 + 4) % 60, (i * 37 + 11) % 60]);
times.push([12, 0, 30], [6, 0, 0], [3, 15, 45], [1, 5, 40], [4, 21, 21], [9, 45, 15], [2, 14, 5], [8, 16, 45], [7, 36, 5], [11, 55, 25], [5, 40, 40], [10, 10, 52]);
const truthPath = join(dir, 'truth.json');
const truth = (JSON.parse(readFileSync(truthPath, 'utf8')) as Array<Record<string, unknown>>).filter((f) => !String(f.file).startsWith('mix-'));
await Promise.all(times.map(async ([h, m, s], i) => {
  const phase = ((i * 7) % 11 - 5) / 20; // the minute hand is never set exactly to the second hand
  const minute = (m + s / 60 + phase) * 6;
  const hands = { hour: h * 30 + minute / 12 + ((i * 5) % 7 - 1), minute, second: s * 6 };
  const time = [h || 12, m, s].map((n) => String(n).padStart(2, '0')).join(':');
  const file = `mix-${time.replaceAll(':', '')}.png`;
  await sharp(paint(hands), { raw: { width: SIZE, height: SIZE, channels: 3 } }).png().toFile(join(dir, file));
  truth.push({ file, viewWidth: SIZE, cx: SIZE / 2, cy: SIZE / 2, bezel: 2.26 * UNIT, rotation: 0, time });
}));
writeFileSync(truthPath, `[\n${truth.map((f) => `  ${JSON.stringify(f)}`).join(',\n')}\n]\n`);
console.log(`Gotowe: ${times.length} tarcz mix-*.png`);
