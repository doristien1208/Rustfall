import { decodeSnapshot, type Snapshot } from '../shared/net/snapshot';
import type { C2S, S2C } from '../shared/protocol';

export type NetStatus = 'connecting' | 'online' | 'offline';

const TOKEN_KEY = 'rustfall.token';

function readToken(): string | undefined {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/** WebSocket client: same-origin URL, JSON control messages, binary snapshots, automatic reconnect. */
export class Net {
  rtt = 0;
  onMessage: (m: S2C) => void = () => {};
  onSnapshot: (s: Snapshot, at: number) => void = () => {};
  onStatus: (s: NetStatus) => void = () => {};
  private ws: WebSocket | null = null;
  private token = readToken();
  private name = '';
  private retry = 0;
  private started = false;

  get online(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect(name: string): void {
    this.name = name;
    if (this.started) {
      this.send({ t: 'hello', name, token: this.token });
      return;
    }
    this.started = true;
    this.open();
    window.setInterval(() => this.send({ t: 'ping', c: performance.now() }), 2000);
  }

  send(m: C2S): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private open(): void {
    // Derived from the page URL, so the game works on any host, port or sub-path.
    const base = new URL('.', location.href);
    base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(new URL('ws', base));
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.onStatus('connecting');
    ws.onopen = () => {
      this.retry = 0;
      ws.send(JSON.stringify({ t: 'hello', name: this.name, token: this.token } satisfies C2S));
      this.onStatus('online');
    };
    ws.onmessage = (e) => {
      if (e.data instanceof ArrayBuffer) {
        this.onSnapshot(decodeSnapshot(e.data), performance.now());
        return;
      }
      const m = JSON.parse(String(e.data)) as S2C;
      if (m.t === 'pong') {
        this.rtt = Math.round(performance.now() - m.c);
        return;
      }
      if (m.t === 'welcome') {
        this.token = m.token;
        try {
          sessionStorage.setItem(TOKEN_KEY, m.token);
        } catch {
          /* ignore */
        }
      }
      this.onMessage(m);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.onStatus('offline');
      const delay = Math.min(5000, 500 * 2 ** this.retry++);
      window.setTimeout(() => this.open(), delay);
    };
  }
}
