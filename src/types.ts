export type WatchKind = 'automatic' | 'quartz';

export interface Watch {
  id: string;
  name: string;
  kind: WatchKind;
  bph?: number;
  createdAt: number;
  activeSeriesId: string;
}

export interface Measurement {
  id: string;
  watchId: string;
  seriesId: string;
  capturedAt: number;
  offsetSeconds: number;
  watchTime: string;
  confidence: number;
  source: 'camera' | 'gallery';
  thumbnail: string;
  createdAt: number;
}

export interface DialEstimate {
  hour: number;
  minute: number;
  second: number;
  confidence: number;
  angles: { hour: number; minute: number; second: number };
}

export interface RateStats {
  rate: number | null;
  standardDeviation: number | null;
  count: number;
  points: Array<{ x: number; y: number; time: number }>;
  segmentRates: number[];
}

export interface BackupFile {
  app: 'dryf';
  version: 1;
  exportedAt: string;
  watches: Watch[];
  measurements: Measurement[];
}
