// Explosives and health packs (企劃 七): three hits set an explosive off, the blast hurts less farther
// away, neighbours go off in a chain, the fire burns for 8 s and the kills go to
// whoever fired the third shot; health packs are picked up (cabinets take 0.6 s), carried one at a
// time, used in 1 s for 15 HP, and dropped where their carrier dies.

import { describe, expect, it } from 'vitest';
import { RULES, TICK_HZ } from '../shared/constants';
import { DROP_POINTS, EXPLOSIVES, GEAR_SPOTS, PACK_SPOTS } from '../shared/map/items';
import { INTERIORS } from '../shared/map/layout';
import { fits, floorAt } from '../shared/sim/collide';
import { newMoveState } from '../shared/sim/move';
import { DROP_NUDGE, Game, landingSpot, maxHp, type GameEvent, type Player, type PlayerInput } from '../shared/sim/game';
import { damageOf } from '../shared/sim/weapons';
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
    // beside the pair and behind it from a, in the open to both blasts: together they take 150 health
    land(g, b, pair.x + 0.35, pair.z - 1.6);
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

/** Lands a player anywhere in the open, then puts them at (x, y, z) (cabinets and gear are indoors, drops are not). */
function place(g: Game, p: Player, x: number, y: number, z: number): void {
  land(g, p, x, z);
  p.move = newMoveState(x, y, z);
}

/** Holds the interact key for `s` seconds. */
const hold = (g: Game, p: Player, s: number) => run(g, s, () => g.queueInput(p, input(p, { interact: true })));

describe('health packs', () => {
  it('eight on the map, on open ground or in cabinets', () => {
    expect(PACK_SPOTS).toHaveLength(8);
    for (const s of PACK_SPOTS) if (!s.cabinet) expect(freeAt(s.x, s.z)).toBe(true);
  });

  it('picked up with the interact key, used for 15 HP in 1 s without firing', () => {
    events.length = 0;
    const g = new Game();
    const a = g.addPlayer('甲');
    const ground = g.items.find((k) => k.kind === 'pack' && !k.cabinet)!;
    land(g, a, ground.x + 0.8, ground.z);
    a.hp = 50;
    g.queueInput(a, input(a, { interact: true }));
    run(g, 0.1);
    expect(a.weapons.items).toEqual(['pack']);
    expect(g.items.find((k) => k.id === ground.id)).toBeUndefined();
    // use: fire is refused while it lasts, health comes after a second
    g.queueInput(a, input(a, { use: true }));
    run(g, 0.2);
    expect(a.weapons.heal).toBeGreaterThan(0);
    shootAtPoint(g, a, { x: a.move.x, y: 1, z: a.move.z - 10 });
    run(g, 0.05);
    expect(events.some((e) => e.e === 'shot' && e.id === a.id)).toBe(false);
    run(g, 1);
    expect(a.hp).toBe(50 + RULES.pack.heal);
    expect(a.weapons.items).toEqual([]);
  });

  it('a cabinet takes 0.6 s of holding the key, and what its owner carried drops where they die', () => {
    events.length = 0;
    const g = new Game();
    const a = g.addPlayer('甲');
    const cab = g.items.find((k) => k.cabinet && k.y < 1 && k.x > 90)!; // in the hall
    place(g, a, cab.x, 0, cab.z + 1.2);
    hold(g, a, 0.4);
    expect(a.weapons.items).toEqual([]);
    hold(g, a, 0.4);
    expect(a.weapons.items).toEqual(['pack']);
    // dies: the pack lies where it fell
    a.hp = 1;
    const b = g.addPlayer('乙');
    place(g, b, cab.x - 6, 0, cab.z + 1.2); // west of it, clear of the stairs
    shootAtPoint(g, b, { x: a.move.x, y: a.move.y + 1.2, z: a.move.z });
    run(g, 0.2);
    expect(a.phase).toBe('dead');
    expect(a.weapons.items).toEqual([]);
    expect(g.items.some((k) => k.kind === 'pack' && !k.cabinet && Math.hypot(k.x - a.move.x, k.z - a.move.z) < 0.01)).toBe(true);
  });
});

describe('items: two slots, shields, vests', () => {
  it('two slots: a third item is left lying; the slot input picks which one Q uses', () => {
    const g = new Game();
    const a = g.addPlayer('甲');
    const ground = g.items.find((k) => k.kind === 'pack' && !k.cabinet)!;
    land(g, a, ground.x + 0.8, ground.z);
    a.weapons.items = ['pack', 'shield'];
    g.queueInput(a, input(a, { interact: true }));
    run(g, 0.1);
    expect(a.weapons.items).toEqual(['pack', 'shield']);
    expect(g.items.some((k) => k.id === ground.id)).toBe(true);
    // the second slot, then Q: the shield goes on (full health: the pack would have been refused)
    g.queueInput(a, input(a, { slot: 1 }));
    g.queueInput(a, input(a, { use: true }));
    run(g, 0.1);
    expect(a.guard).toBe(RULES.shield.hits);
    expect(a.weapons.items).toEqual(['pack']);
    expect(a.weapons.sel).toBe(0);
    // a pack on full health is not wasted
    g.queueInput(a, input(a, { use: true }));
    run(g, 0.1);
    expect(a.weapons.items).toEqual(['pack']);
  });

  it('a shield stops the next five bullets; the sixth hurts; fire is not stopped', () => {
    events.length = 0;
    const g = new Game();
    const a = g.addPlayer('甲');
    const b = g.addPlayer('乙');
    land(g, a, -64, -19);
    land(g, b, -72, -19);
    a.guard = RULES.shield.hits;
    for (let k = 0; k < RULES.shield.hits; k++) {
      shootAtPoint(g, b, { x: a.move.x, y: a.move.y + 1.2, z: a.move.z });
      run(g, 0.3);
    }
    expect(events.filter((e) => e.e === 'guard' && e.id === a.id)).toHaveLength(RULES.shield.hits);
    expect(a.guard).toBe(0);
    expect(a.hp).toBe(RULES.hp);
    shootAtPoint(g, b, { x: a.move.x, y: a.move.y + 1.2, z: a.move.z });
    run(g, 0.3);
    expect(a.hp).toBeLessThan(RULES.hp);
    // a fresh shield does not keep out the fire at its feet
    a.hp = RULES.hp;
    a.guard = RULES.shield.hits;
    g.burns.push({ x: a.move.x, z: a.move.z, r: 2, until: g.tick + 2 * TICK_HZ, by: b.id });
    run(g, 1.1);
    expect(a.hp).toBeLessThan(RULES.hp);
    expect(a.guard).toBe(RULES.shield.hits);
  });

  it('a vest adds 20 to the most health (a sniper head shot still kills), falls where its wearer dies, and its spot fills again', () => {
    expect(damageOf('sniper', 'head', 100)).toBeGreaterThanOrEqual(maxHp({ bot: false, vest: true }));
    const g = new Game();
    const a = g.addPlayer('甲');
    const spot = GEAR_SPOTS.findIndex((s) => s.kind === 'vest');
    const s = GEAR_SPOTS[spot]!;
    place(g, a, s.x, s.y, s.z + 0.8);
    a.hp = 90;
    g.queueInput(a, input(a, { interact: true }));
    run(g, 0.1);
    expect(a.vest).toBe(true);
    expect(a.hp).toBe(90 + RULES.vest.hp);
    // a pack heals up to the new most
    a.hp = RULES.hp + RULES.vest.hp - 5;
    a.weapons.items = ['pack'];
    g.queueInput(a, input(a, { use: true }));
    run(g, 1.2);
    expect(a.hp).toBe(RULES.hp + RULES.vest.hp);
    // dies (in a fire out on the avenue): the vest lies there; the spot is empty until 90 s have passed
    a.move = newMoveState(-64, 0, -23.5);
    a.hp = 1;
    g.burns.push({ x: a.move.x, z: a.move.z, r: 2, until: g.tick + 2 * TICK_HZ, by: a.id });
    run(g, 1);
    expect(a.phase).toBe('dead');
    expect(a.vest).toBe(false);
    expect(g.items.some((k) => k.kind === 'vest' && Math.hypot(k.x - a.move.x, k.z - a.move.z) < 0.01)).toBe(true);
    const atSpot = () => g.items.some((k) => k.kind === 'vest' && k.x === s.x && k.z === s.z);
    expect(atSpot()).toBe(false);
    run(g, RULES.gearRespawn - 2);
    expect(atSpot()).toBe(false);
    run(g, 3);
    expect(atSpot()).toBe(true);
  });

  it('with fewer than half the packs left, one supply crate falls on a drop point, opens once landed and spills its contents', () => {
    events.length = 0;
    const g = new Game();
    const a = g.addPlayer('甲');
    // five packs taken: three left
    let gone = 0;
    g.items = g.items.filter((k) => k.kind !== 'pack' || ++gone > 5);
    expect(g.items.filter((k) => k.kind === 'pack')).toHaveLength(3);
    run(g, 1.1);
    const crates = () => g.items.filter((k) => k.kind === 'crate');
    expect(crates()).toHaveLength(1);
    const c = crates()[0]!;
    expect(DROP_POINTS.some((p) => p.x === c.x && p.z === c.z)).toBe(true);
    expect(c.land! - g.tick).toBeGreaterThan((RULES.supply.fall - 1.2) * TICK_HZ);
    // still falling: holding the key does nothing
    place(g, a, c.x + 1, 0, c.z);
    hold(g, a, RULES.supply.open + 0.2);
    expect(crates()).toHaveLength(1);
    // landed: a second of holding opens it (and letting go then leaves what spilled lying)
    run(g, RULES.supply.fall);
    run(g, RULES.supply.open + 0.5, () => {
      if (crates().length) g.queueInput(a, input(a, { interact: true }));
    });
    expect(crates()).toHaveLength(0);
    const spilled = g.items.filter((k) => Math.hypot(k.x - c.x, k.z - c.z) < 1);
    const packs = spilled.filter((k) => k.kind === 'pack').length;
    expect(packs).toBeGreaterThanOrEqual(RULES.supply.packs[0]);
    expect(packs).toBeLessThanOrEqual(RULES.supply.packs[1]);
    expect(spilled.filter((k) => k.kind === 'shield' || k.kind === 'vest')).toHaveLength(1);
    // only ever one crate at a time: none came while it waited
    expect(events.filter((e) => e.e === 'item' && e.kind === 'crate' && !e.taken)).toHaveLength(1);
  });

  it('a supply crate also comes on time: first after the room opens, then a while after the last was opened', () => {
    const S = RULES.supply;
    const g = new Game();
    const a = g.addPlayer('甲');
    const crates = () => g.items.filter((k) => k.kind === 'crate');
    // every pack still there: nothing until the first is due
    run(g, S.first - 2);
    expect(crates()).toHaveLength(0);
    run(g, 3);
    expect(crates()).toHaveLength(1);
    const c = crates()[0]!;
    run(g, S.fall + 0.2);
    place(g, a, c.x + 1, 0, c.z);
    run(g, S.open + 0.5, () => {
      if (crates().length) g.queueInput(a, input(a, { interact: true }));
    });
    expect(crates()).toHaveLength(0);
    // the spilled packs put the count back up: the next one waits for its time
    run(g, S.every - 2);
    expect(crates()).toHaveLength(0);
    run(g, 3);
    expect(crates()).toHaveLength(1);
  });

  it('a crate nobody opens goes once it has waited too long, and a new one falls on another drop point', () => {
    const S = RULES.supply;
    events.length = 0;
    const g = new Game();
    run(g, S.first + 1.1);
    const first = g.items.find((k) => k.kind === 'crate')!;
    expect(first).toBeDefined();
    run(g, S.fall + S.expire - 2);
    expect(g.items.filter((k) => k.kind === 'crate')).toEqual([first]);
    run(g, 3);
    const now = g.items.filter((k) => k.kind === 'crate');
    expect(now).toHaveLength(1);
    expect(now[0]!.id).not.toBe(first.id);
    expect(now[0]!.x !== first.x || now[0]!.z !== first.z).toBe(true);
    expect(DROP_POINTS.some((p) => p.x === now[0]!.x && p.z === now[0]!.z)).toBe(true);
    // the clients were told: the old one went, the new one is on its way
    expect(events.some((e) => e.e === 'item' && e.id === first.id && e.taken)).toBe(true);
  });

  it('drop points and gear spots are where they should be: crates under open sky, gear on a floor', () => {
    for (const p of DROP_POINTS) {
      expect(fits(p.x, p.z, 0, RULES.supply.height), `${p.x}, ${p.z}`).toBe(true);
      expect(freeAt(p.x, p.z), `${p.x}, ${p.z}`).toBe(true);
    }
    for (const s of GEAR_SPOTS) {
      expect(floorAt(s.x, s.z, s.y + 0.1), `${s.kind} ${s.x}, ${s.z}`).toBeCloseTo(s.y, 3);
      expect(fits(s.x, s.z, s.y, RULES.move.standHeight), `${s.kind} ${s.x}, ${s.z}`).toBe(true);
    }
  });
});

describe('air drops', () => {
  it('land only under open sky: never inside a building or under the hall roof', () => {
    const g = new Game();
    for (const [x, z] of [[74, 40], [-52, -48], [66, -40], [34, -64]] as const) {
      const s = g.landingSpot(x, z);
      expect(fits(s.x, s.z, 0, RULES.drop.height), `${x}, ${z}`).toBe(true);
    }
    // open ground stays as chosen
    expect(g.landingSpot(-64, -23.5)).toEqual({ x: -64, z: -23.5 });
  });

  it('a pick on a roof would move far (the drop map asks for another pick); one beside a wall only a little', () => {
    const moved = (x: number, z: number) => {
      const s = landingSpot(x, z);
      return Math.hypot(s.x - x, s.z - z);
    };
    // the office block, block-1b, the hall under a roof band
    for (const [x, z] of [[74, 40], [-76, -48], [66, -40]] as const) expect(moved(x, z), `${x}, ${z}`).toBeGreaterThan(DROP_NUDGE);
    // 20 cm off block-1b's south wall: a small nudge, taken without asking
    expect(moved(-76, -39.8)).toBeGreaterThan(0);
    expect(moved(-76, -39.8)).toBeLessThanOrEqual(DROP_NUDGE);
    expect(moved(-64, -23.5)).toBe(0);
  });
});
