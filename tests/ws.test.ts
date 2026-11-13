import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { MAX_WATCHERS, RULES } from '../shared/constants';
import { decodeSnapshot, type Snapshot } from '../shared/net/snapshot';
import type { C2S, S2C } from '../shared/protocol';
import { createApp } from '../server/app';
import { readMaintenance } from '../server/maintenance';
import { physicsReady } from '../server/physics';

interface Client {
  ws: WebSocket;
  msgs: S2C[];
  snap: Snapshot | null;
  send(m: C2S): void;
  wait<T extends S2C['t']>(t: T, pred?: (m: Extract<S2C, { t: T }>) => boolean, ms?: number): Promise<Extract<S2C, { t: T }>>;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

/** A test server; computer enemies are off unless asked for (they would shoot the test players). */
async function start(graceMs = 50, bots = 0, maintSeconds?: number) {
  await physicsReady;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rustfall-'));
  const file = path.join(dir, 'records.json');
  const { server, hub } = createApp(null, { recordsFile: file, graceMs, bots, maintSeconds });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  cleanups.push(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { port, hub, file };
}

async function client(port: number, name: string): Promise<Client> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const c: Client = {
    ws,
    msgs: [],
    snap: null,
    send: (m) => ws.send(JSON.stringify(m)),
    wait: (t, pred, ms = 3000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout waiting for ${t}`)), ms);
        const check = () => {
          const found = c.msgs.find((m) => m.t === t && (!pred || pred(m as never)));
          if (found) {
            clearTimeout(timer);
            c.msgs.splice(c.msgs.indexOf(found), 1);
            resolve(found as never);
            return true;
          }
          return false;
        };
        if (check()) return;
        const iv = setInterval(() => check() && clearInterval(iv), 5);
      }),
  };
  ws.on('message', (data, binary) => {
    if (binary) c.snap = decodeSnapshot(new Uint8Array(data as Buffer).slice().buffer);
    else c.msgs.push(JSON.parse(String(data)) as S2C);
  });
  await new Promise((r) => ws.on('open', r));
  cleanups.push(() => ws.close());
  c.send({ t: 'hello', name });
  await c.wait('welcome');
  return c;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('websocket round', () => {
  it('open room, join, drop, shoot, kill, leave writes a record, room closes', async () => {
    const { port, hub, file } = await start();
    const a = await client(port, '阿甲');
    const lobby = await a.wait('lobby');
    expect(lobby.playing).toBe(0);
    a.send({ t: 'join' });
    const ja = await a.wait('joined');
    const b = await client(port, '阿乙');
    b.send({ t: 'join' });
    const jb = await b.wait('joined');

    const dup = await client(port, '阿乙');
    dup.send({ t: 'join' });
    expect((await dup.wait('refused')).reason).toBe('name');

    a.send({ t: 'drop', x: -64, z: -23.5 });
    b.send({ t: 'drop', x: -60, z: -23.5 });
    await sleep((RULES.drop.duration + RULES.drop.landingShield + 0.3) * 1000);
    const snap = a.snap!;
    const me = snap.bodies.find((x) => x.id === ja.id)!;
    const him = snap.bodies.find((x) => x.id === jb.id)!;
    expect(me.phase).toBe('alive');
    expect(him.phase).toBe('alive');

    // a fires aimed head shots until b falls (three at 150 health), one input per tick like a real client
    let seq = snap.self!.lastSeq;
    const eye = { x: me.x, y: me.y + RULES.move.standEye, z: me.z };
    const head = { x: him.x, y: him.y + RULES.move.standEye, z: him.z + 0.0 };
    const d = { x: head.x - eye.x, y: head.y - eye.y, z: head.z - eye.z };
    const len = Math.hypot(d.x, d.y, d.z);
    const yaw = Math.atan2(-d.x, -d.z);
    const pitch = Math.asin(d.y / len);
    for (let shot = 0; shot < Math.ceil(RULES.hp / 52); shot++) {
      for (let i = 0; i < 14; i++) {
        const fire = i === 0 ? ([d.x / len, d.y / len, d.z / len, a.snap!.tick] as [number, number, number, number]) : 0;
        a.send({ t: 'in', i: [[++seq, 0, 0, yaw, pitch, 0, 0, fire]] });
        await sleep(1000 / 60);
      }
    }
    const kill = await a.wait('ev', (m) => m.ev.some((e) => e.e === 'kill'));
    expect(kill.ev.find((e) => e.e === 'kill')).toMatchObject({ by: ja.id, to: jb.id, zone: 'head' });
    const rank = await a.wait('rank', (m) => (m.rows[0]?.kills ?? 0) === 1);
    expect(rank.rows[0]!.name).toBe('阿甲');

    // a leaves: the visit is recorded under the name
    a.send({ t: 'leave' });
    await a.wait('left');
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(rows[0]).toMatchObject({ name: '阿甲', kills: 1, headshots: 1 });
    a.send({ t: 'records', name: ' 阿甲 ' });
    expect((await a.wait('records')).rows).toHaveLength(1);

    // b disconnects: after the grace period the room closes
    b.ws.close();
    await sleep(200);
    expect(hub.room).toBeNull();
    expect(hub.health().playing).toBe(0);
  }, 20000);

  it('four players and ten computer enemies keep each tick well under 8 ms', async () => {
    const { port, hub } = await start(50, RULES.bots.count);
    const cs: Client[] = [];
    for (let i = 0; i < 4; i++) {
      const c = await client(port, `跑者${i}`);
      c.send({ t: 'join' });
      await c.wait('joined');
      c.send({ t: 'drop', x: -70 + i * 6, z: -23.5 });
      cs.push(c);
    }
    await sleep((RULES.drop.duration + 0.3) * 1000);
    const seqs = cs.map((c) => c.snap?.self?.lastSeq ?? 0);
    for (let f = 0; f < 60 * 4; f++) {
      cs.forEach((c, i) => {
        const yaw = (f / 40 + i) % (Math.PI * 2);
        const fire = f % 12 === 0 ? ([-Math.sin(yaw), 0, -Math.cos(yaw), c.snap?.tick ?? 0] as [number, number, number, number]) : 0;
        c.send({ t: 'in', i: [[++seqs[i]!, i % 2 ? 1 : -1, 1, yaw, 0, f % 50 === 0 ? 1 : 0, f === 120 ? 2 : 0, fire]] });
        c.msgs.length = 0; // not needed here; left to pile up they make this process's GC pauses land in the measured ticks
      });
      await sleep(1000 / 60);
    }
    const t = hub.health().tickMs;
    console.log('tick ms (4 players + 10 bots):', JSON.stringify(t));
    // the gate is the server's own work (CPU time): wall time here also counts whatever else this
    // machine and this test process (four clients) were doing at that moment
    expect(t.avg).toBeLessThan(8);
    expect(t.cpu.avg).toBeLessThan(8);
    expect(t.cpu.p99).toBeLessThan(8);
  }, 20000);

  it('refuses a fifth player', async () => {
    const { port } = await start();
    for (let i = 0; i < 4; i++) {
      const c = await client(port, `玩家${i}`);
      c.send({ t: 'join' });
      await c.wait('joined');
    }
    const fifth = await client(port, '第五人');
    fifth.send({ t: 'join' });
    expect((await fifth.wait('refused')).reason).toBe('full');
  });
});

describe('watching (觀戰)', () => {
  it('watches without a place: follows a player, is listed, writes no record, goes back when the game ends', async () => {
    const { port, hub, file } = await start();
    const v = await client(port, '看戲的');
    await v.wait('lobby');
    // nothing to watch yet
    v.send({ t: 'watch' });
    expect((await v.wait('refused')).reason).toBe('nogame');

    const a = await client(port, '阿甲');
    a.send({ t: 'join' });
    const ja = await a.wait('joined');
    expect((await v.wait('lobby', (m) => m.playing === 1)).watching).toBe(0);
    v.send({ t: 'watch' });
    await v.wait('watching');
    await v.wait('items');
    expect(hub.health()).toMatchObject({ playing: 1, watching: 1 });
    // no place taken: four can still join, and the ranking lists the spectator under it
    expect(hub.room!.game.humans).toHaveLength(1);
    expect((await a.wait('rank', (m) => m.watchers.length === 1)).watchers).toEqual(['看戲的']);
    // a spectator cannot play at the same time
    v.send({ t: 'join' });
    await sleep(100);
    expect(hub.room!.game.humans).toHaveLength(1);

    // the free camera gets bodies only; following a player brings that player's own state along
    await sleep(100);
    expect(v.snap!.bodies.some((b) => b.id === ja.id)).toBe(true);
    expect(v.snap!.self).toBeNull();
    v.send({ t: 'follow', id: ja.id });
    await sleep(150);
    expect(v.snap!.self?.id).toBe(ja.id);
    expect(v.snap!.self!.weapons.ammo.pistol).toBe(RULES.weapons.pistol.magazine);
    // a player who is not in the room (or a computer enemy) is the free camera
    v.send({ t: 'follow', id: 999 });
    await sleep(150);
    expect(v.snap!.self).toBeNull();

    // the last player leaves: the room closes, the spectator is told and goes back to the lobby
    a.send({ t: 'leave' });
    expect((await v.wait('left')).ended).toBe(true);
    expect((await v.wait('lobby')).playing).toBe(0);
    expect(hub.room).toBeNull();
    const rows = JSON.parse(fs.readFileSync(file, 'utf8')) as { name: string }[];
    expect(rows.map((r) => r.name)).toEqual(['阿甲']);
  }, 10000);

  it('lets eight watch at once, and a spectator leaving or dropping off frees the place', async () => {
    const { port, hub } = await start();
    const a = await client(port, '阿甲');
    a.send({ t: 'join' });
    await a.wait('joined');
    const vs: Client[] = [];
    for (let i = 0; i < MAX_WATCHERS; i++) {
      const c = await client(port, `觀眾${i}`);
      c.send({ t: 'watch' });
      await c.wait('watching');
      vs.push(c);
    }
    const late = await client(port, '晚到的');
    late.send({ t: 'watch' });
    expect((await late.wait('refused')).reason).toBe('watchfull');
    vs[0]!.send({ t: 'leave' });
    await vs[0]!.wait('left');
    vs[1]!.ws.close();
    await sleep(100);
    expect(hub.health().watching).toBe(MAX_WATCHERS - 2);
    late.send({ t: 'watch' });
    await late.wait('watching');
    // spectators add no simulation work and the player keeps playing
    expect(hub.room!.game.humans).toHaveLength(1);
  }, 10000);
});

describe('Game Hub maintenance', () => {
  it('warns the room, then records every visit (a dropped connection too) and closes it', async () => {
    const { port, hub, file } = await start(10000, 0, 1);
    const a = await client(port, '阿甲');
    a.send({ t: 'join' });
    await a.wait('joined');
    const b = await client(port, '阿乙');
    b.send({ t: 'join' });
    await b.wait('joined');
    const v = await client(port, '看戲的');
    v.send({ t: 'watch' });
    await v.wait('watching');
    const lobby = await client(port, '大廳');
    await lobby.wait('lobby');
    b.ws.close(); // in the grace period when the countdown ends
    await sleep(100);

    hub.setMaintenance('更新到新版');
    expect(await a.wait('maint')).toMatchObject({ secs: 1, note: '更新到新版' });
    await v.wait('maint');
    expect((await lobby.wait('lobby', (m) => m.maint)).maint).toBe(true);
    // nobody gets in meanwhile
    lobby.send({ t: 'join' });
    expect((await lobby.wait('refused')).reason).toBe('maint');
    lobby.send({ t: 'watch' });
    expect((await lobby.wait('refused')).reason).toBe('maint');

    expect((await a.wait('left', undefined, 3000)).maint).toBe(true);
    expect((await v.wait('left')).maint).toBe(true);
    expect(hub.room).toBeNull();
    expect(hub.health()).toMatchObject({ playing: 0, watching: 0 });
    const rows = JSON.parse(fs.readFileSync(file, 'utf8')) as { name: string }[];
    expect(rows.map((r) => r.name).sort()).toEqual(['阿乙', '阿甲'].sort());
  }, 10000);

  it('called off before the countdown ends: the game goes on', async () => {
    const { port, hub } = await start(50, 0, 1);
    const a = await client(port, '阿甲');
    a.send({ t: 'join' });
    await a.wait('joined');
    hub.setMaintenance('');
    await a.wait('maint', (m) => m.secs !== null);
    hub.setMaintenance(null);
    expect((await a.wait('maint', (m) => m.secs === null)).secs).toBeNull();
    await sleep(1300);
    expect(hub.room?.game.humans).toHaveLength(1);
    expect(a.msgs.some((m) => m.t === 'left')).toBe(false);
  });

  it('reads the hub\'s file in any letter case, its note only if it is UTF-8', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rustfall-maint-'));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    expect(readMaintenance(dir)).toBeNull();
    fs.writeFileSync(path.join(dir, 'Maintenance.TXT'), '  更新到 1.2.0\r\n');
    expect(readMaintenance(dir)).toBe('更新到 1.2.0');
    // Big5 bytes for 更新 (a file saved on Windows in the old encoding): the countdown still runs, without the note
    fs.writeFileSync(path.join(dir, 'Maintenance.TXT'), Buffer.from([0xa7, 0xf3, 0xb7, 0x73]));
    expect(readMaintenance(dir)).toBe('');
  });
});
