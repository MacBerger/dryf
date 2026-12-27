import { readDial, type DialFrame } from './dial/read';

const workerScope = self as unknown as DedicatedWorkerGlobalScope;
workerScope.onmessage = (event: MessageEvent<DialFrame & { id: number }>) => {
  try {
    const result = readDial(event.data);
    workerScope.postMessage({ id: event.data.id, result });
  } catch (error) {
    workerScope.postMessage({ id: event.data.id, error: error instanceof Error ? error.message : 'Nie udało się odczytać tarczy.' });
  }
};
