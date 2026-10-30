// Computer enemies (企劃 五): navigation, spawning, and the acceptance numbers for their aim —
// at 30 m against a target strafing sideways at most 25 % hits and 8 % head shots, and on average
// at least 3 s from spotting a standing, full-health player to killing them.

import { describe, expect, it } from 'vitest';
import { RULES, TICK_HZ } from '../shared/constants';
import { BotDirector } from '../shared/sim/bot';
import { sightClear } from '../shared/sim/collide';
import { Game, type Player, type PlayerInput } from '../shared/sim/game';
import { lookDir } from '../shared/sim/move';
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
  it('have 100 health, players 150 (as the user asked, 2026-10-31)', () => {
    const g = new Game();
    const h = human(g, -64, -23.5);
    const d = new BotDirector(g, { count: 1, seed: 5 });
    d.update();
    g.step();
    expect(d.brains[0]!.p.phase).toBe('alive');
    expect(d.brains[0]!.p.hp).toBe(100);
    expect(h.hp).toBe(150);
    expect([RULES.bots.hp, RULES.hp]).toEqual([100, 150]);
  });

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
      // (two minutes: at 60 m the sniper needs three hits for a player's 150 health)
      for (let i = 0; i < 120 * TICK_HZ && killed < 0; i++) {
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

/** Steps the game with the bots hearing what happens, as the room does. */
function run(g: Game, d: BotDirector, seconds: number, each: (i: number) => void): void {
  for (let i = 0; i < seconds * TICK_HZ; i++) {
    each(i);
    d.update();
    g.step();
    d.hear(g.drainEvents());
  }
}

/** Kept up, a sniper shot into the air every 2 s: heard 150 m round, it hits nobody. */
function snipe(g: Game, h: Player, i: number): void {
  h.hp = RULES.hp;
  h.weapons.cur = 'sniper';
  h.weapons.ammo.sniper = RULES.weapons.sniper.magazine;
  const fire = i % (2 * TICK_HZ) === 0 ? { ...lookDir(h.yaw, 0.8), rt: g.tick } : undefined;
  g.queueInput(h, idle(h, { pitch: 0.8, fire }));
}

describe('sharing the players out', () => {
  it('a player sniping all the time draws at most the hunt cap; the factory bots stay away', () => {
    const g = new Game();
    const h = human(g, -64, -23.5);
    const d = new BotDirector(g, { count: 10, seed: 21 });
    const away = (b: (typeof d.brains)[number]) => Math.hypot(b.p.move.x - h.move.x, b.p.move.z - h.move.z);
    // bots that took the sniper on from within contact range may go over the cap; the rest may not
    const hunting = new Set<number>();
    const close = new Set<number>();
    let most = 0;
    let mostFar = 0;
    const came = new Set<number>();
    run(g, d, 90, (i) => {
      snipe(g, h, i);
      for (const b of d.brains) {
        const on = b.huntsFor(h.id);
        if (on && !hunting.has(b.p.id) && away(b) <= RULES.bots.hunt.contact + 1) close.add(b.p.id);
        if (!on) close.delete(b.p.id);
        if (on) hunting.add(b.p.id);
        else hunting.delete(b.p.id);
        if (away(b) < 40) came.add(b.p.id);
      }
      most = Math.max(most, hunting.size);
      mostFar = Math.max(mostFar, hunting.size - close.size);
    });
    const factory = d.brains.filter((b) => b.home.x0 >= 0);
    console.log(`one sniper: at most ${most} after them (${mostFar} taken on from beyond ${RULES.bots.hunt.contact} m), ${came.size} came within 40 m`);
    expect(mostFar).toBeLessThanOrEqual(RULES.bots.hunt.max);
    expect(factory.length).toBe(RULES.bots.home.factory);
    for (const b of factory) expect(came.has(b.p.id)).toBe(false);
  });

  it('a player who comes in later, away from the fight, gets bots of their own', () => {
    const g = new Game();
    const p1 = human(g, -64, -23.5);
    const d = new BotDirector(g, { count: 10, seed: 22 });
    run(g, d, 45, (i) => snipe(g, p1, i));
    const p2 = g.addPlayer('後到');
    expect(freeAt(45, 28)).toBe(true);
    g.requestDrop(p2, 45, 28);
    let fought = 0;
    run(g, d, 75, (i) => {
      snipe(g, p1, i);
      if (p2.phase !== 'alive') return;
      // walks up and down the open ground south of the hall, turning every 4 s
      p2.hp = RULES.hp;
      const east = Math.floor(i / (4 * TICK_HZ)) % 2 === 0;
      g.queueInput(p2, idle(p2, { yaw: east ? -Math.PI / 2 : Math.PI / 2, mz: 1 }));
      fought = Math.max(fought, d.brains.filter((b) => b.target === p2 && b.mode === 'engage').length);
    });
    console.log(`late joiner: ${fought} bots fought them at once; ${d.hunters(p1.id)} still after the first`);
    expect(fought).toBeGreaterThanOrEqual(2);
    expect(d.hunters(p1.id)).toBeLessThanOrEqual(RULES.bots.hunt.max);
  });

  it('a bot shot from behind while fighting someone turns to the new shooter', () => {
    const g = new Game();
    const p1 = human(g, -50, -19);
    const p2 = human(g, -105, -19);
    const d = new BotDirector(g, { count: 1, seed: 9, stationary: true });
    const bot = d.brains[0]!;
    g.spawnAt(bot.p, -80, -19, -Math.PI / 2); // between them, facing p1 30 m east; p2 is 25 m behind
    const toBot = { yaw: -Math.PI / 2, pitch: Math.atan2(1.2 - 1.62, 25) }; // east, at the chest
    run(g, d, 8, (i) => {
      p1.hp = p2.hp = RULES.hp;
      bot.p.hp = RULES.hp;
      g.queueInput(p1, idle(p1));
      // p2 starts shooting once the bot is busy with p1, twice a second
      const shoot = i > 3 * TICK_HZ && i % (TICK_HZ / 2) === 0;
      g.queueInput(p2, idle(p2, { ...toBot, fire: shoot ? { ...lookDir(toBot.yaw, toBot.pitch), rt: g.tick } : undefined }));
      if (i === 3 * TICK_HZ) expect(bot.target).toBe(p1);
    });
    expect(p2.stats.score).toBeGreaterThan(0); // some of p2's shots hit
    expect(bot.target).toBe(p2);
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
