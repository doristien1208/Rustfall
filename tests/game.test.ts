import { describe, expect, it } from 'vitest';
import { RULES, TICK_HZ } from '../shared/constants';
import { Game, simulateInput, type Player, type PlayerInput } from '../shared/sim/game';
import { newMoveState } from '../shared/sim/move';
import { headOf } from '../shared/sim/hitbox';
import { damageOf, newWeapons } from '../shared/sim/weapons';

/** Runs the game; like real clients, every live player sends an (idle) input each tick. */
const seconds = (g: Game, s: number) => {
  for (let i = 0; i < Math.round(s * TICK_HZ); i++) {
    for (const p of g.players.values()) if (p.phase === 'alive' && p.inputs.length === 0) g.queueInput(p, input(p));
    g.step();
  }
};

/** Drops a player at (x, z) and waits until they have landed and the landing shield is over. */
function land(g: Game, p: Player, x: number, z: number): void {
  expect(g.requestDrop(p, x, z)).toBe(true);
  seconds(g, RULES.drop.duration + RULES.drop.landingShield + 0.1);
  expect(p.phase).toBe('alive');
}

let seq = 0;
const input = (p: Player, extra: Partial<PlayerInput> = {}): PlayerInput => ({
  seq: ++seq,
  mx: 0,
  mz: 0,
  yaw: p.yaw,
  pitch: p.pitch,
  jump: false,
  crouch: false,
  sprint: false,
  scope: false,
  breath: false,
  reload: false,
  ...extra,
});

/** Aims p at target's head and fires one shot with no spread. */
function shootAt(g: Game, p: Player, target: Player, aim: 'head' | 'torso' = 'head', extra: Partial<PlayerInput> = {}): void {
  const eye = { x: p.move.x, y: p.move.y + RULES.move.standEye, z: p.move.z };
  const h = aim === 'head' ? headOf({ ...target.move, yaw: target.yaw }) : { x: target.move.x, y: target.move.y + 1.2, z: target.move.z };
  const d = { x: h.x - eye.x, y: h.y - eye.y, z: h.z - eye.z };
  const len = Math.hypot(d.x, d.y, d.z);
  const yaw = Math.atan2(-d.x, -d.z);
  const pitch = Math.asin(d.y / len);
  p.yaw = yaw;
  p.pitch = pitch;
  g.queueInput(p, input(p, { yaw, pitch, fire: { x: d.x / len, y: d.y / len, z: d.z / len, rt: g.tick }, ...extra }));
}

describe('air drop', () => {
  it('takes 3 seconds and lands on open ground with a short shield', () => {
    const g = new Game();
    const p = g.addPlayer('甲');
    expect(g.requestDrop(p, -64, -23.5)).toBe(true);
    expect(g.requestDrop(p, 0, 0)).toBe(false); // the point cannot change
    seconds(g, 1);
    expect(p.phase).toBe('dropping');
    expect(p.move.y).toBeGreaterThan(0);
    seconds(g, RULES.drop.duration - 1 + 0.1);
    expect(p.phase).toBe('alive');
    expect(p.move.y).toBe(0);
    expect(g.invulnerable(p)).toBe(true);
    seconds(g, RULES.drop.landingShield);
    expect(g.invulnerable(p)).toBe(false);
  });

  it('moves a drop aimed at a building to the nearest open ground', () => {
    const g = new Game();
    const spot = g.landingSpot(-68, 61); // middle of the hotel
    expect(Math.abs(spot.z - 61) > 7 || Math.abs(spot.x + 68) > 31).toBe(true);
  });
});

describe('shooting', () => {
  it('pistol: head shots kill at close range (three at 150 health) and score by zone', () => {
    const g = new Game();
    const a = g.addPlayer('甲');
    const b = g.addPlayer('乙');
    land(g, a, -64, -23.5);
    land(g, b, -60, -23.5);
    expect(damageOf('pistol', 'head', 4)).toBe(52);
    const n = Math.ceil(RULES.hp / 52);
    expect(n).toBe(3);
    for (let i = 0; i < n; i++) {
      shootAt(g, a, b);
      seconds(g, RULES.weapons.pistol.interval + 0.02);
    }
    expect(b.phase).toBe('dead');
    const s = RULES.score;
    expect(a.stats.score).toBe(n * s.hit.head + s.killPlayer + s.headshotBonus);
    expect(a.stats.kills).toBe(1);
    expect(a.stats.headshots).toBe(1);
    expect(b.stats.deaths).toBe(1);
    expect(a.weapons.ammo.pistol).toBe(RULES.weapons.pistol.magazine - n);
  });

  it('cannot fire faster than the weapon allows', () => {
    const g = new Game();
    const a = g.addPlayer('甲');
    const b = g.addPlayer('乙');
    land(g, a, -64, -23.5);
    land(g, b, -60, -23.5);
    shootAt(g, a, b, 'torso');
    shootAt(g, a, b, 'torso'); // the next step: still cooling down, ignored
    g.step();
    g.step();
    expect(RULES.hp - b.hp).toBeLessThanOrEqual(RULES.weapons.pistol.damage);
    expect(b.hp).toBeLessThan(RULES.hp);
  });

  it('fires while sprinting, with a wide spread', () => {
    const move = newMoveState(-100, 0, -23.5);
    const w = newWeapons();
    const run = (extra: Partial<PlayerInput>) => simulateInput(move, w, { seq: 0, mx: 0, mz: 1, yaw: -Math.PI / 2, pitch: 0, jump: false, crouch: false, sprint: true, scope: false, breath: false, reload: false, ...extra });
    for (let i = 0; i < TICK_HZ; i++) run({}); // up to sprint speed along the avenue (east)
    const shot = run({ fire: { x: 1, y: 0, z: 0, rt: 0 } });
    expect(shot.fired).toBe(true);
    const P = RULES.weapons.pistol;
    expect(shot.spread).toBeCloseTo(P.spread + P.spreadSprint);
    // walking: the smaller moving spread
    for (let i = 0; i < TICK_HZ; i++) run({ sprint: false });
    expect(run({ sprint: false }).spread).toBeCloseTo(P.spread + P.spreadMove + w.bloom, 1);
  });

  it('walls stop shots', () => {
    const g = new Game();
    const a = g.addPlayer('甲');
    const b = g.addPlayer('乙');
    land(g, a, -76, -60); // north of block-1b (x -84..-68, z -56..-40)
    land(g, b, -76, -36); // south of it
    shootAt(g, a, b, 'torso');
    seconds(g, 0.1);
    expect(b.hp).toBe(RULES.hp);
  });

  it('sniper: the bullet takes time and drops; one head shot kills', () => {
    const g = new Game();
    const a = g.addPlayer('甲');
    const b = g.addPlayer('乙');
    land(g, a, 3.5, 40); // rail yard, open lane between two tracks
    land(g, b, 3.5, -15);
    a.weapons.cur = 'sniper';
    // over 55 m the bullet drops about 5 cm: aim that much higher
    const eye = { x: a.move.x, y: a.move.y + RULES.move.standEye, z: a.move.z };
    const h = headOf({ ...b.move, yaw: b.yaw });
    const dist = Math.hypot(h.x - eye.x, h.z - eye.z);
    const t = dist / RULES.weapons.sniper.muzzleSpeed;
    const lift = 0.5 * RULES.weapons.sniper.gravity * t * t;
    const d = { x: h.x - eye.x, y: h.y + lift - eye.y, z: h.z - eye.z };
    const len = Math.hypot(d.x, d.y, d.z);
    const yaw = Math.atan2(-d.x, -d.z);
    const pitch = Math.asin(d.y / len);
    a.yaw = yaw;
    a.pitch = pitch;
    g.queueInput(a, input(a, { yaw, pitch, scope: true, fire: { x: d.x / len, y: d.y / len, z: d.z / len, rt: g.tick } }));
    g.step();
    expect(b.phase).toBe('alive'); // still in flight
    seconds(g, 0.3);
    expect(b.phase).toBe('dead');
    expect(a.stats.headshots).toBe(1);
  });

  it('lag compensation hits where the shooter saw the target', () => {
    const g = new Game();
    const a = g.addPlayer('甲');
    const b = g.addPlayer('乙');
    land(g, a, -64, -23.5);
    land(g, b, -56, -23.5);
    const seen = g.tick;
    const eye = { x: a.move.x, y: a.move.y + RULES.move.standEye, z: a.move.z };
    const target = { x: b.move.x, y: b.move.y + 1.2, z: b.move.z };
    // b walks out of the way for a few ticks before the shot arrives
    for (let i = 0; i < 6; i++) {
      g.queueInput(b, input(b, { mx: 0, mz: 1, yaw: 0 }));
      g.step();
    }
    const d = { x: target.x - eye.x, y: target.y - eye.y, z: target.z - eye.z };
    const len = Math.hypot(d.x, d.y, d.z);
    a.yaw = Math.atan2(-d.x, -d.z);
    a.pitch = Math.asin(d.y / len);
    g.queueInput(a, input(a, { yaw: a.yaw, pitch: a.pitch, fire: { x: d.x / len, y: d.y / len, z: d.z / len, rt: seen } }));
    g.step();
    expect(b.hp).toBeLessThan(RULES.hp);
  });

  it('dead players wait 6 s before they can drop again', () => {
    const g = new Game();
    const a = g.addPlayer('甲');
    const b = g.addPlayer('乙');
    land(g, a, -64, -23.5);
    land(g, b, -60, -23.5);
    b.hp = 1;
    shootAt(g, a, b, 'torso');
    g.step();
    expect(b.phase).toBe('dead');
    expect(g.requestDrop(b, 0, 0)).toBe(false);
    seconds(g, RULES.respawnDelay);
    expect(g.requestDrop(b, 0, 0)).toBe(true);
    seconds(g, RULES.drop.duration + 0.1);
    expect(b.hp).toBe(RULES.hp);
  });
});
