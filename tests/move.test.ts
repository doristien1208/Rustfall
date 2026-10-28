import { describe, expect, it } from 'vitest';
import { DT, RULES } from '../shared/constants';
import { LADDERS } from '../shared/map/layout';
import { newMoveState, stepMove, type MoveInput, type MoveState } from '../shared/sim/move';

const idle: MoveInput = { mx: 0, mz: 0, yaw: 0, pitch: 0, jump: false, crouch: false, sprint: false, scoped: false };

function run(s: MoveState, inp: Partial<MoveInput>, seconds: number): MoveState {
  for (let i = 0; i < Math.round(seconds / DT); i++) stepMove(s, { ...idle, ...inp }, DT);
  return s;
}

/** Yaw that looks along (dx, dz). */
const yawTo = (dx: number, dz: number) => Math.atan2(-dx, -dz);

describe('movement', () => {
  it('walks at walking speed and sprints faster', () => {
    const a = run(newMoveState(-64, 0, -23.5), { mz: 1, yaw: yawTo(1, 0) }, 1);
    expect(a.x + 64).toBeGreaterThan(RULES.move.walk * 0.85);
    expect(a.x + 64).toBeLessThan(RULES.move.walk * 1.01);
    const b = run(newMoveState(-64, 0, -23.5), { mz: 1, sprint: true, yaw: yawTo(1, 0) }, 1);
    expect(b.x).toBeGreaterThan(a.x + 1.5);
  });

  it('cannot walk through a building', () => {
    // block-1c spans x -60..-44, z -56..-40; walk south into it from the avenue
    const s = run(newMoveState(-52, 0, -30), { mz: 1, yaw: yawTo(0, -1) }, 3);
    expect(s.z).toBeGreaterThanOrEqual(-40 + RULES.move.radius - 0.01);
  });

  it('jumps about a metre and lands', () => {
    const s = newMoveState(-64, 0, -23.5);
    let top = 0;
    for (let i = 0; i < 90; i++) {
      stepMove(s, { ...idle, jump: i === 0 }, DT);
      top = Math.max(top, s.y);
    }
    expect(top).toBeGreaterThan(0.9);
    expect(top).toBeLessThan(1.1);
    expect(s.y).toBe(0);
    expect(s.ground).toBe(true);
  });

  it('pulls up onto a container by jumping into it', () => {
    // cont-y1: x 2.3..4.7, z -25..-19, 2.6 m high; approach from the west
    const s = run(newMoveState(1.2, 0, -22), { mz: 1, jump: true, yaw: yawTo(1, 0) }, 0.6);
    run(s, {}, 0.6);
    expect(s.y).toBeCloseTo(2.6, 3);
    expect(s.x).toBeGreaterThan(2.3);
  });

  it('climbs a ladder to the top of the water tower', () => {
    const l = LADDERS.find((x) => x.id === 'ladder-water')!;
    const s = newMoveState(l.x, 0, l.z + 1);
    const climb = { ...idle, mz: 1, yaw: yawTo(-l.nx, -l.nz) };
    for (let i = 0; i < 60 * 15 && !(s.y >= l.top - 1e-6 && !s.mantle && !s.ladder); i++) stepMove(s, climb, DT);
    run(s, {}, 1);
    expect(s.y).toBeCloseTo(l.top, 3);
    expect(s.ground).toBe(true);
  });

  it('crouches and stands up only with head room', () => {
    const s = run(newMoveState(-64, 0, -23.5), { crouch: true }, 0.1);
    expect(s.crouch).toBe(true);
    run(s, {}, 0.1);
    expect(s.crouch).toBe(false);
  });
});
