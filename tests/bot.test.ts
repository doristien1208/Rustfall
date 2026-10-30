// Computer enemies (企劃 五): navigation, spawning, and the acceptance numbers for their aim —
// at 30 m against a target strafing sideways at most 25 % hits and 8 % head shots, and on average
// at least 3 s from spotting a standing, full-health player to killing them.

import { describe, expect, it } from 'vitest';
import { RULES, TICK_HZ } from '../shared/constants';
import { BotDirector } from '../shared/sim/bot';
import { sightClear } from '../shared/sim/collide';
import { Game, type Player, type PlayerInput } from '../shared/sim/game';
import { findPath, freeAt, walkable } from '../shared/sim/nav';

let seq = 0;
const idle = (p: Player, extra: Partial<PlayerInput> = {}): PlayerInput => ({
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

/** A human standing at (x, z), landed and past the landing shield. */
function human(g: Game, x: number, z: number): Player {
  const p = g.addPlayer('靶');
  g.requestDrop(p, x, z);
  for (let i = 0; i < (RULES.drop.duration + RULES.drop.landingShield + 0.1) * TICK_HZ; i++) g.step();
  expect(p.phase).toBe('alive');
  return p;
}

describe('navigation', () => {
  it('finds a walkable way across the map and through the hall doors', () => {
    const path = findPath({ x: -64, z: -23.5 }, { x: 60, z: -10 })!;
    expect(path).not.toBeNull();
    let at = { x: -64, z: -23.5 };
    for (const p of path) {
      expect(walkable(at, p)).toBe(true);
      at = p;
    }
    expect(Math.hypot(at.x - 60, at.z + 10)).toBeLessThan(1.5);
  });

  it('keeps out of buildings and the stairwells', () => {
    expect(freeAt(-100, -48)).toBe(false); // inside block-1a
    expect(freeAt(-22, 38)).toBe(false); // the west stairwell
    expect(freeAt(-64, -23.5)).toBe(true); // the avenue
  });
});

describe('computer enemies', () => {
  it('spawn far from players and out of their sight, and come back 10 s after dying', () => {
    const g = new Game();
    const h = human(g, -64, -23.5);
    const d = new BotDirector(g, { count: 10, seed: 3 });
    d.update();
    g.step();
    const eye = { x: h.move.x, y: 1.62, z: h.move.z };
    for (const b of d.brains) {
      expect(b.p.phase).toBe('alive');
      expect(Math.hypot(b.p.move.x - h.move.x, b.p.move.z - h.move.z)).toBeGreaterThanOrEqual(RULES.bots.spawnAway);
      expect(sightClear(eye, { x: b.p.move.x, y: 1.6, z: b.p.move.z })).toBe(false);
    }
    const b = d.brains[0]!;
    b.p.hp = 0;
    b.p.phase = 'dead';
    for (let i = 0; i < (RULES.bots.respawn - 0.5) * TICK_HZ; i++) {
      d.update();
      g.step();
    }
    expect(b.p.phase).toBe('dead');
    for (let i = 0; i < 1 * TICK_HZ; i++) {
      d.update();
      g.step();
    }
    expect(b.p.phase).toBe('alive');
  });

  it('at 30 m against a strafing target: at most 25 % hits and 8 % head shots', () => {
    const g = new Game();
    const t = human(g, -50, -19);
    const d = new BotDirector(g, { count: 1, seed: 7, stationary: true });
    const bot = d.brains[0]!;
    g.spawnAt(bot.p, -80, -19, -Math.PI / 2); // 30 m west, facing east
    let hits = 0;
    let heads = 0;
    let shots = 0;
    for (let i = 0; i < 90 * TICK_HZ; i++) {
      // strafe north and south along the avenue, turning every 1.2 s
      const dir = Math.floor(i / (1.2 * TICK_HZ)) % 2 ? 1 : -1;
      g.queueInput(t, idle(t, { yaw: Math.PI / 2, mx: dir }));
      t.hp = RULES.hp; // keep the target up
      d.update();
      g.step();
      for (const e of g.drainEvents()) {
        if (e.e === 'shot' && e.id === bot.p.id) shots++;
        if (e.e === 'hit' && e.by === bot.p.id) {
          hits++;
          if (e.zone === 'head') heads++;
        }
      }
    }
    console.log(`30 m strafing: ${shots} shots, ${hits} hits (${((hits / shots) * 100).toFixed(1)} %), ${heads} head (${((heads / shots) * 100).toFixed(1)} %)`);
    expect(shots).toBeGreaterThan(30);
    expect(hits / shots).toBeLessThanOrEqual(0.25);
    expect(heads / shots).toBeLessThanOrEqual(0.08);
  });

  it('takes on average at least 3 s from spotting a standing player to killing them', () => {
    const times: number[] = [];
    // along the north side of the avenue, clear of cars and barriers
    for (const [k, dist] of [12, 18, 24, 20, 15, 45, 60, 25, 10, 35].entries()) {
      const g = new Game();
      const t = human(g, -45, -19);
      const d = new BotDirector(g, { count: 1, seed: 100 + k, stationary: true });
      const bot = d.brains[0]!;
      g.spawnAt(bot.p, -45 - dist, -19, -Math.PI / 2);
      let spotted = -1;
      let killed = -1;
      for (let i = 0; i < 60 * TICK_HZ && killed < 0; i++) {
        g.queueInput(t, idle(t));
        d.update();
        g.step();
        if (spotted < 0 && bot.target === t) spotted = g.tick;
        for (const e of g.drainEvents()) if (e.e === 'kill' && e.to === t.id) killed = g.tick;
      }
      expect(spotted).toBeGreaterThan(0);
      expect(killed).toBeGreaterThan(0);
      times.push((killed - spotted) / TICK_HZ);
    }
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    console.log(`spot to kill: ${times.map((x) => x.toFixed(1)).join(' ')} s, average ${avg.toFixed(2)} s`);
    expect(avg).toBeGreaterThanOrEqual(3);
  });

  it('ten bots cost little per tick', () => {
    const g = new Game();
    const hs = [human(g, -64, -23.5), human(g, 0, 40), human(g, 60, -10), human(g, -70, 80)];
    const d = new BotDirector(g, { count: 10, seed: 11 });
    const t0 = performance.now();
    const n = 60 * TICK_HZ;
    for (let i = 0; i < n; i++) {
      for (const h of hs) if (h.phase === 'alive') g.queueInput(h, idle(h, { mz: 1, yaw: (i / 200) % 6 }));
      d.update();
      g.step();
      g.drainEvents();
    }
    const per = (performance.now() - t0) / n;
    console.log(`10 bots + 4 players: ${per.toFixed(3)} ms per tick`);
    expect(per).toBeLessThan(2);
  });
});

describe('paths and fires', () => {
  it('a path goes round a fire in the way', () => {
    const a = { x: -100, z: -23.5 };
    const b = { x: -60, z: -23.5 };
    // the search keeps 1 m clear of the flames (as the bots ask); the walk must not touch them
    const fire = { x: -80, z: -23.5, r: 4 };
    const inFire = (x: number, z: number) => Math.hypot(x - fire.x, z - fire.z) <= fire.r;
    const path = findPath(a, b, 30000, (x, z) => Math.hypot(x - fire.x, z - fire.z) <= fire.r + 1)!;
    expect(path).not.toBeNull();
    let at = a;
    for (const p of path) {
      const n = Math.ceil(Math.hypot(p.x - at.x, p.z - at.z) / 0.25);
      for (let i = 0; i <= n; i++) expect(inFire(at.x + ((p.x - at.x) * i) / n, at.z + ((p.z - at.z) * i) / n)).toBe(false);
      at = p;
    }
  });
});
