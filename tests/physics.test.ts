// Light props (企劃 七): bodies push what they walk into, blasts throw props, bullets knock them and
// pass through cardboard but not through wood.

import { beforeAll, describe, expect, it } from 'vitest';
import { RULES, TICK_HZ } from '../shared/constants';
import { LIGHT_PROPS } from '../shared/map/items';
import { Game, type Player, type PlayerInput } from '../shared/sim/game';
import { freeAt } from '../shared/sim/nav';
import { Physics, physicsReady } from '../server/physics';

beforeAll(async () => {
  await physicsReady;
});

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

function setup(): { g: Game; phys: Physics } {
  const g = new Game();
  const phys = Physics.create()!;
  expect(phys).not.toBeNull();
  g.props = phys;
  return { g, phys };
}

function run(g: Game, s: number, each?: () => void): void {
  for (let i = 0; i < Math.round(s * TICK_HZ); i++) {
    each?.();
    for (const p of g.players.values()) if (p.phase === 'alive' && p.inputs.length === 0) g.queueInput(p, input(p));
    g.step();
    g.drainEvents();
  }
}

function land(g: Game, p: Player, x: number, z: number): void {
  g.requestDrop(p, x, z);
  run(g, RULES.drop.duration + RULES.drop.landingShield + 0.1);
  expect(p.phase).toBe('alive');
}

/** A prop of this model with open ground 4 m to its south. */
const find = (model: string) => LIGHT_PROPS.find((p) => p.model === model && freeAt(p.x, p.z + 4) && freeAt(p.x, p.z + 2))!;

describe('light props', () => {
  it('a body walking into a box pushes it', () => {
    const { g, phys } = setup();
    const box = find('cardboard_box_01');
    const a = g.addPlayer('甲');
    land(g, a, box.x, box.z + 4);
    const before = phys.position(box.id);
    // walk north (yaw 0 faces -z) through where the box stands
    run(g, 2, () => g.queueInput(a, input(a, { yaw: 0, mz: 1 })));
    const after = phys.position(box.id);
    expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeGreaterThan(0.3);
  });

  it('a blast throws the props near it', () => {
    const { g, phys } = setup();
    const box = LIGHT_PROPS[0]!;
    const before = phys.position(box.id);
    phys.blast({ x: box.x + 1, y: 0.5, z: box.z }, RULES.blastPush, 120);
    run(g, 0.5);
    const after = phys.position(box.id);
    expect(Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z)).toBeGreaterThan(0.5);
  });

  it('a bullet passes through cardboard but not through a wooden crate', () => {
    for (const [model, passes] of [['cardboard_box_01', true], ['wooden_crate_01', false]] as const) {
      const { phys } = setup();
      const prop = find(model);
      const ray = phys.ray({ x: prop.x, y: prop.y + prop.half[1], z: prop.z + 3 }, { x: prop.x, y: prop.y + prop.half[1], z: prop.z - 3 });
      expect(ray).not.toBeNull();
      expect(ray!.stops).toBe(!passes);
    }
  });
});
