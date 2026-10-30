// Messages between browser and server. Control messages are JSON; the 30 Hz world snapshot is binary
// (shared/net/snapshot.ts) to stay well under the 30 KB/s per player budget (企劃 十一).

import type { WeaponId, Zone } from './constants';
import type { GameEvent, ItemsState } from './sim/game';

/** One input step, packed: [seq, mx, mz, yaw, pitch, bits, weapon (0 none, 1 pistol, 2 sniper), fire or 0]. */
export type PackedInput = [number, number, number, number, number, number, number, [number, number, number, number] | 0];

/** `slot`: this input selects an item slot, the first one, or the second with `slot2`. */
export const BIT = { jump: 1, crouch: 2, sprint: 4, scope: 8, breath: 16, reload: 32, use: 64, interact: 128, slot: 256, slot2: 512 } as const;
export const WEAPON_CODE: Record<WeaponId, number> = { pistol: 1, sniper: 2 };
export const CODE_WEAPON: Record<number, WeaponId | undefined> = { 1: 'pistol', 2: 'sniper' };

export type C2S =
  | { t: 'hello'; name: string; token?: string }
  | { t: 'join' }
  | { t: 'leave' }
  | { t: 'drop'; x: number; z: number }
  | { t: 'in'; i: PackedInput[] }
  | { t: 'records'; name: string }
  | { t: 'top' }
  | { t: 'ping'; c: number };

export interface RankRow {
  id: number;
  name: string;
  score: number;
  kills: number;
  botKills: number;
  deaths: number;
  headshots: number;
}

/** One visit, written when a player leaves (企劃 三, 戰績 JSON). */
export interface RecordRow {
  name: string;
  score: number;
  kills: number;
  botKills: number;
  deaths: number;
  headshots: number;
  joinedAt: number;
  leftAt: number;
}

export type RefuseReason = 'full' | 'name' | 'badname';

export type S2C =
  | { t: 'welcome'; token: string; version: string }
  | { t: 'lobby'; playing: number; max: number }
  | { t: 'joined'; id: number; tick: number }
  | { t: 'refused'; reason: RefuseReason }
  | { t: 'left' }
  | { t: 'rank'; rows: RankRow[] }
  | { t: 'ev'; tick: number; ev: GameEvent[] }
  | { t: 'records'; name: string; rows: RecordRow[] }
  | { t: 'top'; rows: RecordRow[] }
  | { t: 'pong'; c: number }
  /** The map's changeable things, sent on joining (events keep it up to date after that). */
  | ({ t: 'items' } & ItemsState);

export type { GameEvent, Zone };
