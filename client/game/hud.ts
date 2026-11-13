// The in-game screen (企劃 九): crosshair or scope, ammo, one line of rank and score, the kill feed,
// damage shown as a red edge instead of a health bar, hit markers, and the overlays (drop map, death,
// ranking, pause menu with settings). Spectators (觀戰) also get a line of what they watch, names over
// heads in the free camera, and a whole-map view with everyone on it.

import { RULES, type WeaponId } from '../../shared/constants';
import type { RankRow } from '../../shared/protocol';
import type { Carry } from '../../shared/sim/weapons';
import type { Settings } from '../settings';
import { ACTION_LABELS, KEYS, RESERVED, bindKey, keyLabel, resetKeys, type Action } from './input';
import { drawMap, mapToWorld, worldToMap } from './minimap';

const ZONE_NAME = { head: '爆頭', torso: '身軀', arm: '手部', leg: '腿部' } as const;
const DROP_PX = 560;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** How a carried item shows in its slot. */
const CARRY_LABEL: Record<Carry, string> = { pack: '<b class="red">＋</b>補血包', shield: '<b class="blue">◈</b>護盾' };

export class Hud {
  readonly root: HTMLDivElement;
  private readonly el: Record<string, HTMLElement> = {};
  private feed: { html: string; until: number }[] = [];
  private hitUntil = 0;
  private hitHead = false;
  private hurt = 0;
  private hurtDirs: { a: number; until: number }[] = [];
  /** Called with a picked drop point; returns why it cannot be had (the map stays open), or null. */
  private dropPick: ((x: number, z: number) => string | null) | null = null;
  private chosen: { x: number; z: number } | null = null;
  /** The spectator's whole map: the map drawn once, and what to do with a click on it. */
  private readonly watchBase = drawMap(DROP_PX);
  private watchPick: ((x: number, z: number) => void) | null = null;

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'hud';
    this.root.innerHTML = `
      <div class="vignette" data-k="vignette"></div>
      <div class="fade" data-k="fade"></div>
      <div class="dirs" data-k="dirs"></div>
      <div class="cross" data-k="cross"><i></i><i></i><i></i><i></i></div>
      <div class="hitmark" data-k="hitmark"><i></i><i></i><i></i><i></i></div>
      <div class="scope" data-k="scope"><div class="lens"><div class="h"></div><div class="v"></div><div class="mark m150"><span>150</span></div><div class="mark m200"><span>200</span></div></div></div>
      <div class="rankline" data-k="rankline"></div>
      <div class="feed" data-k="feed"></div>
      <div class="ammo" data-k="ammo"></div>
      <div class="pack" data-k="pack"></div>
      <div class="prompt" data-k="prompt"><span data-k="prompttext"></span><i data-k="promptbar"></i></div>
      <div class="center" data-k="center"></div>
      <div class="tags" data-k="tags"></div>
      <div class="watchbar" data-k="watchbar"></div>
      <div class="maint" data-k="maint"></div>
      <div class="overlay death" data-k="death"></div>
      <div class="overlay dropmap" data-k="dropmap">
        <h2>點地圖選擇降落點</h2>
        <p class="sub">只能降落在露天處；選定後不可更改。降落中無敵，落地有 1 秒保護。</p>
        <div class="mapwrap" data-k="mapwrap"></div>
        <p class="sub" data-k="dropnote"></p>
      </div>
      <div class="overlay watchmap" data-k="watchmap">
        <h2>全圖</h2>
        <p class="sub" data-k="watchkeys"></p>
        <div class="mapwrap"><canvas class="bigmap" data-k="watchcanvas" width="${DROP_PX}" height="${DROP_PX}"></canvas></div>
      </div>
      <div class="overlay rank" data-k="rank"></div>
      <div class="overlay menu" data-k="menu"></div>
      <div class="overlay loading" data-k="loading"><div><div class="bar"><i data-k="loadbar"></i></div><small>載入地圖與模型…</small></div></div>
      <div class="overlay click" data-k="click"><div>點畫面開始操作<small data-k="clickhint"></small></div></div>`;
    for (const n of this.root.querySelectorAll<HTMLElement>('[data-k]')) this.el[n.dataset.k!] = n;
    parent.append(this.root);

    const map = drawMap(DROP_PX);
    map.className = 'bigmap';
    this.el.mapwrap!.append(map);
    const pin = document.createElement('div');
    pin.className = 'pin';
    this.el.mapwrap!.append(pin);
    map.addEventListener('click', (e) => {
      if (!this.dropPick || this.chosen) return;
      const r = map.getBoundingClientRect();
      const u = ((e.clientX - r.left) / r.width) * DROP_PX;
      const v = ((e.clientY - r.top) / r.height) * DROP_PX;
      const w = mapToWorld(DROP_PX, u, v);
      const refused = this.dropPick(w.x, w.z);
      this.el.dropnote!.classList.toggle('warn', !!refused);
      if (refused) {
        this.el.dropnote!.textContent = refused;
        pin.style.display = 'none';
        return;
      }
      this.chosen = w;
      pin.style.left = `${(u / DROP_PX) * 100}%`;
      pin.style.top = `${(v / DROP_PX) * 100}%`;
      pin.style.display = 'block';
      this.el.dropnote!.textContent = '降落點已選定，空投中…';
    });
    this.el.mapwrap!.dataset.pin = '';

    const watchMap = this.el.watchcanvas as HTMLCanvasElement;
    watchMap.addEventListener('click', (e) => {
      const r = watchMap.getBoundingClientRect();
      const w = mapToWorld(DROP_PX, ((e.clientX - r.left) / r.width) * DROP_PX, ((e.clientY - r.top) / r.height) * DROP_PX);
      this.watchPick?.(w.x, w.z);
    });
  }

  /** Black screen over the view (the simple air drop), 0..1. */
  fade(alpha: number): void {
    this.el.fade!.style.opacity = alpha.toFixed(3);
  }

  /** Loading bar while the map loads (0..1), hidden with null. */
  loading(f: number | null): void {
    this.el.loading!.classList.toggle('on', f !== null);
    if (f !== null) this.el.loadbar!.style.width = `${Math.round(f * 100)}%`;
  }

  appendMinimap(c: HTMLCanvasElement): void {
    this.root.append(c);
  }

  // ---- overlays -----------------------------------------------------------------------------

  showDropMap(onPick: (x: number, z: number) => string | null): void {
    this.dropPick = onPick;
    this.chosen = null;
    (this.el.mapwrap!.querySelector('.pin') as HTMLElement).style.display = 'none';
    this.el.dropnote!.textContent = '';
    this.el.dropnote!.classList.remove('warn');
    this.el.dropmap!.classList.add('on');
  }

  hideDropMap(): void {
    this.dropPick = null;
    this.el.dropmap!.classList.remove('on');
  }

  get dropMapOpen(): boolean {
    return this.el.dropmap!.classList.contains('on');
  }

  /** The death screen; `who` names the player watched (觀戰) when it is not the viewer's own death. */
  showDeath(killer: string | null, how: string, secondsLeft: number, who?: string): void {
    const d = this.el.death!;
    d.classList.add('on');
    const title = who ? `${esc(who)} 被擊倒了` : '你被擊倒了';
    const sub = who ? '倒數結束後他會重新選擇降落點' : '倒數結束後重新選擇降落點，滿血重生';
    d.innerHTML = `<div><h2>${title}</h2><p>${killer ? `擊倒者：${esc(killer)}・${how}` : esc(how)}</p><p class="big">${Math.ceil(secondsLeft)}</p><p class="sub">${sub}</p></div>`;
  }

  hideDeath(): void {
    this.el.death!.classList.remove('on');
  }

  setClickPrompt(on: boolean): void {
    if (on && !this.el.click!.classList.contains('on')) this.el.clickhint!.textContent = `Esc 開選單・${keyLabel(KEYS.rank)} 排名`;
    this.el.click!.classList.toggle('on', on);
  }

  showRank(on: boolean, rows: RankRow[], me: number | null, watchers: string[] = []): void {
    const r = this.el.rank!;
    r.classList.toggle('on', on);
    if (!on) return;
    r.innerHTML = `<div class="table"><h2>排名</h2><table><tr><th>#</th><th>名稱</th><th>分數</th><th>擊殺</th><th>擊殺電腦</th><th>死亡</th><th>爆頭</th></tr>${rows
      .map(
        (x, i) =>
          `<tr class="${x.id === me ? 'me' : ''}"><td>${i + 1}</td><td>${esc(x.name)}</td><td>${x.score}</td><td>${x.kills}</td><td>${x.botKills}</td><td>${x.deaths}</td><td>${x.headshots}</td></tr>`,
      )
      .join('')}</table>${watchers.length ? `<p class="sub watchers">觀戰中：${watchers.map(esc).join('、')}</p>` : ''}</div>`;
  }

  /** The maintenance warning at the top (null: none). */
  maint(html: string | null): void {
    const m = this.el.maint!;
    m.style.display = html ? 'block' : 'none';
    if (html && m.innerHTML !== html) m.innerHTML = html;
  }

  // ---- watching (觀戰) ------------------------------------------------------------------------

  /** The line at the top saying who is watched and the keys (null: not watching). */
  watchBar(html: string | null): void {
    const b = this.el.watchbar!;
    b.style.display = html ? 'block' : 'none';
    if (html && b.innerHTML !== html) b.innerHTML = html;
  }

  /** Names over heads, at screen positions in pixels (the free camera). */
  tags(list: { x: number; y: number; text: string; bot: boolean }[]): void {
    this.el.tags!.innerHTML = list.map((t) => `<span class="${t.bot ? 'bot' : ''}" style="left:${t.x.toFixed(0)}px;top:${t.y.toFixed(0)}px">${esc(t.text)}</span>`).join('');
  }

  /** The whole map with everyone on it; a click on it calls `onPick` with the place. */
  showWatchMap(on: boolean, keys = '', onPick: ((x: number, z: number) => void) | null = null): void {
    this.watchPick = on ? onPick : null;
    this.el.watchkeys!.textContent = keys;
    this.el.watchmap!.classList.toggle('on', on);
  }

  get watchMapOpen(): boolean {
    return this.el.watchmap!.classList.contains('on');
  }

  /** Redraws the whole map: players (named), computer enemies, the crate, and the camera. */
  drawWatchMap(bodies: { x: number; z: number; name: string; bot: boolean; followed: boolean }[], crate: { x: number; z: number } | null, cam: { x: number; z: number; yaw: number }): void {
    const g = (this.el.watchcanvas as HTMLCanvasElement).getContext('2d')!;
    g.drawImage(this.watchBase, 0, 0);
    if (crate) {
      const { u, v } = worldToMap(DROP_PX, crate.x, crate.z);
      g.fillStyle = '#78c8ff';
      g.strokeStyle = '#1b1b1b';
      g.fillRect(u - 6, v - 6, 12, 12);
      g.strokeRect(u - 6, v - 6, 12, 12);
    }
    g.font = '13px system-ui, sans-serif';
    g.textAlign = 'center';
    for (const b of bodies) {
      const { u, v } = worldToMap(DROP_PX, b.x, b.z);
      g.fillStyle = b.bot ? '#e0533f' : b.followed ? '#ffe27a' : '#f2f2f2';
      g.strokeStyle = '#1b1b1b';
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(u, v, b.bot ? 4 : 6, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      if (b.bot) continue;
      g.lineWidth = 3;
      g.strokeText(b.name, u, v - 10);
      g.fillText(b.name, u, v - 10);
    }
    // the camera: a hollow arrow the way it looks
    const { u, v } = worldToMap(DROP_PX, cam.x, cam.z);
    g.save();
    g.translate(u, v);
    g.rotate(-cam.yaw);
    g.strokeStyle = '#ffe27a';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(0, -10);
    g.lineTo(7, 7);
    g.lineTo(0, 3);
    g.lineTo(-7, 7);
    g.closePath();
    g.stroke();
    g.restore();
  }

  /** Pause menu with settings; `onChange` saves, `onLeave` exits the game. */
  showMenu(on: boolean, s: Settings, onChange: (s: Settings) => void, onResume: () => void, onLeave: () => void, leaveLabel = '離開遊戲（分數寫入戰績）'): void {
    const m = this.el.menu!;
    m.classList.toggle('on', on);
    if (!on) return;
    m.innerHTML = `<div class="panel">
      <h2>暫停</h2>
      <label>滑鼠靈敏度 <input type="range" min="0.2" max="3" step="0.05" data-s="sens" value="${s.sens}"><output></output></label>
      <label>開鏡靈敏度 <input type="range" min="0.5" max="1.5" step="0.05" data-s="scopeSens" value="${s.scopeSens}"><output></output></label>
      <label>視野 FOV <input type="range" min="70" max="110" step="1" data-s="fov" value="${s.fov}"><output></output></label>
      <label>鏡頭震動 <input type="range" min="0" max="1" step="0.05" data-s="shake" value="${s.shake}"><output></output></label>
      <label>音量 <input type="range" min="0" max="1" step="0.05" data-s="volume" value="${s.volume}"><output></output></label>
      <label>空投動畫 <select data-s="dropAnim"><option value="full">完整</option><option value="simple">簡化（淡出淡入）</option></select></label>
      <label class="row"><input type="checkbox" data-s="sprintFov" ${s.sprintFov ? 'checked' : ''}> 衝刺時視野拉伸</label>
      <label class="row"><input type="checkbox" data-s="blood" ${s.blood ? 'checked' : ''}> 顯示血跡</label>
      <label class="row"><input type="checkbox" data-s="watchCursor" ${s.watchCursor ? 'checked' : ''}> 觀戰時不鎖定滑鼠（游標可移到其他視窗；上帝模式按住滑鼠拖曳轉向）</label>
      <details class="keymap"><summary>按鍵設定（點按鍵後按下新的鍵）</summary><div data-k="keymap"></div><button data-a="resetkeys">恢復預設按鍵</button></details>
      <label>畫質 <select data-s="quality"><option value="auto">自動</option><option value="low">低</option><option value="mid">中</option><option value="high">高</option></select></label>
      <p class="sub">畫質在下次進入遊戲時生效。</p>
      <div class="buttons"><button data-a="resume">繼續</button><button data-a="leave" class="danger">${leaveLabel}</button></div>
    </div>`;
    for (const sel of m.querySelectorAll<HTMLSelectElement>('select')) sel.value = String(s[sel.dataset.s as 'dropAnim' | 'quality']);
    const show = () => {
      for (const i of m.querySelectorAll<HTMLInputElement>('input[type=range]')) {
        const o = i.nextElementSibling as HTMLOutputElement;
        o.textContent = i.dataset.s === 'fov' ? `${i.value}°` : i.dataset.s === 'shake' || i.dataset.s === 'volume' ? `${Math.round(Number(i.value) * 100)}%` : `${Number(i.value).toFixed(2)}×`;
      }
    };
    show();
    m.oninput = (e) => {
      const t = e.target as HTMLInputElement | HTMLSelectElement;
      const key = t.dataset.s as keyof Settings | undefined;
      if (!key) return;
      const next = { ...s } as Record<string, unknown>;
      next[key] = t instanceof HTMLInputElement && t.type === 'checkbox' ? t.checked : t instanceof HTMLSelectElement ? t.value : Number(t.value);
      Object.assign(s, next);
      onChange(s);
      show();
    };
    const keymap = m.querySelector<HTMLElement>('[data-k="keymap"]')!;
    const drawKeys = () => {
      keymap.innerHTML = (Object.keys(ACTION_LABELS) as Action[]).map((a) => `<label class="key"><span>${ACTION_LABELS[a]}</span><button data-bind="${a}">${esc(keyLabel(KEYS[a]))}</button></label>`).join('');
    };
    drawKeys();
    m.onclick = (e) => {
      const t = e.target as HTMLElement;
      const a = t.dataset.a;
      if (a === 'resume') onResume();
      if (a === 'leave') onLeave();
      if (a === 'resetkeys') {
        resetKeys();
        drawKeys();
      }
      const action = t.dataset.bind as Action | undefined;
      if (action) {
        // the next key press becomes the binding (Esc cancels; reserved keys are skipped)
        t.textContent = '按下新的鍵…';
        const grab = (k: KeyboardEvent) => {
          k.preventDefault();
          k.stopImmediatePropagation();
          if (k.code !== 'Escape' && RESERVED.test(k.code)) return;
          removeEventListener('keydown', grab, true);
          if (k.code !== 'Escape') bindKey(action, k.code);
          drawKeys();
        };
        addEventListener('keydown', grab, true);
      }
    };
  }

  // ---- per-frame --------------------------------------------------------------------------

  kill(html: string, now: number): void {
    this.feed.push({ html, until: now + 5000 });
    if (this.feed.length > 4) this.feed.shift();
  }

  hit(head: boolean, now: number): void {
    this.hitUntil = now + 180;
    this.hitHead = head;
  }

  /** Took damage from a direction (angle relative to where the player looks, radians). */
  hurtFrom(angle: number, now: number): void {
    this.hurtDirs.push({ a: angle, until: now + 900 });
    this.hurt = 1;
  }

  frame(
    now: number,
    s: {
      hp: number;
      weapon: WeaponId | null;
      ammo: number;
      reloading: boolean;
      scoped: boolean;
      spreadPx: number;
      /** Crosshair offset from the centre, pixels (the pistol's drift). */
      crossX: number;
      crossY: number;
      rankText: string;
      center: string;
      /** The item slots (null: empty) and the selected one; a shield's hits left; a vest on; the most health there can be. */
      items: (Carry | null)[];
      sel: number;
      guard: number;
      vest: boolean;
      maxHp: number;
      /** A line near the centre (pick up a pack, using one) with a progress bar 0..1, or null. */
      prompt: { text: string; progress: number | null } | null;
      /** Scope drop marks, pixels below the centre. */
      marks: { m150: number; m200: number };
    },
  ): void {
    const e = this.el;
    e.rankline!.textContent = s.rankText;
    this.feed = this.feed.filter((f) => f.until > now);
    e.feed!.innerHTML = this.feed.map((f) => `<div>${f.html}</div>`).join('');
    e.ammo!.innerHTML = s.weapon ? `<b>${RULES.weapons[s.weapon].name}</b> ${s.reloading ? '<span class="rl">換彈中</span>' : `${s.ammo} / ${RULES.weapons[s.weapon].magazine}`}` : '';
    e.center!.textContent = s.center;
    e.pack!.innerHTML = this.gear(s);
    e.prompt!.style.display = s.prompt ? 'block' : 'none';
    if (s.prompt) {
      e.prompttext!.textContent = s.prompt.text;
      e.promptbar!.style.display = s.prompt.progress === null ? 'none' : 'block';
      if (s.prompt.progress !== null) e.promptbar!.style.width = `${Math.round(s.prompt.progress * 100)}%`;
    }
    // crosshair: pistol only, hollow, opens with the spread (企劃 九: no centre dot)
    const showCross = s.weapon === 'pistol';
    e.cross!.style.display = showCross ? 'block' : 'none';
    if (showCross) {
      e.cross!.style.setProperty('--gap', `${Math.max(6, s.spreadPx)}px`);
      e.cross!.style.transform = `translate(${s.crossX.toFixed(1)}px, ${s.crossY.toFixed(1)}px)`;
    }
    e.scope!.style.display = s.scoped ? 'block' : 'none';
    if (s.scoped) {
      e.scope!.style.setProperty('--m150', `${s.marks.m150.toFixed(1)}px`);
      e.scope!.style.setProperty('--m200', `${s.marks.m200.toFixed(1)}px`);
    }
    e.hitmark!.style.display = now < this.hitUntil ? 'block' : 'none';
    e.hitmark!.classList.toggle('head', this.hitHead);
    // damage: the screen edge reddens with missing health, and flashes when hit
    this.hurt = Math.max(0, this.hurt - 0.03);
    const missing = 1 - Math.max(0, s.hp) / s.maxHp;
    e.vignette!.style.opacity = String(Math.min(0.95, missing * 0.8 + this.hurt * 0.5));
    e.vignette!.style.filter = `saturate(${1 - missing * 0.5})`;
    this.hurtDirs = this.hurtDirs.filter((d) => d.until > now);
    e.dirs!.innerHTML = this.hurtDirs.map((d) => `<i style="transform: rotate(${(-d.a * 180) / Math.PI}deg); opacity:${Math.min(1, (d.until - now) / 500)}"></i>`).join('');
  }

  /** The items corner: the shield's hits and the vest, then the slots (the selected one lit) and the key. */
  private gear(s: { weapon: WeaponId | null; items: (Carry | null)[]; sel: number; guard: number; vest: boolean }): string {
    if (!s.weapon) return '';
    const lines: string[] = [];
    if (s.guard > 0) lines.push(`<div class="line"><b class="blue">◈</b>護盾 <span class="pips">${Array.from({ length: RULES.shield.hits }, (_, i) => `<i class="${i < s.guard ? '' : 'off'}"></i>`).join('')}</span></div>`);
    if (s.vest) lines.push('<div class="line"><b class="green">▣</b>防彈背心</div>');
    if (s.items.some((c) => c)) {
      const slots = s.items.map((c, i) => `<span class="slot ${i === s.sel && c ? 'sel' : ''}">${c ? CARRY_LABEL[c] : '—'}</span>`).join('');
      lines.push(`<div class="line">${slots} <kbd>${esc(keyLabel(KEYS.use))}</kbd></div>`);
    }
    return lines.join('');
  }

  /** Marks where the player will land on the drop map (after picking). */
  markDrop(x: number, z: number): void {
    const { u, v } = worldToMap(DROP_PX, x, z);
    const pin = this.el.mapwrap!.querySelector('.pin') as HTMLElement;
    pin.style.left = `${(u / DROP_PX) * 100}%`;
    pin.style.top = `${(v / DROP_PX) * 100}%`;
    pin.style.display = 'block';
  }

  dispose(): void {
    this.root.remove();
  }
}

export { ZONE_NAME };
