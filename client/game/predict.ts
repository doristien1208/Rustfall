// Client-side prediction of the player's own movement and weapons (企劃 二): every input is applied at
// once with the same code the server runs, kept until the server confirms it, and replayed on top of
// each authoritative snapshot.

import type { SelfSnap } from '../../shared/net/snapshot';
import { simulateInput, type PlayerInput } from '../../shared/sim/game';
import { cloneMove, type MoveState } from '../../shared/sim/move';
import type { WeaponState } from '../../shared/sim/weapons';

export class Predictor {
  move: MoveState | null = null;
  weapons: WeaponState | null = null;
  scoped = false;
  /** Position before the latest step, for drawing between fixed steps. */
  prev = { x: 0, y: 0, z: 0 };
  private pending: PlayerInput[] = [];

  get active(): boolean {
    return this.move !== null;
  }

  reset(self: SelfSnap | null): void {
    this.pending = [];
    if (!self) {
      this.move = null;
      this.weapons = null;
      return;
    }
    this.move = cloneMove(self.move);
    this.weapons = { ...self.weapons, ammo: { ...self.weapons.ammo } };
    this.prev = { x: this.move.x, y: this.move.y, z: this.move.z };
  }

  /** Applies one input locally; returns whether it fired a shot. */
  step(inp: PlayerInput): { fired: boolean; weapon: string } {
    if (!this.move || !this.weapons) return { fired: false, weapon: 'pistol' };
    this.prev = { x: this.move.x, y: this.move.y, z: this.move.z };
    const r = simulateInput(this.move, this.weapons, inp);
    this.scoped = r.scoped;
    this.pending.push(inp);
    if (this.pending.length > 120) this.pending.shift();
    return { fired: r.fired, weapon: r.weapon };
  }

  /** Server state for input `self.lastSeq`: start from it and replay what it has not seen yet. */
  reconcile(self: SelfSnap): void {
    if (!this.move) return;
    this.pending = this.pending.filter((i) => i.seq > self.lastSeq);
    const before = { x: this.move.x, y: this.move.y, z: this.move.z };
    const move = cloneMove(self.move);
    const weapons: WeaponState = { ...self.weapons, ammo: { ...self.weapons.ammo } };
    for (const inp of this.pending) {
      // replayed shots were already shown; only their effect on the weapon state matters here
      const r = simulateInput(move, weapons, inp);
      this.scoped = r.scoped;
    }
    // keep the drawn position continuous: shift the previous point by the correction
    this.prev.x += move.x - before.x;
    this.prev.y += move.y - before.y;
    this.prev.z += move.z - before.z;
    this.move = move;
    this.weapons = weapons;
  }
}
