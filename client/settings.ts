// Player settings (企劃 九: comfort defaults), kept in this browser.

import type { Quality } from './game/quality';

export interface Settings {
  /** Mouse sensitivity multiplier. */
  sens: number;
  /** Scoped sensitivity multiplier (on top of the FOV conversion). */
  scopeSens: number;
  /** Horizontal field of view, degrees. */
  fov: number;
  /** Camera shake strength 0..1 (explosions and hits). */
  shake: number;
  /** Air drop: the full fall or a simple fade. */
  dropAnim: 'full' | 'simple';
  /** Sprinting widens the view (off by default: it can cause motion sickness). */
  sprintFov: boolean;
  /** Graphics quality; 'auto' lowers the resolution, then shadows, on a slow GPU. */
  quality: Quality;
  /** Blood mist and stains (企劃 十三: on by default, can be turned off). */
  blood: boolean;
  /** Master volume 0..1. */
  volume: number;
  /**
   * Watching (觀戰) with the mouse pointer free instead of locked into the game: the spectator can use
   * other windows; the free camera then turns while a mouse button is held (the user's request, 2026-11-13).
   */
  watchCursor: boolean;
}

const KEY = 'rustfall.settings';
export const DEFAULTS: Settings = { sens: 1, scopeSens: 1, fov: 90, shake: 0.3, dropAnim: 'full', sprintFov: false, quality: 'auto', blood: true, volume: 0.8, watchCursor: false };

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    const s = { ...DEFAULTS, ...raw };
    s.sens = clamp(s.sens, 0.1, 5);
    s.scopeSens = clamp(s.scopeSens, 0.5, 1.5);
    s.fov = clamp(s.fov, 70, 110);
    s.shake = clamp(s.shake, 0, 1);
    if (s.dropAnim !== 'simple') s.dropAnim = 'full';
    s.sprintFov = !!s.sprintFov;
    s.blood = s.blood !== false;
    s.watchCursor = s.watchCursor === true;
    s.volume = clamp(s.volume, 0, 1);
    if (!['auto', 'low', 'mid', 'high'].includes(s.quality)) s.quality = 'auto';
    return s;
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // private window: settings last for this visit only
  }
}

function clamp(v: unknown, lo: number, hi: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : lo;
  return Math.max(lo, Math.min(hi, n));
}
