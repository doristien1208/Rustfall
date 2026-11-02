// Connections, the lobby (預備區) and the one room. A dropped connection keeps its player for a short
// grace period (企劃 三: 10 s), so a Wi-Fi blip does not wipe the score. Spectators (觀戰) have no grace:
// they hold nothing worth keeping, and a reconnecting page asks to watch again.

import { randomBytes } from 'node:crypto';
import type { WebSocket } from 'ws';
import { MAINT_COUNTDOWN, MAX_PLAYERS, MAX_WATCHERS, RULES, VERSION } from '../shared/constants';
import type { C2S, S2C } from '../shared/protocol';
import { log } from './log';
import { Records, normalizeName } from './records';
import { Room, type TickStats } from './room';
import { cleanName, parseC2S } from './validate';

const RATE_LIMIT = 200; // messages per second per connection

export class Session {
  readonly token = randomBytes(16).toString('hex');
  ws: WebSocket | null = null;
  name = '';
  playerId: number | null = null;
  /** Watching the game (觀戰) rather than playing. */
  watching = false;
  graceTimer: NodeJS.Timeout | null = null;
  private windowStart = 0;
  private count = 0;

  send(msg: S2C): void {
    this.sendRaw(JSON.stringify(msg));
  }

  sendRaw(data: string): void {
    const ws = this.ws;
    if (ws && ws.readyState === ws.OPEN && ws.bufferedAmount < 1 << 20) ws.send(data);
  }

  sendBinary(data: Uint8Array): void {
    const ws = this.ws;
    if (ws && ws.readyState === ws.OPEN && ws.bufferedAmount < 1 << 20) ws.send(data);
  }

  allow(now: number): boolean {
    if (now - this.windowStart >= 1000) {
      this.windowStart = now;
      this.count = 0;
    }
    return ++this.count <= RATE_LIMIT;
  }
}

export interface HubOptions {
  recordsFile: string;
  graceMs?: number;
  /** Computer enemies in the room (default RULES.bots.count; tests turn them off). */
  bots?: number;
  /** Seconds of warning before a maintenance closes the room (default MAINT_COUNTDOWN; tests shorten it). */
  maintSeconds?: number;
}

export class Hub {
  room: Room | null = null;
  readonly records: Records;
  private sessions = new Map<string, Session>(); // by token
  private readonly graceMs: number;
  /** A Game Hub maintenance under way: the hub's note, and when the room closes (null: no room to close). */
  private maint: { note: string; closesAt: number | null; timer: NodeJS.Timeout | null } | null = null;

  constructor(private readonly opts: HubOptions) {
    this.records = new Records(opts.recordsFile);
    this.graceMs = opts.graceMs ?? RULES.disconnectGrace * 1000;
  }

  health(): { version: string; online: number; playing: number; watching: number; tickMs: TickStats } {
    return {
      version: VERSION,
      online: [...this.sessions.values()].filter((s) => s.ws).length,
      playing: this.room?.game.humans.length ?? 0,
      watching: this.room?.watchers.size ?? 0,
      tickMs: this.room?.stats() ?? { avg: 0, p99: 0, max: 0, cpu: { avg: 0, p99: 0, max: 0 } },
    };
  }

  connect(ws: WebSocket): void {
    let session: Session | null = null;
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const msg = parseC2S(String(data));
      if (!msg) return;
      if (msg.t === 'hello') {
        session = this.hello(ws, msg.name, msg.token);
        return;
      }
      if (!session || !session.allow(Date.now())) return;
      this.handle(session, msg);
    });
    ws.on('close', () => {
      if (session && session.ws === ws) this.disconnected(session);
    });
    ws.on('error', () => ws.close());
  }

  private hello(ws: WebSocket, rawName: string, token?: string): Session {
    let s = token ? this.sessions.get(token) : undefined;
    if (s) {
      // the same browser coming back: resume the session (and the player, if still in the grace period)
      if (s.graceTimer) clearTimeout(s.graceTimer);
      s.graceTimer = null;
      if (s.ws && s.ws !== ws) s.ws.close();
    } else {
      s = new Session();
      this.sessions.set(s.token, s);
    }
    s.ws = ws;
    s.name = cleanName(rawName) ?? s.name;
    s.send({ t: 'welcome', token: s.token, version: VERSION });
    if (this.room && s.playerId !== null && this.room.members.get(s.playerId) === s) {
      s.send({ t: 'joined', id: s.playerId, tick: this.room.game.tick });
      this.room.game.rankDirty = true;
      const m = this.maintMsg();
      if (m) s.send(m);
    } else s.send(this.lobbyMsg());
    return s;
  }

  private handle(s: Session, msg: C2S): void {
    switch (msg.t) {
      case 'join':
        this.join(s);
        break;
      case 'watch':
        this.watch(s);
        break;
      case 'follow':
        this.room?.follow(s, msg.id);
        break;
      case 'leave':
        if (s.watching) this.unwatch(s);
        else this.leave(s);
        s.send({ t: 'left' });
        s.send(this.lobbyMsg());
        break;
      case 'drop':
        this.room?.drop(s, msg.x, msg.z);
        break;
      case 'in':
        this.room?.input(s, msg.i);
        break;
      case 'records':
        s.send({ t: 'records', name: msg.name, rows: this.records.byName(msg.name) });
        break;
      case 'top':
        s.send({ t: 'top', rows: this.records.top() });
        break;
      case 'ping':
        s.send({ t: 'pong', c: msg.c });
        break;
      default:
        break;
    }
  }

  private lobbyMsg(): S2C {
    return { t: 'lobby', playing: this.room?.game.humans.length ?? 0, max: MAX_PLAYERS, watching: this.room?.watchers.size ?? 0, maxWatch: MAX_WATCHERS, maint: !!this.maint };
  }

  /** The countdown as it stands, for the room (null when no maintenance is closing it). */
  private maintMsg(): S2C | null {
    const m = this.maint;
    if (!m || m.closesAt === null) return null;
    return { t: 'maint', secs: Math.max(0, Math.ceil((m.closesAt - Date.now()) / 1000)), note: m.note };
  }

  /**
   * The Game Hub asked for maintenance (`note`: the text of its maintenance.txt) or called it off
   * (null). Nobody may join or watch meanwhile; a room in progress is warned and closed after the
   * countdown, every visit recorded, so the hub sees nobody playing and stops the game cleanly.
   */
  setMaintenance(note: string | null): void {
    if (note === null) {
      if (!this.maint) return;
      if (this.maint.timer) clearTimeout(this.maint.timer);
      this.maint = null;
      log('維護已取消');
      this.room?.broadcast({ t: 'maint', secs: null, note: '' });
      this.lobbyChanged();
      return;
    }
    if (this.maint) {
      this.maint.note = note; // the hub's text changed: the countdown goes on
      return;
    }
    const secs = this.opts.maintSeconds ?? MAINT_COUNTDOWN;
    this.maint = { note, closesAt: null, timer: null };
    if (this.room) {
      this.maint.closesAt = Date.now() + secs * 1000;
      this.maint.timer = setTimeout(() => this.closeForMaintenance(), secs * 1000);
      this.room.broadcast(this.maintMsg()!);
      log(`收到維護通知：${secs} 秒後結束遊戲並寫入戰績`);
    } else log('收到維護通知：目前沒有遊戲');
    this.lobbyChanged();
  }

  /** The countdown ran out: spectators go, every player's visit is recorded, the room closes. */
  private closeForMaintenance(): void {
    const room = this.room;
    if (!this.maint || !room) return;
    this.maint.timer = null;
    this.maint.closesAt = null;
    for (const w of [...room.watchers.keys()]) {
      this.unwatch(w);
      w.send({ t: 'left', maint: true });
    }
    for (const s of [...room.members.values()]) {
      if (s.graceTimer) clearTimeout(s.graceTimer);
      s.graceTimer = null;
      this.leave(s);
      if (s.ws) s.send({ t: 'left', maint: true });
      else this.sessions.delete(s.token);
    }
    log('維護：遊戲已結束，戰績已寫入');
    this.lobbyChanged();
  }

  /** Tells everyone in the lobby how many are playing (entry screen: 遊戲進行中・3／4). */
  private lobbyChanged(): void {
    const msg = JSON.stringify(this.lobbyMsg());
    for (const s of this.sessions.values()) if (s.playerId === null && !s.watching) s.sendRaw(msg);
  }

  private join(s: Session): void {
    if (s.playerId !== null || s.watching) return;
    if (!cleanName(s.name)) {
      s.send({ t: 'refused', reason: 'badname' });
      return;
    }
    if (this.maint) {
      s.send({ t: 'refused', reason: 'maint' });
      return;
    }
    if (this.room) {
      if (this.room.game.full) {
        s.send({ t: 'refused', reason: 'full' });
        return;
      }
      const key = normalizeName(s.name);
      if (this.room.game.humans.some((p) => normalizeName(p.name) === key)) {
        s.send({ t: 'refused', reason: 'name' });
        return;
      }
    } else {
      // first player in: build the scene
      this.room = new Room(undefined, this.opts.bots);
      this.room.start();
      log('遊戲房已建立');
    }
    const p = this.room.add(s);
    s.send({ t: 'joined', id: p.id, tick: this.room.game.tick });
    s.send({ t: 'items', ...this.room.game.itemsState() });
    log(`${s.name} 加入遊戲（${this.room.game.humans.length} 人）`);
    this.lobbyChanged();
  }

  /** Starts watching (觀戰): only a game in progress, and at most MAX_WATCHERS at once. */
  private watch(s: Session): void {
    if (s.playerId !== null || s.watching) return;
    if (!cleanName(s.name)) {
      s.send({ t: 'refused', reason: 'badname' });
      return;
    }
    if (this.maint) {
      s.send({ t: 'refused', reason: 'maint' });
      return;
    }
    if (!this.room) {
      s.send({ t: 'refused', reason: 'nogame' });
      return;
    }
    if (this.room.watchers.size >= MAX_WATCHERS) {
      s.send({ t: 'refused', reason: 'watchfull' });
      return;
    }
    this.room.addWatcher(s);
    s.watching = true;
    s.send({ t: 'watching', tick: this.room.game.tick });
    s.send({ t: 'items', ...this.room.game.itemsState() });
    log(`${s.name} 開始觀戰（${this.room.watchers.size} 人觀戰）`);
    this.lobbyChanged();
  }

  private unwatch(s: Session): void {
    if (!s.watching) return;
    s.watching = false;
    this.room?.removeWatcher(s);
    log(`${s.name} 結束觀戰`);
    this.lobbyChanged();
  }

  /** Takes the player out of the room and records the visit; closes the room when it empties. */
  private leave(s: Session): void {
    const room = this.room;
    if (!room || s.playerId === null) return;
    const p = room.remove(s);
    if (p && !p.bot) {
      this.records.add({ name: p.name, ...p.stats, joinedAt: p.joinedAt, leftAt: Date.now() });
      log(`${p.name} 離開遊戲（${p.stats.score} 分）`);
    }
    if (room.game.humans.length === 0) {
      // nothing left to watch: the spectators go back to the entry screen
      for (const w of room.watchers.keys()) {
        w.watching = false;
        w.send({ t: 'left', ended: true });
      }
      room.watchers.clear();
      room.stop();
      this.room = null;
      log('遊戲房已關閉');
    }
    this.lobbyChanged();
  }

  private disconnected(s: Session): void {
    s.ws = null;
    this.unwatch(s);
    if (s.playerId === null) {
      this.sessions.delete(s.token);
      return;
    }
    s.graceTimer = setTimeout(() => {
      s.graceTimer = null;
      this.leave(s);
      this.sessions.delete(s.token);
    }, this.graceMs);
  }

  /** Server shutting down: record everyone's visit first. */
  shutdown(): void {
    if (this.maint?.timer) clearTimeout(this.maint.timer);
    for (const s of this.sessions.values()) {
      if (s.graceTimer) clearTimeout(s.graceTimer);
      this.leave(s);
    }
    this.room?.stop();
  }

  close(): void {
    this.shutdown();
  }
}
