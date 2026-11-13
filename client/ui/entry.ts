// The entry screen (預備區, 企劃 三): nickname, whether a game is running, play or watch (觀戰), and the
// records by name.

import { MAX_PLAYERS, MAX_WATCHERS, NAME_MAX, NAME_MIN, VERSION } from '../../shared/constants';
import type { RecordRow, RefuseReason } from '../../shared/protocol';
import { KEYS, keyLabel, type Action } from '../game/input';

const NAME_KEY = 'rustfall.name';
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const date = (ms: number) => new Date(ms).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const minutes = (r: RecordRow) => Math.max(1, Math.round((r.leftAt - r.joinedAt) / 60000));

const REFUSED: Record<RefuseReason, string> = {
  full: `房間已滿（${MAX_PLAYERS} 人），有人離開後才能加入`,
  name: '房間裡已經有人用這個名稱，請換一個',
  badname: `名稱要 ${NAME_MIN}–${NAME_MAX} 個字`,
  nogame: '目前沒有遊戲可看',
  watchfull: `觀戰人數已滿（${MAX_WATCHERS} 人）`,
  maint: '伺服器維護更新中，請稍後再來',
};

export class Entry {
  readonly root = document.createElement('div');
  private playing = 0;
  private watching = 0;
  private maint = false;
  private online = false;

  constructor(
    parent: HTMLElement,
    actions: { join: (name: string) => void; watch: (name: string) => void; records: (name: string) => void; top: () => void },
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
        <div class="choose"><button class="primary" data-k="join" disabled>參戰</button><button data-k="watch" disabled>觀戰</button></div>
        <p class="error" data-k="error"></p>
        <details class="keys"><summary>操作說明</summary>
          <p>${keysHelp()}<br>
          走向梯子即可往上爬；被擊倒 6 秒後重新選降落點。按鍵可在遊戲中的 Esc 選單裡改。<br>
          ${watchHelp()}</p>
        </details>
        <details class="keys"><summary>素材來源與授權</summary>
          <ul class="credits">
            <li>玩家角色〈<a href="https://sketchfab.com/3d-models/military-1-us-f1be5672670d428887eea3b36a6582b0" target="_blank" rel="noopener">MILITARY 1 US</a>〉catOS-catOS，CC BY 4.0</li>
            <li>電腦敵人〈<a href="https://sketchfab.com/3d-models/terrorist-ccce1abd9086451da3bed9ec30c82c37" target="_blank" rel="noopener">terrorist</a>〉bumstrum，CC BY 4.0</li>
            <li>狙擊槍〈<a href="https://sketchfab.com/3d-models/sniper-ac84ffacbbb34504a528446e241465f6" target="_blank" rel="noopener">Sniper</a>〉bumstrum，CC BY 4.0</li>
            <li>手槍與手臂〈<a href="https://sketchfab.com/models/30d1b612b2334a8294b02692b8c10cf1" target="_blank" rel="noopener">animated pistol</a>〉bumstrum，CC BY 4.0</li>
            <li>以上模型已轉檔、縮減並重新產生貼圖；角色動作來自 Adobe Mixamo</li>
            <li>道具、材質貼圖、天空：<a href="https://polyhaven.com" target="_blank" rel="noopener">Poly Haven</a>（CC0）</li>
            <li>音效：<a href="https://freesound.org" target="_blank" rel="noopener">Freesound</a> 各作者（CC0）、rubberduck〈100 CC0 SFX #2〉（CC0）</li>
          </ul>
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
    const go = (how: 'join' | 'watch') => {
      const n = name.value.trim();
      try {
        localStorage.setItem(NAME_KEY, n);
      } catch {
        /* ignore */
      }
      q('error').textContent = '';
      actions[how](n);
    };
    q('join').addEventListener('click', () => go('join'));
    q('watch').addEventListener('click', () => go('watch'));
    name.addEventListener('keydown', (e) => e.key === 'Enter' && !q<HTMLButtonElement>('join').disabled && go('join'));
    q('find').addEventListener('click', () => who.value.trim() && actions.records(who.value.trim()));
    who.addEventListener('keydown', (e) => e.key === 'Enter' && who.value.trim() && actions.records(who.value.trim()));
    q('top').addEventListener('click', () => actions.top());
  }

  setOnline(on: boolean): void {
    this.online = on;
    this.render();
  }

  setLobby(playing: number, watching: number, maint: boolean): void {
    this.playing = playing;
    this.watching = watching;
    this.maint = maint;
    this.render();
  }

  refused(r: RefuseReason): void {
    this.notice(REFUSED[r]);
  }

  /** A line under the buttons (a refusal, or why watching stopped). */
  notice(text: string): void {
    this.root.querySelector('[data-k="error"]')!.textContent = text;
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
    const watch = this.root.querySelector<HTMLButtonElement>('[data-k="watch"]')!;
    if (!this.online) {
      status.textContent = '連線中…';
      join.disabled = watch.disabled = true;
      return;
    }
    if (this.maint) {
      status.textContent = '伺服器維護更新中，暫時無法加入或觀戰';
      join.disabled = watch.disabled = true;
      return;
    }
    const full = this.playing >= MAX_PLAYERS;
    const watchers = this.watching ? `・${this.watching} 人觀戰` : '';
    status.textContent = this.playing === 0 ? '目前沒有遊戲（開始遊戲後才能觀戰）' : full ? `遊戲進行中・已滿（${this.playing}／${MAX_PLAYERS}）${watchers}` : `遊戲進行中・${this.playing}／${MAX_PLAYERS} 名玩家${watchers}`;
    join.textContent = this.playing === 0 ? '參戰（開始遊戲）' : '參戰';
    join.disabled = full;
    watch.disabled = this.playing === 0 || this.watching >= MAX_WATCHERS;
    watch.title = this.playing === 0 ? '目前沒有遊戲可看' : this.watching >= MAX_WATCHERS ? `觀戰人數已滿（${MAX_WATCHERS} 人）` : '';
  }
}

/** The spectator's controls (觀戰), from the current key bindings. */
function watchHelp(): string {
  const k = (a: Action) => esc(keyLabel(KEYS[a]));
  return `觀戰：滑鼠左／右鍵 換玩家・${k('watchView')} 玩家視角／上帝模式・${k('watchMap')} 全圖（點一下飛過去）・${k('watchCursor')} 鎖定／釋放滑鼠・上帝模式用移動鍵飛行，${k('jump')}／${k('crouch')} 上下、${k('sprint')} 加速`;
}

/** The controls, from the current key bindings. */
function keysHelp(): string {
  const k = (a: Action) => esc(keyLabel(KEYS[a]));
  return [
    `${k('forward')}${k('left')}${k('back')}${k('right')} 移動・${k('jump')} 跳（對著矮牆按住可攀上）・${k('crouch')} 蹲・${k('sprint')} 衝刺（開鏡時為屏息）`,
    `滑鼠左鍵 射擊・按住右鍵 狙擊槍開鏡・${k('pistol')}／${k('sniper')} 或滾輪 換槍・${k('reload')} 換彈・${k('rank')} 排名・Esc 選單`,
    `${k('interact')} 拿補血包（櫃子要按住）・${k('use')} 使用補血包`,
  ].join('<br>');
}
