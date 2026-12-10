// Safe localStorage wrapper. Every call is try/catch'd because storage can be
// blocked (private mode, disabled cookies) and the game must still run.
import { defaultSettings, type Calibration, type Settings } from './types';

const PREFIX = 'qd:';

export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function save(key: string, v: unknown): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(v));
  } catch {
    /* storage unavailable or full: ignore */
  }
}

export function loadSettings(): Settings {
  return { ...defaultSettings, ...load<Partial<Settings>>('settings', {}) };
}

export function saveSettings(s: Settings): void {
  save('settings', s);
}

export function loadCalibration(deviceKey: string): Calibration | null {
  return load<Calibration | null>('calib:' + deviceKey, null);
}

export function saveCalibration(c: Calibration): void {
  save('calib:' + c.deviceKey, c);
}
