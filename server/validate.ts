import { NAME_MAX, NAME_MIN, type WeaponId } from '../shared/constants';
import { CODE_WEAPON, type C2S, type PackedInput } from '../shared/protocol';
import { BIT } from '../shared/protocol';
import type { PlayerInput } from '../shared/sim/game';

const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null);
const num = (v: unknown, limit: number): number | null => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit ? v : null);

/** A nickname as shown in game: trimmed, no control characters, 2–12 characters. */
export function cleanName(raw: string): string | null {
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const len = [...name].length;
  return len >= NAME_MIN && len <= NAME_MAX ? name : null;
}

/** Parses and validates one client message; anything malformed is dropped. */
export function parseC2S(raw: string): C2S | null {
  if (raw.length > 8192) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object') return null;
  const m = v as Record<string, unknown>;
  switch (m.t) {
    case 'hello': {
      const name = str(m.name, 64);
      return name === null ? null : { t: 'hello', name, token: str(m.token, 64) ?? undefined };
    }
    case 'join':
      return { t: 'join' };
    case 'leave':
      return { t: 'leave' };
    case 'watch':
      return { t: 'watch' };
    case 'follow':
      if (m.id === null) return { t: 'follow', id: null };
      return Number.isInteger(m.id) && (m.id as number) >= 0 && (m.id as number) < 1e6 ? { t: 'follow', id: m.id as number } : null;
    case 'drop': {
      const x = num(m.x, 1000);
      const z = num(m.z, 1000);
      return x === null || z === null ? null : { t: 'drop', x, z };
    }
    case 'in': {
      if (!Array.isArray(m.i) || m.i.length > 20) return null;
      const out: PackedInput[] = [];
      for (const e of m.i as unknown[]) {
        if (!Array.isArray(e) || e.length !== 8) return null;
        const [seq, mx, mz, yaw, pitch, bits, w, f] = e as unknown[];
        if (num(seq, 2 ** 31) === null || num(mx, 1) === null || num(mz, 1) === null || num(yaw, 1e4) === null || num(pitch, 2) === null) return null;
        if (num(bits, 1023) === null || num(w, 2) === null) return null;
        let fire: PackedInput[7] = 0;
        if (f !== 0) {
          if (!Array.isArray(f) || f.length !== 4 || f.some((x, i) => num(x, i === 3 ? 2 ** 31 : 2) === null)) return null;
          fire = f as [number, number, number, number];
        }
        out.push([seq as number, mx as number, mz as number, yaw as number, pitch as number, bits as number, w as number, fire]);
      }
      return { t: 'in', i: out };
    }
    case 'records': {
      const name = str(m.name, 64);
      return name === null ? null : { t: 'records', name };
    }
    case 'top':
      return { t: 'top' };
    case 'ping':
      return typeof m.c === 'number' && Number.isFinite(m.c) ? { t: 'ping', c: m.c } : null;
    default:
      return null;
  }
}

export function unpackInput(e: PackedInput): PlayerInput {
  const [seq, mx, mz, yaw, pitch, bits, w, f] = e;
  const weapon: WeaponId | undefined = CODE_WEAPON[w];
  return {
    seq,
    mx,
    mz,
    yaw,
    pitch,
    jump: !!(bits & BIT.jump),
    crouch: !!(bits & BIT.crouch),
    sprint: !!(bits & BIT.sprint),
    scope: !!(bits & BIT.scope),
    breath: !!(bits & BIT.breath),
    reload: !!(bits & BIT.reload),
    use: !!(bits & BIT.use),
    interact: !!(bits & BIT.interact),
    slot: bits & BIT.slot ? (bits & BIT.slot2 ? 1 : 0) : undefined,
    weapon,
    fire: f === 0 ? undefined : { x: f[0], y: f[1], z: f[2], rt: f[3] },
  };
}
