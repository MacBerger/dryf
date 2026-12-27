// Runs the dial reader on private photos from tests/fixtures (see truth.json there).
// Every photo is re-framed many times: shifted, scaled, rotated and darkened within what the camera guide allows.
//   npm run eval [-- <file filter>] [--dump <dir>]
import { existsSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import sharp from 'sharp';
import { readDial } from '../src/dial/read.ts';

interface Fixture { file: string; viewWidth: number; cx: number; cy: number; bezel: number; rotation: number; time: string }

const dir = join(import.meta.dirname, 'fixtures');
const WIDTH = 900;
const HEIGHT = 1125;
const args = process.argv.slice(2);
const dumpIndex = args.indexOf('--dump');
const dump = dumpIndex >= 0 ? args.splice(dumpIndex, 2)[1] : undefined;
const VARIANTS = 24;

if (!existsSync(join(dir, 'truth.json'))) {
  console.log('Brak tests/fixtures/truth.json — zdjęcia testowe są prywatne i nie ma ich w repozytorium.');
  process.exit(0);
}
const fixtures = (JSON.parse(readFileSync(join(dir, 'truth.json'), 'utf8')) as Fixture[]).filter((f) => !args[0] || f.file.includes(args[0]));

let seed = 1; // reset for every photo, so results do not depend on which photos are run
const random = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const spread = (range: number) => (random() * 2 - 1) * range;

const seconds = (time: string) => time.split(':').map(Number).reduce((sum, part) => sum * 60 + part, 0) % 43200;
const wrap = (value: number, span: number) => ((value + span / 2) % span + span) % span - span / 2;

function frame(photo: Buffer, width: number, height: number, fixture: Fixture, view: { radius: number; dx: number; dy: number; rotation: number; gain: number; noise: number }) {
  const unit = width / fixture.viewWidth;
  const scale = (fixture.bezel * unit) / view.radius;
  const angle = ((fixture.rotation + view.rotation) * Math.PI) / 180;
  const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  const sub = Math.max(1, Math.min(4, Math.ceil(scale)));
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      const sum = [0, 0, 0];
      for (let s = 0; s < sub * sub; s += 1) {
        const u = (x + ((s % sub) + 0.5) / sub - 0.5 - WIDTH / 2 - view.dx) * scale;
        const v = (y + (Math.floor(s / sub) + 0.5) / sub - 0.5 - HEIGHT / 2 - view.dy) * scale;
        const px = Math.max(0, Math.min(width - 1.001, fixture.cx * unit + u * Math.cos(angle) - v * Math.sin(angle)));
        const py = Math.max(0, Math.min(height - 1.001, fixture.cy * unit + u * Math.sin(angle) + v * Math.cos(angle)));
        const ix = Math.floor(px);
        const iy = Math.floor(py);
        const i = (iy * width + ix) * 3;
        const fx = px - ix;
        const fy = py - iy;
        for (let c = 0; c < 3; c += 1) {
          sum[c] += (photo[i + c] * (1 - fx) + photo[i + 3 + c] * fx) * (1 - fy)
            + (photo[i + width * 3 + c] * (1 - fx) + photo[i + width * 3 + 3 + c] * fx) * fy;
        }
      }
      const noise = spread(view.noise);
      for (let c = 0; c < 3; c += 1) pixels[(y * WIDTH + x) * 4 + c] = (sum[c] / (sub * sub)) * view.gain + noise;
      pixels[(y * WIDTH + x) * 4 + 3] = 255;
    }
  }
  return pixels;
}

interface Result { error: number; confidence: number }

async function evaluate(fixture: Fixture): Promise<{ text: string; results: Result[]; elapsed: number }> {
  seed = Number(process.env.SEED ?? 1);
  const { data, info } = await sharp(join(dir, fixture.file)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const rows: string[] = [];
  const results: Result[] = [];
  let elapsed = 0;
  const variants = fixture.file.startsWith('mix-') ? 6 : VARIANTS;
  for (let variant = 0; variant < variants; variant += 1) {
    // Variant 0 is framed perfectly; the rest wander like a hand-held phone.
    const k = variant === 0 ? 0 : 1;
    const view = {
      radius: 360 + k * spread(50), dx: k * spread(30), dy: k * spread(30), rotation: k * spread(8),
      gain: 1 - k * random() * 0.55, noise: k * random() * 8,
    };
    const pixels = frame(data, info.width, info.height, fixture, view);
    if (dump && variant < 4) {
      await sharp(pixels, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } }).png().toFile(join(dump, `${fixture.file}-${variant}.png`));
    }
    const started = performance.now();
    const read = readDial({ pixels, width: WIDTH, height: HEIGHT });
    elapsed += performance.now() - started;
    const error = wrap(read.hour * 3600 + read.minute * 60 + read.second - seconds(fixture.time), 43200);
    results.push({ error, confidence: read.confidence });
    if (args[0] || (Math.abs(error) > 2 && rows.length < 3)) {
      rows.push(`    #${variant} ${read.hour}:${read.minute}:${read.second} błąd ${error.toFixed(1)} s, pewność ${read.confidence.toFixed(2)}, kąty ${[read.angles.hour, read.angles.minute, read.angles.second].map((a) => a.toFixed(1)).join(' / ')}`);
    }
  }
  const good = results.filter((r) => Math.abs(r.error) <= 2).length;
  const trusted = results.filter((r) => r.confidence >= 0.65);
  const wrong = trusted.filter((r) => Math.abs(r.error) > 2).length;
  const summary = `${good === variants ? '✓' : '✗'} ${fixture.file.padEnd(20)} ${fixture.time}  dobrze ${good}/${variants}, pewne ${trusted.length}, w tym błędne ${wrong}`;
  return { text: [summary, ...rows].join('\n'), results, elapsed };
}

if (!isMainThread) {
  parentPort!.on('message', async (index: number) => parentPort!.postMessage(await evaluate(fixtures[index])));
} else {
  const all: Result[] = [];
  let elapsed = 0;
  let next = 0;
  const texts: string[] = [];
  const threads = Math.min(fixtures.length, Math.max(1, Math.floor(availableParallelism() * 0.75)));
  await Promise.all(Array.from({ length: threads }, () => new Promise<void>((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { argv: process.argv.slice(2), workerData });
    const give = () => {
      if (next >= fixtures.length) return void worker.terminate().then(() => resolve());
      const index = next;
      next += 1;
      worker.once('message', (done: Awaited<ReturnType<typeof evaluate>>) => {
        texts[index] = done.text;
        all.push(...done.results);
        elapsed += done.elapsed;
        give();
      });
      worker.postMessage(index);
    };
    worker.once('error', reject);
    give();
  })));
  console.log(texts.join('\n'));
  const absolute = all.map((r) => Math.abs(r.error)).sort((a, b) => a - b);
  const good = absolute.filter((e) => e <= 2).length;
  const trusted = all.filter((r) => r.confidence >= 0.65);
  const wrong = trusted.filter((r) => Math.abs(r.error) > 2).length;
  console.log(`\nRazem: ${good}/${all.length} odczytów z błędem ≤ 2 s (${((100 * good) / all.length).toFixed(0)} %), mediana |błędu| ${absolute[absolute.length >> 1].toFixed(1)} s,`
    + ` pewne ${trusted.length}, w tym błędne ${wrong}; ${(elapsed / all.length).toFixed(0)} ms/odczyt`);
}
