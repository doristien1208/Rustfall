// Explosives and health packs (企劃 七): three hits set an explosive off, the blast hurts less farther
// away, neighbours go off in a chain, the fire burns for 8 s and the kills go to
// whoever fired the third shot; health packs are picked up (cabinets take 0.6 s), carried one at a
// time, used in 1 s for 15 HP, and dropped where their carrier dies.

import { describe, expect, it } from 'vitest';
import { RULES, TICK_HZ } from '../shared/constants';
import { EXPLOSIVES, PACK_SPOTS } from '../shared/map/items';
import { INTERIORS } from '../shared/map/layout';
import { Game, type GameEvent, type Player, type PlayerInput } from '../shared/sim/game';
import { freeAt } from '../shared/sim/nav';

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

function land(g: Game, p: Player, x: number, z: number): void {
  expect(g.requestDrop(p, x, z)).toBe(true);
  run(g, RULES.drop.duration + RULES.drop.landingShield + 0.1);
  expect(p.phase).toBe('alive');
}

const events: GameEvent[] = [];
function run(g: Game, s: number, each?: () => void): void {
  for (let i = 0; i < Math.round(s * TICK_HZ); i++) {
    each?.();
    for (const p of g.players.values()) if (p.phase === 'alive' && p.inputs.length === 0) g.queueInput(p, input(p));
    g.step();
    events.push(...g.drainEvents());
  }
}

/** Fires one pistol shot from p at a point. */
function shootAtPoint(g: Game, p: Player, t: { x: number; y: number; z: number }): void {
  const eye = { x: p.move.x, y: p.move.y + RULES.move.standEye, z: p.move.z };
  const d = { x: t.x - eye.x, y: t.y - eye.y, z: t.z - eye.z };
  const len = Math.hypot(d.x, d.y, d.z);
  p.yaw = Math.atan2(-d.x, -d.z);
  p.pitch = Math.asin(d.y / len);
  g.queueInput(p, input(p, { yaw: p.yaw, pitch: p.pitch, fire: { x: d.x / len, y: d.y / len, z: d.z / len, rt: g.tick } }));
}

/** The first red barrel out in the open with a second one beside it (they come in pairs at even indices). */
const indoors = (e: { x: number; z: number }) => INTERIORS.some((r) => e.x > r.x0 && e.x < r.x1 && e.z > r.z0 && e.z < r.z1);
const pair = EXPLOSIVES.filter((e) => e.kind === 'barrel' && !indoors(e)).find((e, _, all) => all.some((o) => o !== e && Math.hypot(o.x - e.x, o.z - e.z) < 1.5))!;

describe('explosives', () => {
  it('the third hit sets one off: damage by distance, the fire, the chain, the kill to the shooter', () => {
    events.length = 0;
    const g = new Game();
    const a = g.addPlayer('甲');
    const b = g.addPlayer('乙');
    land(g, a, pair.x, pair.z + 12);
    land(g, b, pair.x + 2.5, pair.z);
    const hpBefore = b.hp;
    for (let k = 0; k < RULES.blastHits; k++) {
      shootAtPoint(g, a, { x: pair.x, y: pair.y, z: pair.z });
      run(g, 0.4);
    }
    const booms = events.filter((e) => e.e === 'explode');
    expect(booms.length).toBeGreaterThanOrEqual(2); // the pair: one set off, the other in the chain
    expect(events.filter((e) => e.e === 'boomhit').length).toBeGreaterThanOrEqual(3);
    expect(b.phase).toBe('dead');
    const kill = events.find((e) => e.e === 'kill' && e.to === b.id);
    expect(kill).toMatchObject({ by: a.id, w: 'blast' });
    expect(a.stats.kills).toBe(1);
    expect(hpBefore).toBe(RULES.hp);
    // the shell stays, nothing comes back, and the fire burns out after 8 s
    expect(g.itemsState().gone).toContain(pair.id);
    expect(g.burns.length).toBeGreaterThan(0);
    run(g, RULES.burn.seconds + 0.5);
    expect(g.burns.length).toBe(0);
    expect(g.explosiveAlive(pair.id)).toBe(false);
  });

  it('hurts less farther from the blast', () => {
    events.length = 0;
    const g = new Game();
    const a = g.addPlayer('甲');
    const near = g.addPlayer('近');
    const far = g.addPlayer('遠');
    // a lone barrel or gas bottle in the open
    const lone = EXPLOSIVES.find((e) => e.kind === 'barrel' && !EXPLOSIVES.some((o) => o !== e && Math.hypot(o.x - e.x, o.z - e.z) < 12) && freeAt(e.x + 2, e.z) && freeAt(e.x + 4.5, e.z) && freeAt(e.x - 10, e.z))!;
    expect(lone).toBeDefined();
    land(g, a, lone.x - 10, lone.z);
    land(g, near, lone.x + 2, lone.z);
    land(g, far, lone.x + 4.5, lone.z);
    expect(Math.hypot(far.move.x - lone.x, far.move.z - lone.z)).toBeLessThan(5);
    for (let k = 0; k < RULES.blastHits; k++) {
      shootAtPoint(g, a, { x: lone.x, y: lone.y, z: lone.z });
      run(g, 0.4);
    }
    const hit = (p: Player) => events.filter((e) => e.e === 'hit' && e.to === p.id).reduce((s, e) => s + (e.e === 'hit' ? e.dmg : 0), 0);
    expect(hit(near)).toBeGreaterThan(hit(far));
    expect(hit(far)).toBeGreaterThan(0);
  });
});

describe('health packs', () => {
  it('eight on the map, on open ground or in cabinets', () => {
    expect(PACK_SPOTS).toHaveLength(8);
    for (const s of PACK_SPOTS) if (!s.cabinet) expect(freeAt(s.x, s.z)).toBe(true);
  });

  it('picked up with the interact key, one at a time, used for 15 HP in 1 s without firing', () => {
    events.length = 0;
    const g = new Game();
    const a = g.addPlayer('甲');
    const ground = g.packs.find((k) => !k.cabinet)!;
    land(g, a, ground.x + 0.8, ground.z);
    a.hp = 50;
    g.queueInput(a, input(a, { interact: true }));
    run(g, 0.1);
    expect(a.weapons.packs).toBe(1);
    expect(g.packs.find((k) => k.id === ground.id)).toBeUndefined();
    // use: fire is refused while it lasts, health comes after a second
    g.queueInput(a, input(a, { use: true }));
    run(g, 0.2);
    expect(a.weapons.heal).toBeGreaterThan(0);
    shootAtPoint(g, a, { x: a.move.x, y: 1, z: a.move.z - 10 });
    run(g, 0.05);
    expect(events.some((e) => e.e === 'shot' && e.id === a.id)).toBe(false);
    run(g, 1);
    expect(a.hp).toBe(50 + RULES.pack.heal);
    expect(a.weapons.packs).toBe(0);
  });

  it('a cabinet takes 0.6 s of holding the key, and the carried pack drops where its owner dies', () => {
    events.length = 0;
    const g = new Game();
    const a = g.addPlayer('甲');
    const cab = g.packs.find((k) => k.cabinet)!;
    land(g, a, cab.x, cab.z + 1.2);
    let held = 0;
    run(g, 0.4, () => {
      held++;
      g.queueInput(a, input(a, { interact: true }));
    });
    expect(a.weapons.packs).toBe(0);
    run(g, 0.4, () => g.queueInput(a, input(a, { interact: true })));
    expect(a.weapons.packs).toBe(1);
    expect(held).toBeGreaterThan(0);
    // dies: the pack lies where it fell
    a.hp = 1;
    const b = g.addPlayer('乙');
    land(g, b, cab.x, cab.z + 6);
    shootAtPoint(g, b, { x: a.move.x, y: a.move.y + 1.2, z: a.move.z });
    run(g, 0.2);
    expect(a.phase).toBe('dead');
    const dropped = g.packs.find((k) => !k.cabinet && Math.hypot(k.x - a.move.x, k.z - a.move.z) < 0.01);
    expect(dropped).toBeDefined();
  });
});
