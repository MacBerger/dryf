import './styles.css';
import { deleteMeasurement, ensureInitialWatch, listMeasurements, listWatches, putMeasurement, putWatch, saveBackup } from './db';
import { calculateRate } from './rate';
import type { BackupFile, DialEstimate, Measurement, Watch, WatchKind } from './types';

const screen = document.querySelector<HTMLElement>('#screen')!;
const videoWorker = new Worker(new URL('./dial.worker.ts', import.meta.url), { type: 'module' });
const photoPicker = document.querySelector<HTMLInputElement>('#photo-picker')!;
const toast = document.querySelector<HTMLElement>('#toast')!;
const activeWatchLabel = document.querySelector<HTMLElement>('#active-watch-name')!;

let watches: Watch[] = [];
let measurements: Measurement[] = [];
let activeWatchId = localStorage.getItem('dryf-active-watch') ?? '';
let activeTab: 'pomiar' | 'wykres' | 'zegarki' = 'pomiar';
/** Earlier series opened from the history; undefined shows the current one. */
let openedSeriesId: string | undefined;
let cameraStream: MediaStream | undefined;
let pendingCapture: { capturedAt: number; thumbnail: string; estimate: DialEstimate; source: 'camera' | 'gallery' } | undefined;
let workerRequestId = 0;
let toastTimer: number | undefined;

const cameraBaseWidth = 900;
const cameraBaseHeight = 1125;

function makeId(): string {
  return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

function currentWatch(): Watch | undefined {
  return watches.find((watch) => watch.id === activeWatchId) ?? watches[0];
}

/** Finished series of the watch, newest first. */
function earlierSeries(watch: Watch): Array<{ id: string; items: Measurement[] }> {
  const series = new Map<string, Measurement[]>();
  for (const item of measurements) {
    if (item.watchId !== watch.id || item.seriesId === watch.activeSeriesId) continue;
    series.set(item.seriesId, [...(series.get(item.seriesId) ?? []), item]);
  }
  return [...series].map(([id, items]) => ({ id, items })).reverse();
}

function showToast(message: string): void {
  toast.textContent = message;
  toast.classList.add('visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('visible'), 2800);
}

function formatOffset(value: number, precision = 1): string {
  const sign = value < 0 ? '−' : '+';
  return `${sign}${Math.abs(value).toFixed(precision).replace('.', ',')} s`;
}

function formatRate(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(1).replace('.', ',')} s/d`;
}

function formatDate(timestamp: number, withTime = true): string {
  return new Intl.DateTimeFormat('pl-PL', withTime
    ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
    : { day: 'numeric', month: 'long', year: 'numeric' }).format(timestamp);
}

function formatDateRange(items: Measurement[]): string {
  return new Intl.DateTimeFormat('pl-PL', { day: 'numeric', month: 'short', year: 'numeric' })
    .formatRange(items[0].capturedAt, items[items.length - 1].capturedAt);
}

function cameraTemplate(): string {
  const watch = currentWatch();
  const latest = watch
    ? measurements.filter((item) => item.watchId === watch.id).sort((a, b) => b.capturedAt - a.capturedAt)[0]
    : undefined;
  return `
    <section class="screen camera-screen">
      <div class="screen-heading">
        <p class="eyebrow"><span class="live-dot"></span> POMIAR SEIKO</p>
        <h1>Jak chodzi<br><em>Twój zegarek?</em></h1>
        <p class="lede">Zrób zdjęcie tarczy. Resztę policzymy za Ciebie.</p>
      </div>
      <div class="camera-card" id="camera-card">
        <video id="camera-video" autoplay muted playsinline aria-label="Podgląd z aparatu"></video>
        <div class="camera-placeholder" id="camera-placeholder">
          <div class="placeholder-dial" aria-hidden="true"><i class="hand hour"></i><i class="hand minute"></i><i class="hand second"></i><b></b></div>
          <p>Ustaw tarczę w okręgu</p>
          <small>Trzymaj telefon prosto nad zegarkiem</small>
        </div>
        <div class="camera-guide" aria-hidden="true">
          <span class="twelve-guide">12</span>
          <span class="guide-circle"></span>
          <span class="guide-center"></span>
        </div>
        <div class="camera-caption"><span id="camera-status">Uruchamiamy aparat…</span><span class="camera-lock">● LOKALNIE</span></div>
      </div>
      <div class="camera-actions">
        <button class="shutter-button" id="capture-button" type="button" disabled aria-label="Zrób zdjęcie"><span></span></button>
        <button class="text-action" id="start-camera-button" type="button">Włącz aparat</button>
        <button class="gallery-button" id="gallery-button" type="button" aria-label="Wybierz zdjęcie z biblioteki">
          <span class="gallery-icon">▧</span><span>Biblioteka</span>
        </button>
      </div>
      <div class="camera-footer">
        <span>${watch ? escapeHtml(watch.name) : 'Dodaj zegarek Seiko'}</span>
        ${latest ? `<span>ostatni pomiar <b>${formatOffset(latest.offsetSeconds)}</b></span>` : '<span>Twoje dane zostają na telefonie</span>'}
      </div>
    </section>`;
}

function resultTemplate(): string {
  const capture = pendingCapture;
  if (!capture) return cameraTemplate();
  const { estimate } = capture;
  const trusted = estimate.confidence >= 0.65;
  // A doubtful reading is still shown with its hands drawn: checking it is quicker than typing the time.
  const readable = estimate.confidence >= 0.3;
  const time = readable ? `${String(estimate.hour).padStart(2, '0')}:${String(estimate.minute).padStart(2, '0')}:${String(estimate.second).padStart(2, '0')}` : '';
  const offset = time ? offsetForTime(time, capture.capturedAt) : null;
  const certainty = trusted ? 'Sprawdź odczyt' : 'Odczyt niepewny';
  const hubX = estimate.centre.x * 100;
  const hubY = estimate.centre.y * 125;
  const handLines = readable ? [
    ['hour', estimate.angles.hour, 0.95], ['minute', estimate.angles.minute, 1.4], ['second', estimate.angles.second, 1.45],
  ].map(([name, angle, reach]) => {
    const radians = (Number(angle) * Math.PI) / 180;
    const x = hubX + Math.sin(radians) * Number(reach) * estimate.ring * 100;
    const y = hubY - Math.cos(radians) * Number(reach) * estimate.ring * 100;
    return `<line class="overlay-${name}" x1="${hubX.toFixed(2)}" y1="${hubY.toFixed(2)}" x2="${x.toFixed(2)}" y2="${y.toFixed(2)}" />`;
  }).join('') : '';
  return `
    <section class="screen result-screen">
      <button class="back-link" id="back-to-camera" type="button">← Aparat</button>
      <div class="result-topline"><span class="eyebrow">ODCZYT TARCZY</span><span class="confidence-pill"><i></i>${certainty}</span></div>
      <div class="result-photo">
        <img src="${capture.thumbnail}" alt="Zdjęcie tarczy zegarka" />
        <svg viewBox="0 0 100 125" aria-hidden="true">${handLines}</svg>
      </div>
      <p class="result-caption">${capture.source === 'camera' ? 'Zdjęcie z aparatu' : 'Zdjęcie z biblioteki · czas odniesienia to chwila wyboru'}</p>
      <div class="result-value">
        <span class="eyebrow">ODCHYŁKA</span>
        <strong class="${offset === null ? 'is-pending' : offset < 0 ? 'is-negative' : ''}">${offset === null ? '—' : formatOffset(offset)}</strong>
        <small>${offset === null ? 'wpisz czas wskazywany przez zegarek' : comparedTimes(time, capture.capturedAt)}</small>
        <p id="offset-warning" class="offset-warning" hidden></p>
      </div>
      <div class="manual-card">
        <div class="manual-label"><span>Odczytany czas</span><span class="experimental-label">eksperymentalny</span></div>
        <div class="time-edit-row">
          <button class="stepper" data-step="-60" type="button" aria-label="Cofnij minutę">−</button>
          <input id="watch-time" type="time" step="1" value="${time}" aria-label="Czas wskazywany przez zegarek" />
          <button class="stepper" data-step="60" type="button" aria-label="Dodaj minutę">+</button>
        </div>
        <div class="manual-nudges"><button data-step="-1" type="button">−1 s</button><button data-step="1" type="button">+1 s</button></div>
        <p class="manual-hint">${trusted ? 'Rozpoznawanie tarczy jest wstępne. Popraw czas, jeśli wskazówki nie są dobrze odczytane.' : readable ? 'Odczyt jest niepewny — porównaj narysowane linie ze wskazówkami i popraw czas, jeśli się nie zgadzają.' : 'Nie potrafię pewnie rozpoznać wskazówek na tym zdjęciu. Wpisz czas ręcznie, aby obliczyć odchyłkę.'}</p>
      </div>
      <button class="primary-button full-button" id="save-measurement" type="button" ${offset === null ? 'disabled' : ''}>Zapisz pomiar <span>→</span></button>
      <button class="secondary-button full-button" id="discard-capture" type="button">Usuń zdjęcie</button>
    </section>`;
}

function chartSvg(stats: ReturnType<typeof calculateRate>): string {
  if (stats.points.length < 1) return '';
  const width = 640;
  const height = 220;
  const padX = 28;
  const padY = 22;
  const xs = stats.points.map((point) => point.x);
  const ys = stats.points.map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys, 0) - 1;
  const maxY = Math.max(...ys, 0) + 1;
  const x = (value: number) => padX + ((value - minX) / (maxX - minX || 1)) * (width - padX * 2);
  const y = (value: number) => height - padY - ((value - minY) / (maxY - minY || 1)) * (height - padY * 2);
  const polyline = stats.points.map((point) => `${x(point.x).toFixed(1)},${y(point.y).toFixed(1)}`).join(' ');
  const baseline = y(0);
  const dots = stats.points.map((point) => `<circle cx="${x(point.x).toFixed(1)}" cy="${y(point.y).toFixed(1)}" r="4" />`).join('');
  let trend = '';
  if (stats.rate !== null) {
    const first = stats.points[0];
    const last = stats.points[stats.points.length - 1];
    const startValue = first.y;
    const endValue = startValue + stats.rate * (last.x - first.x);
    trend = `<line class="trend-line" x1="${x(first.x)}" y1="${y(startValue)}" x2="${x(last.x)}" y2="${y(endValue)}" />`;
  }
  return `<svg class="rate-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Wykres odchyłki w czasie">
    <defs><linearGradient id="plot-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#d7b16b" stop-opacity=".22"/><stop offset="1" stop-color="#d7b16b" stop-opacity="0"/></linearGradient></defs>
    <line class="grid-line" x1="${padX}" y1="${baseline}" x2="${width - padX}" y2="${baseline}" />
    <polyline class="plot-fill-line" points="${padX},${baseline} ${polyline} ${width - padX},${baseline}" />
    ${trend}<polyline class="plot-line" points="${polyline}" />${dots}
  </svg>`;
}

function chartTemplate(): string {
  const watch = currentWatch();
  const earlier = watch ? earlierSeries(watch) : [];
  const opened = earlier.find((series) => series.id === openedSeriesId);
  const data = opened?.items ?? measurements.filter((item) => item.watchId === watch?.id && item.seriesId === watch.activeSeriesId);
  const stats = calculateRate(data);
  const newestFirst = [...data].reverse();
  return `
    <section class="screen history-screen">
      ${opened ? '<button class="back-link" id="close-series" type="button">← Bieżąca seria</button>' : ''}
      <div class="screen-heading compact-heading"><p class="eyebrow">${opened ? `SERIA ${formatDateRange(opened.items)}` : 'DZIENNIK CHODU'}</p><h1>Rytm<br><em>${watch ? escapeHtml(watch.name) : 'Twojego Seiko'}</em></h1></div>
      <div class="stat-grid">
        <article class="stat-card rate-card"><span>ŚREDNI CHÓD</span><strong>${formatRate(stats.rate)}</strong><small>sekundy na dobę</small></article>
        <article class="stat-card"><span>ZMIENNOŚĆ</span><strong>${stats.standardDeviation === null ? '—' : `${stats.standardDeviation.toFixed(1).replace('.', ',')} s`}</strong><small>odchylenie dobowego chodu</small></article>
        <article class="stat-card"><span>POMIARY</span><strong>${stats.count}</strong><small>w tej serii</small></article>
      </div>
      <div class="chart-card">
        <div class="card-head"><div><p class="eyebrow">ODCHYŁKA W CZASIE</p><h2>${data.length ? 'Każdy pomiar dodaje punkt' : 'Pierwszy krok'}</h2></div><span class="chart-key"><i></i> pomiar</span></div>
        ${data.length ? chartSvg(stats) : `<div class="empty-chart"><div class="empty-spark">＋</div><p>Zrób pierwszy pomiar,<br/>a historia pojawi się tutaj.</p></div>`}
        <div class="chart-axis"><span>${data.length ? formatDate(data[0].capturedAt, false) : '—'}</span><span>trend liniowy</span><span>${data.length ? formatDate(data[data.length - 1].capturedAt, false) : '—'}</span></div>
      </div>
      <div class="section-head"><div><p class="eyebrow">${opened ? 'POPRZEDNIA SERIA' : 'BIEŻĄCA SERIA'}</p><h2>Pomiary</h2></div>${opened ? '' : '<button id="reset-series" class="quiet-button" type="button">Ustawiłem zegarek</button>'}</div>
      ${newestFirst.length ? `<ul class="measurement-list">${newestFirst.map((item) => `<li><span class="measurement-date">${formatDate(item.capturedAt)}</span><span class="measurement-source">${item.source === 'camera' ? 'aparat' : 'biblioteka'} · ${item.confidence < 0.45 ? 'sprawdź odczyt' : 'wstępny'}</span><strong>${formatOffset(item.offsetSeconds)}</strong><button class="delete-measurement" data-delete="${item.id}" type="button" aria-label="Usuń pomiar">×</button></li>`).join('')}</ul>` : `<div class="empty-list">Tutaj zapiszą się Twoje pomiary.</div>`}
      <p class="rate-note">Chód obliczamy z trendu odchyłki. Pomiary w odstępie krótszym niż 6 godzin są pomijane przy wyliczaniu zmienności.</p>
      ${!opened && earlier.length ? `<div class="section-head"><div><p class="eyebrow">PRZED USTAWIENIEM ZEGARKA</p><h2>Poprzednie serie</h2></div></div>
      <ul class="series-list">${earlier.map((series) => `<li><button data-open-series="${series.id}" type="button"><span>${formatDateRange(series.items)}<small>pomiary: ${series.items.length}</small></span><strong>${formatRate(calculateRate(series.items).rate)}</strong><i aria-hidden="true">›</i></button></li>`).join('')}</ul>` : ''}
    </section>`;
}

function watchesTemplate(): string {
  const watchCards = watches.map((watch) => {
    const count = measurements.filter((item) => item.watchId === watch.id).length;
    const selected = watch.id === activeWatchId;
    return `<article class="watch-card ${selected ? 'selected' : ''}">
      <button class="watch-card-select" data-select-watch="${watch.id}" type="button" aria-label="Wybierz ${escapeHtml(watch.name)}">
        <span class="watch-illustration"><i class="watch-face"><b></b><em></em></i></span>
        <span class="watch-card-text"><strong>${escapeHtml(watch.name)}</strong><small>${watch.kind === 'automatic' ? 'Mechaniczny · automat' : 'Kwarcowy'}${watch.bph ? ` · ${watch.bph.toLocaleString('pl-PL')} bph` : ''}</small><small>${count} ${count === 1 ? 'pomiar' : 'pomiarów'}</small></span>
        <span class="selected-mark">${selected ? '✓' : '›'}</span>
      </button>
      <button class="edit-watch" data-edit-watch="${watch.id}" type="button">Edytuj</button>
    </article>`;
  }).join('');
  return `
    <section class="screen watches-screen">
      <div class="screen-heading compact-heading"><p class="eyebrow">TWOJA KOLEKCJA</p><h1>Zegarki<br/><em>Seiko</em></h1></div>
      <div class="watch-list">${watchCards || '<div class="empty-list">Dodaj pierwszy zegarek.</div>'}</div>
      <button id="add-watch" class="secondary-button full-button add-watch-button" type="button">＋ Dodaj zegarek</button>
      <section class="data-tools">
        <div class="section-head"><div><p class="eyebrow">TWOJE DANE</p><h2>Kopia zapasowa</h2></div><span class="private-badge">● tylko tutaj</span></div>
        <p>Eksportuj dane do pliku JSON, żeby zachować je poza telefonem.</p>
        <div class="backup-actions"><button id="export-backup" class="secondary-button" type="button">Eksportuj</button><button id="import-backup" class="secondary-button" type="button">Importuj</button></div>
        <input id="backup-picker" class="visually-hidden" type="file" accept="application/json,.json" />
      </section>
      <p class="privacy-note">dryf nie ma konta ani serwera. Zdjęcia i pomiary są zapisywane lokalnie na tym urządzeniu.</p>
    </section>`;
}

function setTab(tab: 'pomiar' | 'wykres' | 'zegarki'): void {
  activeTab = tab;
  if (tab !== 'wykres') openedSeriesId = undefined;
  if (tab !== 'pomiar') stopCamera();
  document.querySelectorAll<HTMLButtonElement>('.tab').forEach((button) => {
    const active = button.dataset.tab === tab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-current', active ? 'page' : 'false');
  });
  screen.innerHTML = tab === 'pomiar' ? cameraTemplate() : tab === 'wykres' ? chartTemplate() : watchesTemplate();
  screen.focus({ preventScroll: true });
  attachScreenEvents();
  if (tab === 'pomiar') void startCamera();
}

function setResult(): void {
  screen.innerHTML = resultTemplate();
  attachResultEvents();
}

async function reloadData(): Promise<void> {
  watches = await listWatches();
  measurements = await listMeasurements();
  if (!watches.some((watch) => watch.id === activeWatchId)) activeWatchId = watches[0]?.id ?? '';
  if (activeWatchId) localStorage.setItem('dryf-active-watch', activeWatchId);
  activeWatchLabel.textContent = currentWatch()?.name ?? 'Wybierz zegarek';
}

function stopCamera(): void {
  cameraStream?.getTracks().forEach((track) => track.stop());
  cameraStream = undefined;
}

async function startCamera(): Promise<void> {
  const video = document.querySelector<HTMLVideoElement>('#camera-video');
  const captureButton = document.querySelector<HTMLButtonElement>('#capture-button');
  const placeholder = document.querySelector<HTMLElement>('#camera-placeholder');
  const status = document.querySelector<HTMLElement>('#camera-status');
  if (!video || !captureButton || !placeholder || !status || activeTab !== 'pomiar' || pendingCapture) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    status.textContent = 'Aparat wymaga Safari i bezpiecznego połączenia HTTPS.';
    return;
  }
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
    });
    video.srcObject = cameraStream;
    await video.play();
    video.classList.add('is-live');
    placeholder.classList.add('is-hidden');
    captureButton.disabled = false;
    status.textContent = 'Ustaw 12 u góry i wyostrz tarczę';
    document.querySelector('#start-camera-button')?.classList.add('is-hidden');
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    status.textContent = message.includes('NotAllowed') || message.includes('denied')
      ? 'Zezwól na aparat w ustawieniach Safari.'
      : 'Dotknij „Włącz aparat”, aby zacząć.';
    document.querySelector('#start-camera-button')?.classList.remove('is-hidden');
  }
}

function coverImage(context: CanvasRenderingContext2D, image: CanvasImageSource, sourceWidth: number, sourceHeight: number): void {
  const scale = Math.max(cameraBaseWidth / sourceWidth, cameraBaseHeight / sourceHeight);
  const width = sourceWidth * scale;
  const height = sourceHeight * scale;
  context.drawImage(image, (cameraBaseWidth - width) / 2, (cameraBaseHeight - height) / 2, width, height);
}

function readDial(canvas: HTMLCanvasElement): Promise<DialEstimate> {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return Promise.reject(new Error('Nie udało się przygotować obrazu.'));
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const id = ++workerRequestId;
  const task = new Promise<DialEstimate>((resolve, reject) => {
    const handler = (event: MessageEvent<{ id: number; result?: DialEstimate; error?: string }>) => {
      if (event.data.id !== id) return;
      videoWorker.removeEventListener('message', handler);
      if (event.data.error || !event.data.result) reject(new Error(event.data.error ?? 'Nie udało się odczytać tarczy.'));
      else resolve(event.data.result);
    };
    videoWorker.addEventListener('message', handler);
    videoWorker.postMessage({
      id,
      pixels: image.data,
      width: canvas.width,
      height: canvas.height,
    }, [image.data.buffer]);
  });
  return task;
}

async function processCanvas(canvas: HTMLCanvasElement, capturedAt: number, source: 'camera' | 'gallery'): Promise<void> {
  const thumbnailCanvas = document.createElement('canvas');
  thumbnailCanvas.width = 240;
  thumbnailCanvas.height = 300;
  const thumbnailContext = thumbnailCanvas.getContext('2d');
  if (!thumbnailContext) throw new Error('Nie udało się przygotować miniatury.');
  thumbnailContext.drawImage(canvas, 0, 0, thumbnailCanvas.width, thumbnailCanvas.height);
  const thumbnail = thumbnailCanvas.toDataURL('image/jpeg', 0.78);
  showToast('Analizuję tarczę na urządzeniu…');
  const estimate = await readDial(canvas);
  pendingCapture = { capturedAt, thumbnail, estimate, source };
  stopCamera();
  setResult();
}

async function captureLiveFrame(): Promise<void> {
  const video = document.querySelector<HTMLVideoElement>('#camera-video');
  const button = document.querySelector<HTMLButtonElement>('#capture-button');
  if (!video || !video.videoWidth || !video.videoHeight || !button) return;
  button.disabled = true;
  const canvas = document.createElement('canvas');
  canvas.width = cameraBaseWidth;
  canvas.height = cameraBaseHeight;
  const context = canvas.getContext('2d');
  if (!context) return;

  const drawAtFrame = (timestamp: number) => {
    coverImage(context, video, video.videoWidth, video.videoHeight);
    return timestamp;
  };
  let capturedAt = Date.now();
  const frameVideo = video as HTMLVideoElement & {
    requestVideoFrameCallback?: (callback: (now: number, metadata: { captureTime?: number }) => void) => number;
  };
  if (frameVideo.requestVideoFrameCallback) {
    await new Promise<void>((resolve) => {
      frameVideo.requestVideoFrameCallback!((now, metadata) => {
        // Take the frame's age off the current time. performance.timeOrigin drifts from the clock when the phone sleeps.
        const age = typeof metadata.captureTime === 'number' ? performance.now() - metadata.captureTime : 0;
        capturedAt = Date.now() - (age > 0 && age < 1000 ? age : 0);
        drawAtFrame(now);
        resolve();
      });
    });
  } else {
    drawAtFrame(performance.now());
  }
  try {
    await processCanvas(canvas, capturedAt, 'camera');
  } catch (error) {
    button.disabled = false;
    showToast(error instanceof Error ? error.message : 'Analiza zdjęcia nie powiodła się.');
  }
}

async function analyzeGalleryFile(file: File): Promise<void> {
  const image = new Image();
  const url = URL.createObjectURL(file);
  image.src = url;
  try {
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = cameraBaseWidth;
    canvas.height = cameraBaseHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Nie udało się otworzyć zdjęcia.');
    coverImage(context, image, image.naturalWidth, image.naturalHeight);
    await processCanvas(canvas, Date.now(), 'gallery');
  } finally {
    URL.revokeObjectURL(url);
    photoPicker.value = '';
  }
}

function timeAsSeconds(value: string): number {
  const [hours, minutes, seconds] = value.split(':').map(Number);
  return (hours || 0) * 3600 + (minutes || 0) * 60 + (seconds || 0);
}

function offsetForTime(time: string, capturedAt: number): number {
  const reference = new Date(capturedAt);
  const referenceSeconds = reference.getHours() * 3600 + reference.getMinutes() * 60 + reference.getSeconds() + reference.getMilliseconds() / 1000;
  const difference = timeAsSeconds(time) - referenceSeconds;
  const cycle = 12 * 60 * 60;
  return ((difference + cycle / 2) % cycle + cycle) % cycle - cycle / 2;
}

/** iOS hides the seconds in its time field, so both times are spelled out in full. */
function comparedTimes(time: string, capturedAt: number): string {
  return `zegarek ${shiftTime(time, 0)} · telefon ${new Date(capturedAt).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
}

function shiftTime(value: string, seconds: number): string {
  const total = (timeAsSeconds(value) + seconds + 86_400) % 86_400;
  const hour = Math.floor(total / 3600);
  const minute = Math.floor((total % 3600) / 60);
  const second = total % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
}

function attachResultEvents(): void {
  document.querySelector('#back-to-camera')?.addEventListener('click', () => {
    pendingCapture = undefined;
    setTab('pomiar');
  });
  document.querySelector('#discard-capture')?.addEventListener('click', () => {
    pendingCapture = undefined;
    setTab('pomiar');
  });
  document.querySelectorAll<HTMLButtonElement>('[data-step]').forEach((button) => button.addEventListener('click', () => {
    const input = document.querySelector<HTMLInputElement>('#watch-time');
    if (!input) return;
    input.value = shiftTime(input.value, Number(button.dataset.step));
    updateResultOffset();
  }));
  document.querySelector('#watch-time')?.addEventListener('input', updateResultOffset);
  document.querySelector('#save-measurement')?.addEventListener('click', () => void saveCurrentMeasurement());
}

function updateResultOffset(): void {
  const timeInput = document.querySelector<HTMLInputElement>('#watch-time');
  const value = document.querySelector<HTMLElement>('.result-value strong');
  const subtitle = document.querySelector<HTMLElement>('.result-value small');
  const warning = document.querySelector<HTMLElement>('#offset-warning');
  const saveButton = document.querySelector<HTMLButtonElement>('#save-measurement');
  const capture = pendingCapture;
  if (!timeInput || !value || !capture || !subtitle || !warning || !saveButton) return;
  if (!timeInput.value) {
    value.textContent = '—';
    value.classList.remove('is-negative');
    value.classList.add('is-pending');
    subtitle.textContent = 'wpisz czas wskazywany przez zegarek';
    warning.hidden = true;
    saveButton.disabled = true;
    return;
  }
  const offset = offsetForTime(timeInput.value, capture.capturedAt);
  value.textContent = formatOffset(offset);
  value.classList.toggle('is-negative', offset < 0);
  value.classList.remove('is-pending');
  subtitle.textContent = comparedTimes(timeInput.value, capture.capturedAt);
  warning.textContent = Math.abs(offset) > 3600 ? 'Odchyłka przekracza 1 godzinę — sprawdź wpisany czas i odczyt wskazówek.' : '';
  warning.hidden = Math.abs(offset) <= 3600;
  saveButton.disabled = false;
}

async function saveCurrentMeasurement(): Promise<void> {
  const capture = pendingCapture;
  const watch = currentWatch();
  const timeInput = document.querySelector<HTMLInputElement>('#watch-time');
  if (!capture || !watch || !timeInput?.value) return;
  const offsetSeconds = offsetForTime(timeInput.value, capture.capturedAt);
  if (Math.abs(offsetSeconds) > 3600 && !window.confirm(`Odczyt daje odchyłkę ${formatOffset(offsetSeconds)}. Czy zapisać ten wynik?`)) return;
  const measurement: Measurement = {
    id: makeId(),
    watchId: watch.id,
    seriesId: watch.activeSeriesId,
    capturedAt: capture.capturedAt,
    offsetSeconds,
    watchTime: timeInput.value,
    confidence: capture.estimate.confidence,
    source: capture.source,
    thumbnail: capture.thumbnail,
    createdAt: Date.now(),
  };
  await putMeasurement(measurement);
  pendingCapture = undefined;
  await reloadData();
  showToast('Pomiar zapisany na tym urządzeniu.');
  setTab('wykres');
}

function renderWatchForm(watch?: Watch): void {
  const existing = document.querySelector('.modal-backdrop');
  existing?.remove();
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.innerHTML = `<form class="watch-form modal-card" id="watch-form">
    <button class="modal-close" type="button" aria-label="Zamknij">×</button>
    <p class="eyebrow">USTAWIENIA ZEGARKA</p><h2>${watch ? 'Edytuj' : 'Nowy'}<br/><em>zegarek</em></h2>
    <label>Nazwa<input name="name" required maxlength="42" value="${watch ? escapeHtml(watch.name) : 'Seiko'}" placeholder="np. Seiko 5 Sports" /></label>
    <label>Mechanizm<select name="kind"><option value="automatic" ${watch?.kind !== 'quartz' ? 'selected' : ''}>Automatyczny</option><option value="quartz" ${watch?.kind === 'quartz' ? 'selected' : ''}>Kwarcowy</option></select></label>
    <label>Wibracje na godzinę <span class="optional">opcjonalnie</span><input name="bph" type="number" inputmode="numeric" min="1" max="100000" step="1" value="${watch?.bph ?? ''}" placeholder="np. 21 600" /></label>
    <button class="primary-button full-button" type="submit">${watch ? 'Zapisz zmiany' : 'Dodaj zegarek'} <span>→</span></button>
  </form>`;
  document.body.append(modal);
  modal.addEventListener('click', (event) => { if (event.target === modal) modal.remove(); });
  modal.querySelector('.modal-close')?.addEventListener('click', () => modal.remove());
  modal.querySelector<HTMLFormElement>('#watch-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget as HTMLFormElement);
    const name = String(formData.get('name') ?? '').trim();
    const kind = String(formData.get('kind')) as WatchKind;
    const bph = Number(formData.get('bph')) || undefined;
    if (!name) return;
    const updated: Watch = watch
      ? { ...watch, name, kind, bph }
      : { id: makeId(), name, kind, bph, createdAt: Date.now(), activeSeriesId: makeId() };
    await putWatch(updated);
    if (!watch) activeWatchId = updated.id;
    localStorage.setItem('dryf-active-watch', activeWatchId);
    await reloadData();
    modal.remove();
    activeWatchLabel.textContent = currentWatch()?.name ?? 'Wybierz zegarek';
    setTab('zegarki');
    showToast(watch ? 'Zapisano ustawienia.' : 'Dodano zegarek.');
  });
}

function attachScreenEvents(): void {
  document.querySelector('#capture-button')?.addEventListener('click', () => void captureLiveFrame());
  document.querySelector('#start-camera-button')?.addEventListener('click', () => void startCamera());
  document.querySelector('#gallery-button')?.addEventListener('click', () => photoPicker.click());
  document.querySelectorAll<HTMLButtonElement>('[data-select-watch]').forEach((button) => button.addEventListener('click', async () => {
    activeWatchId = button.dataset.selectWatch ?? activeWatchId;
    localStorage.setItem('dryf-active-watch', activeWatchId);
    activeWatchLabel.textContent = currentWatch()?.name ?? 'Wybierz zegarek';
    await reloadData();
    setTab('zegarki');
  }));
  document.querySelectorAll<HTMLButtonElement>('[data-edit-watch]').forEach((button) => button.addEventListener('click', () => {
    const watch = watches.find((item) => item.id === button.dataset.editWatch);
    if (watch) renderWatchForm(watch);
  }));
  document.querySelector('#add-watch')?.addEventListener('click', () => renderWatchForm());
  document.querySelector('#reset-series')?.addEventListener('click', async () => {
    const watch = currentWatch();
    if (!watch) return;
    watch.activeSeriesId = makeId();
    await putWatch(watch);
    await reloadData();
    setTab('wykres');
    showToast('Nowa seria rozpoczęta.');
  });
  document.querySelectorAll<HTMLButtonElement>('[data-open-series]').forEach((button) => button.addEventListener('click', () => {
    openedSeriesId = button.dataset.openSeries;
    setTab('wykres');
    window.scrollTo(0, 0);
  }));
  document.querySelector('#close-series')?.addEventListener('click', () => {
    openedSeriesId = undefined;
    setTab('wykres');
    window.scrollTo(0, 0);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-delete]').forEach((button) => button.addEventListener('click', async () => {
    const id = button.dataset.delete;
    if (!id) return;
    await deleteMeasurement(id);
    await reloadData();
    setTab('wykres');
    showToast('Usunięto pomiar.');
  }));
  document.querySelector('#export-backup')?.addEventListener('click', exportBackup);
  document.querySelector('#import-backup')?.addEventListener('click', () => document.querySelector<HTMLInputElement>('#backup-picker')?.click());
  document.querySelector('#backup-picker')?.addEventListener('change', (event) => void importBackup(event));
}

function exportBackup(): void {
  const backup: BackupFile = { app: 'dryf', version: 1, exportedAt: new Date().toISOString(), watches, measurements };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `dryf-kopia-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(url);
  showToast('Pobrano kopię JSON.');
}

async function importBackup(event: Event): Promise<void> {
  const input = event.currentTarget as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const backup = JSON.parse(await file.text()) as BackupFile;
    if (backup.app !== 'dryf' || backup.version !== 1 || !Array.isArray(backup.watches) || !Array.isArray(backup.measurements)) {
      throw new Error('Ten plik nie jest kopią dryf.');
    }
    if (!window.confirm(`Import zastąpi lokalne dane: ${backup.watches.length} zegarków i ${backup.measurements.length} pomiarów. Kontynuować?`)) return;
    await saveBackup(backup.watches, backup.measurements);
    await reloadData();
    setTab('zegarki');
    showToast('Zaimportowano kopię danych.');
  } catch (error) {
    showToast(error instanceof Error ? error.message : 'Nie udało się odczytać kopii.');
  } finally {
    input.value = '';
  }
}

function initializeNavigation(): void {
  document.querySelectorAll<HTMLButtonElement>('.tab').forEach((button) => button.addEventListener('click', () => {
    const tab = button.dataset.tab;
    openedSeriesId = undefined;
    if (tab === 'pomiar' || tab === 'wykres' || tab === 'zegarki') setTab(tab);
  }));
  document.querySelector('#watch-switch')?.addEventListener('click', () => setTab('zegarki'));
  document.querySelector('.brand')?.addEventListener('click', (event) => { event.preventDefault(); setTab('pomiar'); });
  photoPicker.addEventListener('change', (event) => {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    if (file) void analyzeGalleryFile(file).catch((error: unknown) => showToast(error instanceof Error ? error.message : 'Nie udało się otworzyć zdjęcia.'));
  });
}

async function startApp(): Promise<void> {
  if (!('indexedDB' in window)) {
    screen.innerHTML = '<div class="fatal-error"><h1>Ta przeglądarka nie obsługuje lokalnego zapisu.</h1><p>Otwórz dryf w Safari na iPhonie.</p></div>';
    return;
  }
  try {
    await ensureInitialWatch();
    await reloadData();
    initializeNavigation();
    setTab('pomiar');
    if ('storage' in navigator && navigator.storage.persist) void navigator.storage.persist();
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL }).catch(() => undefined);
    }
  } catch (error) {
    screen.innerHTML = `<div class="fatal-error"><h1>Nie udało się uruchomić dryf.</h1><p>${escapeHtml(error instanceof Error ? error.message : 'Spróbuj odświeżyć stronę.')}</p></div>`;
  }
}

void startApp();
