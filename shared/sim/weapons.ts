// Weapon state (ammo, cooldowns, reloads, spread) and damage rules (企劃 四). Shared: the server is the
// authority, the client runs the same rules to show its own shots without waiting.

import { RULES, type WeaponId, type Zone } from '../constants';

const P = RULES.weapons.pistol;
const S = RULES.weapons.sniper;

export interface WeaponState {
  cur: WeaponId;
  ammo: Record<WeaponId, number>;
  /** Seconds until the current weapon can fire again. */
  cooldown: number;
  /** Seconds left on a reload (0 when not reloading). */
  reload: number;
  /** Seconds left on switching weapons. */
  switching: number;
  /** Extra pistol spread from firing fast, degrees. */
  bloom: number;
  /** Seconds of steady aim left while holding breath (sniper). */
  breath: number;
  /** Items carried, one per slot (at most RULES.slots), and the selected slot. */
  items: Carry[];
  sel: number;
  /** Seconds left of using a health pack (0 when not using one). */
  heal: number;
}

/** What a slot can hold. */
export type Carry = 'pack' | 'shield';

export const SWITCH_TIME = 0.4;

export function newWeapons(): WeaponState {
  return { cur: 'pistol', ammo: { pistol: P.magazine, sniper: S.magazine }, cooldown: 0, reload: 0, switching: 0, bloom: 0, breath: S.breath, items: [], sel: 0, heal: 0 };
}

/** A copy that shares nothing with the original (the client's prediction replays on copies). */
export function cloneWeapons(w: WeaponState): WeaponState {
  return { ...w, ammo: { ...w.ammo }, items: [...w.items] };
}

/** Advances the timers; returns true on the step a health pack finishes being used. */
export function tickWeapons(w: WeaponState, dt: number, holdingBreath: boolean): boolean {
  w.cooldown = Math.max(0, w.cooldown - dt);
  w.switching = Math.max(0, w.switching - dt);
  w.bloom = Math.max(0, w.bloom - P.spreadRecovery * dt);
  if (w.reload > 0) {
    w.reload -= dt;
    if (w.reload <= 0) {
      w.reload = 0;
      w.ammo[w.cur] = RULES.weapons[w.cur].magazine;
    }
  }
  w.breath = holdingBreath ? Math.max(0, w.breath - dt) : Math.min(S.breath, w.breath + dt * 0.5);
  if (w.heal > 0) {
    w.heal -= dt;
    if (w.heal <= 0) {
      w.heal = 0;
      return true;
    }
  }
  return false;
}

export function canFire(w: WeaponState): boolean {
  return w.cooldown <= 0 && w.reload <= 0 && w.switching <= 0 && w.heal <= 0 && w.ammo[w.cur] > 0;
}

/** Spends a round; starts a reload when the magazine runs dry. */
export function fire(w: WeaponState): void {
  w.ammo[w.cur]--;
  w.cooldown = RULES.weapons[w.cur].interval;
  if (w.cur === 'pistol') w.bloom = Math.min(4, w.bloom + P.spreadPerShot);
  if (w.ammo[w.cur] === 0) startReload(w);
}

export function startReload(w: WeaponState): void {
  if (w.reload > 0 || w.ammo[w.cur] >= RULES.weapons[w.cur].magazine) return;
  w.reload = RULES.weapons[w.cur].reload;
}

export function switchTo(w: WeaponState, id: WeaponId): void {
  if (w.cur === id) return;
  w.cur = id;
  w.reload = 0; // a reload is cancelled by switching
  w.switching = SWITCH_TIME;
  w.cooldown = Math.max(w.cooldown, SWITCH_TIME);
}

/** Half-angle of the cone shots land in, degrees. */
export function spreadOf(w: WeaponState, st: { moving: boolean; sprint: boolean; air: boolean; crouch: boolean; scoped: boolean }): number {
  if (w.cur === 'sniper') return st.scoped ? S.scopedSpread : st.sprint ? S.sprintSpread : S.hipSpread;
  let s = P.spread + w.bloom + (st.sprint ? P.spreadSprint : st.moving ? P.spreadMove : 0) + (st.air ? P.spreadAir : 0);
  if (st.crouch) s *= P.crouchFactor;
  return s;
}

/** Damage for a hit (企劃 四: pistol falls off from 10 m to 40 m, the sniper does not). */
export function damageOf(weapon: WeaponId, zone: Zone, distance: number): number {
  let base: number = RULES.weapons[weapon].damage;
  if (weapon === 'pistol') {
    const k = Math.max(0, Math.min(1, (distance - P.falloffStart) / (P.falloffEnd - P.falloffStart)));
    base *= 1 - k * (1 - P.falloffMin);
  }
  return Math.round(base * RULES.zoneMultiplier[zone]);
}

/**
 * Turns an aim direction into a shot direction inside the spread cone. `u` and `v` are two random
 * numbers in 0..1 (the client picks them; the server checks the result stays inside the cone).
 */
export function spreadDir(d: { x: number; y: number; z: number }, halfAngleDeg: number, u: number, v: number): { x: number; y: number; z: number } {
  if (halfAngleDeg <= 0) return { ...d };
  const a = (halfAngleDeg * Math.PI) / 180;
  const cosA = 1 - u * (1 - Math.cos(a)); // uniform over the cap
  const sinA = Math.sqrt(1 - cosA * cosA);
  const phi = v * Math.PI * 2;
  // two axes perpendicular to d
  const ax = Math.abs(d.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  let px = d.y * ax.z - d.z * ax.y;
  let py = d.z * ax.x - d.x * ax.z;
  let pz = d.x * ax.y - d.y * ax.x;
  const pl = Math.hypot(px, py, pz);
  px /= pl;
  py /= pl;
  pz /= pl;
  const qx = d.y * pz - d.z * py;
  const qy = d.z * px - d.x * pz;
  const qz = d.x * py - d.y * px;
  const c = Math.cos(phi) * sinA;
  const s = Math.sin(phi) * sinA;
  return { x: d.x * cosA + px * c + qx * s, y: d.y * cosA + py * c + qy * s, z: d.z * cosA + pz * c + qz * s };
}

/** Angle between two unit vectors, degrees. */
export function angleBetween(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
  const d = Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y + a.z * b.z));
  return (Math.acos(d) * 180) / Math.PI;
}
