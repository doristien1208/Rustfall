// Player movement, one fixed 1/60 s step at a time. The server runs it on every input it receives and
// the client runs the very same code to predict its own player, so it must stay deterministic: no
// randomness, no clocks, only the state and the input.

import { RULES } from '../constants';
import { LADDERS, type Ladder } from '../map/layout';
import { ceilingAt, fits, floorAt, pushOut } from './collide';

const M = RULES.move;

export interface MoveInput {
  /** Strafe (-1 left .. 1 right) and forward (-1 back .. 1 forward). */
  mx: number;
  mz: number;
  /** Look direction, radians. Yaw 0 looks north (-z); positive yaw turns left. Pitch up is positive. */
  yaw: number;
  pitch: number;
  jump: boolean;
  crouch: boolean;
  sprint: boolean;
  /** Using a health pack: walking pace at most crouching speed. */
  slow?: boolean;
  /** Scoped in with the sniper: slow walk. */
  scoped: boolean;
}

export interface Mantle {
  t: number;
  fx: number;
  fy: number;
  fz: number;
  tx: number;
  ty: number;
  tz: number;
}

export interface MoveState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  ground: boolean;
  crouch: boolean;
  mantle: Mantle | null;
  /** Id of the ladder being climbed. */
  ladder: string | null;
}

export function newMoveState(x: number, y: number, z: number): MoveState {
  return { x, y, z, vx: 0, vy: 0, vz: 0, ground: true, crouch: false, mantle: null, ladder: null };
}

export const heightOf = (s: { crouch: boolean }): number => (s.crouch ? M.crouchHeight : M.standHeight);
export const eyeOf = (s: { crouch: boolean }): number => (s.crouch ? M.crouchEye : M.standEye);

/** Forward and right unit vectors on the ground for a yaw. */
export function basis(yaw: number): { fx: number; fz: number; rx: number; rz: number } {
  return { fx: -Math.sin(yaw), fz: -Math.cos(yaw), rx: Math.cos(yaw), rz: -Math.sin(yaw) };
}

/** Full look direction (unit vector) for a yaw and pitch. */
export function lookDir(yaw: number, pitch: number): { x: number; y: number; z: number } {
  const c = Math.cos(pitch);
  return { x: -Math.sin(yaw) * c, y: Math.sin(pitch), z: -Math.cos(yaw) * c };
}

function ladderNear(s: MoveState): Ladder | null {
  for (const l of LADDERS) {
    const dx = s.x - l.x;
    const dz = s.z - l.z;
    const out = dx * l.nx + dz * l.nz; // distance out from the face
    const side = -dx * l.nz + dz * l.nx;
    if (out >= -0.1 && out <= M.radius + 0.6 && Math.abs(side) <= l.width / 2 + 0.25 && s.y <= l.top + 0.05) return l;
  }
  return null;
}

/** A ledge straight ahead the player can pull up onto, as the spot to land on. */
function ledgeAhead(s: MoveState, yaw: number): { x: number; y: number; z: number } | null {
  const b = basis(yaw);
  for (const reach of [M.radius + 0.35, M.radius + 0.7]) {
    const x = s.x + b.fx * reach;
    const z = s.z + b.fz * reach;
    const top = floorAt(x, z, s.y + M.mantleReach - M.step, M.radius * 0.5);
    if (top <= s.y + M.step + 0.05 || top > s.y + M.mantleReach) continue;
    if (!fits(x, z, top, M.crouchHeight)) continue;
    // nothing in the way above the player's head on the way up
    if (ceilingAt(s.x, s.z, s.y + heightOf(s)) < top + M.crouchHeight) continue;
    // land a little further in than the edge when there is room
    const x2 = x + b.fx * 0.4;
    const z2 = z + b.fz * 0.4;
    if (floorAt(x2, z2, top, M.radius * 0.5) === top && fits(x2, z2, top, M.crouchHeight)) return { x: x2, y: top, z: z2 };
    return { x, y: top, z };
  }
  return null;
}

function approach(v: number, target: number, maxDelta: number): number {
  return v < target ? Math.min(target, v + maxDelta) : Math.max(target, v - maxDelta);
}

/** Advances the player by one step of `dt` seconds. */
export function stepMove(s: MoveState, inp: MoveInput, dt: number): void {
  // Pulling up onto a ledge or off the top of a ladder: a short scripted move, no control.
  if (s.mantle) {
    const m = s.mantle;
    m.t += dt / M.mantleTime;
    const k = Math.min(1, m.t);
    const up = Math.min(1, k * 1.6); // rise first, then forward
    s.x = m.fx + (m.tx - m.fx) * k;
    s.z = m.fz + (m.tz - m.fz) * k;
    s.y = m.fy + (m.ty - m.fy) * up;
    s.vx = s.vy = s.vz = 0;
    if (k >= 1) {
      s.mantle = null;
      s.ground = true;
    }
    return;
  }

  // Crouch, and stand up again only where there is head room.
  if (inp.crouch) s.crouch = true;
  else if (s.crouch && fits(s.x, s.z, s.y, M.standHeight)) s.crouch = false;

  // Ladders: walk into one to climb it.
  const ladder = ladderNear(s);
  const b = basis(inp.yaw);
  const facing = ladder ? -(b.fx * ladder.nx + b.fz * ladder.nz) : 0; // 1 = looking straight at it
  if (ladder && (s.ladder === ladder.id || (inp.mz > 0 && facing > 0.4))) {
    if (inp.jump) {
      // let go and push away from the wall
      s.ladder = null;
      s.vx = ladder.nx * 3;
      s.vz = ladder.nz * 3;
      s.vy = 2;
      s.ground = false;
    } else {
      s.ladder = ladder.id;
      s.crouch = false;
      s.vx = s.vz = 0;
      s.vy = inp.mz * M.ladder * (facing >= 0 ? 1 : -1);
      s.y = Math.max(0, s.y + s.vy * dt);
      // snap onto the ladder line
      const out = (s.x - ladder.x) * ladder.nx + (s.z - ladder.z) * ladder.nz;
      const want = M.radius + 0.05;
      s.x += ladder.nx * (want - out);
      s.z += ladder.nz * (want - out);
      if (s.y >= ladder.top - 0.05 && inp.mz > 0) {
        s.ladder = null;
        s.mantle = { t: 0, fx: s.x, fy: s.y, fz: s.z, tx: ladder.x - ladder.nx * 0.7, ty: ladder.top, tz: ladder.z - ladder.nz * 0.7 };
      } else if (s.y <= 0.01 && inp.mz < 0) {
        s.ladder = null;
        s.ground = true;
      }
      return;
    }
  } else s.ladder = null;

  // Pull up onto a ledge: jump held while moving into it.
  if (inp.jump && inp.mz > 0 && (s.ground || s.vy < 3)) {
    const ledge = ledgeAhead(s, inp.yaw);
    if (ledge && ledge.y - s.y > (s.ground ? 1.05 : M.step)) {
      s.mantle = { t: 0, fx: s.x, fy: s.y, fz: s.z, tx: ledge.x, ty: ledge.y, tz: ledge.z };
      s.crouch = false;
      s.ground = false;
      return;
    }
  }

  // Walking.
  const speed = s.crouch || inp.slow ? M.crouch : inp.scoped ? M.scoped : inp.sprint && inp.mz > 0 ? M.sprint : M.walk;
  let wx = b.fx * inp.mz + b.rx * inp.mx;
  let wz = b.fz * inp.mz + b.rz * inp.mx;
  const len = Math.hypot(wx, wz);
  if (len > 1) {
    wx /= len;
    wz /= len;
  }
  const accel = (s.ground ? M.groundAccel : M.airAccel) * dt;
  s.vx = approach(s.vx, wx * speed, accel);
  s.vz = approach(s.vz, wz * speed, accel);

  if (s.ground && inp.jump && !s.crouch) {
    s.vy = M.jumpSpeed;
    s.ground = false;
  }

  // Move sideways, then fall.
  const p = { x: s.x + s.vx * dt, z: s.z + s.vz * dt };
  const h = heightOf(s);
  pushOut(p, s.y, h);
  s.x = p.x;
  s.z = p.z;

  if (!s.ground) s.vy -= M.gravity * dt;
  let y = s.y + s.vy * dt;
  if (s.vy > 0) {
    const ceil = ceilingAt(s.x, s.z, s.y + h);
    if (y + h > ceil) {
      y = ceil - h;
      s.vy = 0;
    }
  }
  const floor = floorAt(s.x, s.z, Math.max(s.y, y));
  if (y <= floor) {
    y = floor;
    s.vy = 0;
    s.ground = true;
  } else if (s.ground && s.vy <= 0 && y - floor <= M.step) {
    y = floor; // walk down small steps without hopping
  } else {
    s.ground = false;
  }
  s.y = y;
}

/** Copies a movement state (for prediction and lag compensation). */
export function cloneMove(s: MoveState): MoveState {
  return { ...s, mantle: s.mantle ? { ...s.mantle } : null };
}
