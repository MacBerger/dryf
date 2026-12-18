import type { Measurement, Watch } from './types';

const DB_NAME = 'dryf-local';
const DB_VERSION = 1;

let database: Promise<IDBDatabase> | undefined;

function openDb(): Promise<IDBDatabase> {
  if (database) return database;
  database = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('watches')) db.createObjectStore('watches', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('measurements')) {
        const store = db.createObjectStore('measurements', { keyPath: 'id' });
        store.createIndex('watchId', 'watchId');
        store.createIndex('capturedAt', 'capturedAt');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Nie udało się otworzyć lokalnej bazy danych.'));
    request.onblocked = () => reject(new Error('Zamknij inne karty aplikacji i spróbuj ponownie.'));
  });
  return database;
}

async function requestValue<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Błąd lokalnej bazy danych.'));
  });
}

export async function listWatches(): Promise<Watch[]> {
  const db = await openDb();
  return requestValue(db.transaction('watches', 'readonly').objectStore('watches').getAll());
}

export async function listMeasurements(): Promise<Measurement[]> {
  const db = await openDb();
  const items = await requestValue<Measurement[]>(db.transaction('measurements', 'readonly').objectStore('measurements').getAll());
  return items.sort((a, b) => a.capturedAt - b.capturedAt);
}

export async function putWatch(watch: Watch): Promise<void> {
  const db = await openDb();
  await requestValue(db.transaction('watches', 'readwrite').objectStore('watches').put(watch));
}

export async function putMeasurement(measurement: Measurement): Promise<void> {
  const db = await openDb();
  await requestValue(db.transaction('measurements', 'readwrite').objectStore('measurements').put(measurement));
}

export async function deleteMeasurement(id: string): Promise<void> {
  const db = await openDb();
  await requestValue(db.transaction('measurements', 'readwrite').objectStore('measurements').delete(id));
}

export async function saveBackup(watches: Watch[], measurements: Measurement[]): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['watches', 'measurements'], 'readwrite');
  const watchStore = tx.objectStore('watches');
  const measurementStore = tx.objectStore('measurements');
  watchStore.clear();
  measurementStore.clear();
  watches.forEach((watch) => watchStore.put(watch));
  measurements.forEach((item) => measurementStore.put(item));
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Nie udało się zaimportować kopii.'));
    tx.onabort = () => reject(tx.error ?? new Error('Import został przerwany.'));
  });
}

export async function ensureInitialWatch(): Promise<void> {
  const watches = await listWatches();
  if (watches.length) return;
  await putWatch({
    id: crypto.randomUUID(),
    name: 'Seiko 5 Sports',
    kind: 'automatic',
    createdAt: Date.now(),
    activeSeriesId: crypto.randomUUID(),
  });
}
