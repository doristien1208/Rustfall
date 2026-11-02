// The one game room: built when the first player joins, thrown away when the last one leaves (企劃 三).
// Runs the simulation at 60 Hz and streams snapshots at 30 Hz, to the players and to those watching
// (觀戰: they get what the players get, with the followed player's own state in place of theirs).

import { SNAP_EVERY, TICK_HZ, TICK_MS } from '../shared/constants';
import { encodeBodies, encodeProps, encodeSelf, joinSnapshot } from '../shared/net/snapshot';
import type { PackedInput, S2C } from '../shared/protocol';
import { BotDirector } from '../shared/sim/bot';
import { Game, type Player } from '../shared/sim/game';
import type { Session } from './hub';
import { Physics } from './physics';
import { unpackInput } from './validate';

export interface TickStats {
  avg: number;
  p99: number;
  max: number;
  cpu: { avg: number; p99: number; max: number };
}

export class Room {
  readonly game = new Game();
  readonly members = new Map<number, Session>(); // by player id
  /** Spectators, with the player each one follows (null: the free camera). */
  readonly watchers = new Map<Session, number | null>();
  /** The computer enemies, spawned with the room (企劃 三: the first player builds the scene). */
  readonly bots: BotDirector;
  /** Light props (null if the physics engine failed to load: the room works without them). */
  readonly physics: Physics | null;
  private timer: NodeJS.Timeout | null = null;
  private last = 0;
  private acc = 0;
  /**
   * Simulation cost, for /healthz and the gates (企劃 十一: a tick within 8 ms): wall time, and the
   * process's CPU time, which leaves out the moments the system ran something else instead. Windows
   * counts CPU time in 15.6 ms steps, so there only the CPU average means something per tick (its
   * p99 and max read 0 or ~15); on the test machine read the wall time.
   */
  readonly perf = { samples: 0, total: 0, cpuTotal: 0, recent: new Float64Array(600), cpu: new Float64Array(600), idx: 0 };

  constructor(
    private readonly now: () => number = () => performance.now(),
    bots?: number,
  ) {
    this.physics = Physics.create();
    this.game.props = this.physics;
    this.bots = new BotDirector(this.game, { count: bots, seed: Date.now() });
  }

  start(): void {
    this.last = this.now();
    // short interval plus a fixed-step accumulator: Windows timers wake in 15.6 ms steps
    this.timer = setInterval(() => this.pump(), 4);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.physics?.free();
  }

  add(s: Session): Player {
    const p = this.game.addPlayer(s.name);
    this.members.set(p.id, s);
    s.playerId = p.id;
    return p;
  }

  remove(s: Session): Player | undefined {
    if (s.playerId === null) return undefined;
    const p = this.game.removePlayer(s.playerId);
    this.members.delete(s.playerId);
    s.playerId = null;
    return p;
  }

  addWatcher(s: Session): void {
    this.watchers.set(s, null);
    this.game.rankDirty = true; // the ranking lists who is watching
  }

  removeWatcher(s: Session): void {
    if (this.watchers.delete(s)) this.game.rankDirty = true;
  }

  /** A spectator follows a player (only a player in the room; anything else is the free camera). */
  follow(s: Session, id: number | null): void {
    if (!this.watchers.has(s)) return;
    const p = id === null ? undefined : this.game.players.get(id);
    this.watchers.set(s, p && !p.bot ? p.id : null);
  }

  player(s: Session): Player | undefined {
    return s.playerId === null ? undefined : this.game.players.get(s.playerId);
  }

  input(s: Session, list: PackedInput[]): void {
    const p = this.player(s);
    if (!p) return;
    for (const e of list) this.game.queueInput(p, unpackInput(e));
  }

  drop(s: Session, x: number, z: number): void {
    const p = this.player(s);
    if (p) this.game.requestDrop(p, x, z);
  }

  broadcast(msg: S2C): void {
    const data = JSON.stringify(msg);
    for (const s of this.members.values()) s.sendRaw(data);
    for (const s of this.watchers.keys()) s.sendRaw(data);
  }

  /** Runs as many fixed steps as real time asks for (at most 5, so a long stall does not snowball). */
  pump(): void {
    const t = this.now();
    this.acc += t - this.last;
    this.last = t;
    let steps = 0;
    while (this.acc >= TICK_MS && steps < 5) {
      this.acc -= TICK_MS;
      this.stepOnce();
      steps++;
    }
    if (steps === 5) this.acc = 0;
  }

  /** Average over the room's life, p99 and max over the last 10 seconds, in ms (wall and CPU). */
  stats(): TickStats {
    const n = Math.min(this.perf.idx, this.perf.recent.length);
    const wall = [...this.perf.recent.slice(0, n)].sort((a, b) => a - b);
    const cpu = [...this.perf.cpu.slice(0, n)].sort((a, b) => a - b);
    const r = (x: number) => +x.toFixed(3);
    const avg = (t: number) => r(this.perf.samples ? t / this.perf.samples : 0);
    return {
      avg: avg(this.perf.total),
      p99: r(wall[Math.floor((n - 1) * 0.99)] ?? 0),
      max: r(wall.at(-1) ?? 0),
      cpu: { avg: avg(this.perf.cpuTotal), p99: r(cpu[Math.floor((n - 1) * 0.99)] ?? 0), max: r(cpu.at(-1) ?? 0) },
    };
  }

  stepOnce(): void {
    const t0 = performance.now();
    const c0 = process.cpuUsage();
    const g = this.game;
    this.bots.update();
    g.step();
    const ev = g.drainEvents();
    this.bots.hear(ev);
    if (ev.length) this.broadcast({ t: 'ev', tick: g.tick, ev });
    if (g.rankDirty) {
      g.rankDirty = false;
      this.broadcast({ t: 'rank', rows: g.ranking().map((r) => ({ id: r.id, name: r.name, ...r.stats })), watchers: [...this.watchers.keys()].map((s) => s.name) });
    }
    if (g.tick % SNAP_EVERY === 0) {
      const bodies = encodeBodies(g);
      // moving props every snapshot, every prop that ever moved once a second (for new arrivals)
      const props = encodeProps(this.physics?.snapshot(g.tick % (SNAP_EVERY * 30) === 0) ?? []);
      for (const [id, s] of this.members) s.sendBinary(joinSnapshot(bodies, encodeSelf(g, g.players.get(id) ?? null, TICK_HZ), props));
      for (const [s, id] of this.watchers) s.sendBinary(joinSnapshot(bodies, encodeSelf(g, id === null ? null : (g.players.get(id) ?? null), TICK_HZ), props));
    }
    const dt = performance.now() - t0;
    const c = process.cpuUsage(c0);
    const cpu = (c.user + c.system) / 1000;
    this.perf.samples++;
    this.perf.total += dt;
    this.perf.cpuTotal += cpu;
    this.perf.cpu[this.perf.idx % this.perf.cpu.length] = cpu;
    this.perf.recent[this.perf.idx++ % this.perf.recent.length] = dt;
  }
}
