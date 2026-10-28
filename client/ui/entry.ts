// The entry screen (預備區, 企劃 三): nickname, whether a game is running, join, and the records by name.

import { MAX_PLAYERS, NAME_MAX, NAME_MIN, VERSION } from '../../shared/constants';
import type { RecordRow, RefuseReason } from '../../shared/protocol';

const NAME_KEY = 'rustfall.name';
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const date = (ms: number) => new Date(ms).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const minutes = (r: RecordRow) => Math.max(1, Math.round((r.leftAt - r.joinedAt) / 60000));

const REFUSED: Record<RefuseReason, string> = {
  full: `房間已滿（${MAX_PLAYERS} 人），有人離開後才能加入`,
  name: '房間裡已經有人用這個名稱，請換一個',
  badname: `名稱要 ${NAME_MIN}–${NAME_MAX} 個字`,
};

export class Entry {
  readonly root = document.createElement('div');
  private playing = 0;
  private online = false;

  constructor(
    parent: HTMLElement,
    actions: { join: (name: string) => void; records: (name: string) => void; top: () => void },
  ) {
    this.root.className = 'entry';
    let saved = '';
    try {
      saved = localStorage.getItem(NAME_KEY) ?? '';
    } catch {
      /* ignore */
    }
    this.root.innerHTML = `
      <div class="card">
        <h1>rustfall <small>v${VERSION}</small></h1>
        <p class="tag">廢城與廢工廠・狙擊槍與手槍・最多 ${MAX_PLAYERS} 名玩家＋電腦敵人</p>
        <label>暱稱 <input data-k="name" maxlength="${NAME_MAX}" placeholder="${NAME_MIN}–${NAME_MAX} 個字" value="${esc(saved)}"></label>
        <p class="status" data-k="status">連線中…</p>
        <button class="primary" data-k="join" disabled>開始遊戲</button>
        <p class="error" data-k="error"></p>
        <details class="keys"><summary>操作說明</summary>
          <p>WASD 移動・空白鍵 跳（對著矮牆按住可攀上）・C 蹲・Shift 衝刺（開鏡時為屏息）<br>
          滑鼠左鍵 射擊・按住右鍵 狙擊槍開鏡・1／2 或滾輪 換槍・R 換彈・Tab 排名・Esc 選單<br>
          走向梯子即可往上爬；被擊倒 6 秒後重新選降落點。</p>
        </details>
      </div>
      <div class="card records">
        <h2>戰績</h2>
        <div class="row"><input data-k="who" placeholder="輸入名稱查詢"><button data-k="find">查詢</button><button data-k="top">單次最高分前 20 名</button></div>
        <div data-k="table" class="table"></div>
      </div>`;
    parent.append(this.root);
    const q = <T extends HTMLElement>(k: string) => this.root.querySelector<T>(`[data-k="${k}"]`)!;
    const name = q<HTMLInputElement>('name');
    const who = q<HTMLInputElement>('who');
    who.value = saved;
    const join = () => {
      const n = name.value.trim();
      try {
        localStorage.setItem(NAME_KEY, n);
      } catch {
        /* ignore */
      }
      q('error').textContent = '';
      actions.join(n);
    };
    q('join').addEventListener('click', join);
    name.addEventListener('keydown', (e) => e.key === 'Enter' && join());
    q('find').addEventListener('click', () => who.value.trim() && actions.records(who.value.trim()));
    who.addEventListener('keydown', (e) => e.key === 'Enter' && who.value.trim() && actions.records(who.value.trim()));
    q('top').addEventListener('click', () => actions.top());
  }

  setOnline(on: boolean): void {
    this.online = on;
    this.render();
  }

  setLobby(playing: number): void {
    this.playing = playing;
    this.render();
  }

  refused(r: RefuseReason): void {
    this.root.querySelector('[data-k="error"]')!.textContent = REFUSED[r];
  }

  showRecords(title: string, rows: RecordRow[], withName: boolean): void {
    const t = this.root.querySelector('[data-k="table"]')!;
    if (!rows.length) {
      t.innerHTML = `<p class="sub">${esc(title)}：沒有紀錄</p>`;
      return;
    }
    const best = Math.max(...rows.map((r) => r.score));
    t.innerHTML = `<p class="sub">${esc(title)}${withName ? '' : `（共 ${rows.length} 次，最高 ${best} 分）`}</p><table><tr>${withName ? '<th>名稱</th>' : ''}<th>分數</th><th>擊殺</th><th>擊殺電腦</th><th>死亡</th><th>爆頭</th><th>時長</th><th>日期</th></tr>${rows
      .map(
        (r) =>
          `<tr>${withName ? `<td>${esc(r.name)}</td>` : ''}<td>${r.score}</td><td>${r.kills}</td><td>${r.botKills}</td><td>${r.deaths}</td><td>${r.headshots}</td><td>${minutes(r)} 分</td><td>${date(r.leftAt)}</td></tr>`,
      )
      .join('')}</table>`;
  }

  show(on: boolean): void {
    this.root.style.display = on ? '' : 'none';
  }

  private render(): void {
    const status = this.root.querySelector('[data-k="status"]')!;
    const join = this.root.querySelector<HTMLButtonElement>('[data-k="join"]')!;
    if (!this.online) {
      status.textContent = '連線中…';
      join.disabled = true;
      return;
    }
    const full = this.playing >= MAX_PLAYERS;
    status.textContent = this.playing === 0 ? '目前沒有遊戲' : full ? `遊戲進行中・已滿（${this.playing}／${MAX_PLAYERS}）` : `遊戲進行中・${this.playing}／${MAX_PLAYERS} 名玩家`;
    join.textContent = this.playing === 0 ? '開始遊戲' : '加入遊戲';
    join.disabled = full;
  }
}
