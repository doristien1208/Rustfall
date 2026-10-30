import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { RULES } from '../shared/constants';
import { decodeSnapshot, type Snapshot } from '../shared/net/snapshot';
import type { C2S, S2C } from '../shared/protocol';
import { createApp } from '../server/app';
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
async function start(graceMs = 50, bots = 0) {
  await physicsReady;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rustfall-'));
  const file = path.join(dir, 'records.json');
  const { server, hub } = createApp(null, { recordsFile: file, graceMs, bots });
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

    // a fires aimed head shots until b falls (four at 150 health), one input per tick like a real client
    let seq = snap.self!.lastSeq;
    const eye = { x: me.x, y: me.y + RULES.move.standEye, z: me.z };
    const head = { x: him.x, y: him.y + RULES.move.standEye, z: him.z + 0.0 };
    const d = { x: head.x - eye.x, y: head.y - eye.y, z: head.z - eye.z };
    const len = Math.hypot(d.x, d.y, d.z);
    const yaw = Math.atan2(-d.x, -d.z);
    const pitch = Math.asin(d.y / len);
    for (let shot = 0; shot < Math.ceil(RULES.hp / 44); shot++) {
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
