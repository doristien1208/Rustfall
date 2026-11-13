// One stay in the game room: renders the world from the player's eyes, predicts the player's own
// moves and shots, draws everyone else from server snapshots (interpolated a little in the past), and
// runs the overlays (drop map, death, ranking, pause menu). A spectator (觀戰) gets the same view without
// a player of its own: through a player's eyes (from the snapshots, with that player's own state the
// server sends along), or from a free camera that flies through walls.

import * as THREE from 'three';
import { DT, RULES, TICK_HZ, type WeaponId } from '../../shared/constants';
import type { Vec3 } from '../../shared/map/geom';
import { MAP_HALF } from '../../shared/map/layout';
import type { BodySnap, SelfSnap, Snapshot } from '../../shared/net/snapshot';
import { EXPLOSIVES, LIGHT_PROPS } from '../../shared/map/items';
import { BIT, WEAPON_CODE, type PackedInput, type RankRow, type S2C } from '../../shared/protocol';
import { rayWorld } from '../../shared/sim/collide';
import { DROP_NUDGE, isSprinting, landingSpot, maxHp, type GameEvent, type ItemKind, type ItemState, type KillCause, type PlayerInput } from '../../shared/sim/game';
import { basis, eyeOf, lookDir } from '../../shared/sim/move';
import { spreadDir, spreadOf } from '../../shared/sim/weapons';
import type { Net } from '../net';
import { saveSettings, type Settings } from '../settings';
import { Assets } from './assets';
import { Sound } from './audio';
import { Effects } from './effects';
import { FigureKit, type Figure } from './figures';
import { Hud, ZONE_NAME } from './hud';
import { Input, KEYS, keyLabel } from './input';
import { Minimap } from './minimap';
import { Playback } from './playback';
import { Predictor } from './predict';
import { stepAt, surfaceAt } from './surfaces';
import { FrameGovernor, presetOf } from './quality';
import { ViewModel } from './viewmodel';
import { buildWorld, type World } from './world';

const BASE_SENS = 0.0022; // radians per pixel at sensitivity 1
const SCOPE_ZOOM = RULES.weapons.sniper.zoom;
const SN = RULES.weapons.sniper;
/** Bullet drop below the line of the barrel after `d` metres. */
const dropAt = (d: number) => 0.5 * SN.gravity * (d / SN.muzzleSpeed) ** 2;
/** The scope is zeroed at 100 m (企劃 四): the barrel points this much above the line of sight. */
const ZERO = Math.atan(dropAt(100) / 100);
/** How far below the crosshair a bullet lands at `d` metres, as an angle. */
const markAngle = (d: number) => Math.atan((dropAt(d) - d * Math.tan(ZERO)) / d);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/**
 * A click a moment before the gun is ready is kept this long (seconds) and fires as soon as it can.
 * Without it, clicking faster than the pistol fires (every 0.18 s) threw away every early click: six
 * clicks a second gave three shots (measured 2026-11-13, when the pistol felt hard to kill with).
 */
const FIRE_BUFFER = 0.2;
/** The spectator's free camera (上帝模式): flying speed (three times with the sprint key) and height limits, m. */
const FLY = { speed: 12, fast: 3, low: 0.5, high: 80 } as const;
const CAUSE_NAME: Record<KillCause, string> = { pistol: RULES.weapons.pistol.name, sniper: RULES.weapons.sniper.name, blast: '爆炸', fire: '燃燒' };

/** What an item on the ground is called in the prompts. */
const ITEM_NAME: Record<ItemKind, string> = { pack: '補血包', shield: '護盾', vest: '防彈背心', crate: '補給箱' };

/**
 * An item on the ground: a first-aid kit (a red case with a white cross), a shield (a glowing blue
 * hexagon on a stand), a vest (an olive plate carrier), or a supply crate (a strapped wooden box under
 * a parachute, named `chute`, while it falls).
 */
function itemMesh(kind: ItemKind): THREE.Group {
  const g = new THREE.Group();
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    g.add(m);
    return m;
  };
  if (kind === 'pack') {
    add(new THREE.BoxGeometry(0.34, 0.14, 0.24), new THREE.MeshStandardMaterial({ color: '#b8261d', roughness: 0.55, emissive: '#3a0704' }), 0, 0.07, 0);
    const white = new THREE.MeshStandardMaterial({ color: '#f2efe8', roughness: 0.6 });
    for (const [w, d] of [[0.16, 0.05], [0.05, 0.16]] as const) add(new THREE.BoxGeometry(w, 0.01, d), white, 0, 0.145, 0);
    g.rotation.y = 0.4;
  } else if (kind === 'shield') {
    const hex = add(new THREE.CylinderGeometry(0.28, 0.28, 0.05, 6), new THREE.MeshStandardMaterial({ color: '#4aa3ff', emissive: '#1f6fd6', emissiveIntensity: 0.9, roughness: 0.3, transparent: true, opacity: 0.85 }), 0, 0.45, 0);
    hex.rotation.x = Math.PI / 2;
    add(new THREE.CylinderGeometry(0.12, 0.16, 0.2, 6), new THREE.MeshStandardMaterial({ color: '#3b4148', roughness: 0.6 }), 0, 0.1, 0);
  } else if (kind === 'vest') {
    const olive = new THREE.MeshStandardMaterial({ color: '#56603f', roughness: 0.85, emissive: '#151a0c' });
    add(new THREE.BoxGeometry(0.5, 0.08, 0.6), olive, 0, 0.04, 0);
    for (const x of [-0.16, 0.16]) add(new THREE.BoxGeometry(0.1, 0.05, 0.22), olive, x, 0.1, -0.24);
    add(new THREE.BoxGeometry(0.36, 0.05, 0.16), new THREE.MeshStandardMaterial({ color: '#3d4430', roughness: 0.9 }), 0, 0.1, 0.12);
  } else {
    add(new THREE.BoxGeometry(1, 0.75, 1), new THREE.MeshStandardMaterial({ color: '#8a6a45', roughness: 0.8 }), 0, 0.375, 0);
    const strap = new THREE.MeshStandardMaterial({ color: '#2f6fa8', roughness: 0.6, emissive: '#0d2a45' });
    add(new THREE.BoxGeometry(1.02, 0.77, 0.12), strap, 0, 0.375, 0);
    add(new THREE.BoxGeometry(0.12, 0.77, 1.02), strap, 0, 0.375, 0);
    const canopy = new THREE.Mesh(new THREE.SphereGeometry(2.4, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2.6), new THREE.MeshStandardMaterial({ color: '#d9d2c2', side: THREE.DoubleSide, roughness: 0.9 }));
    canopy.name = 'chute';
    canopy.position.y = 5;
    g.add(canopy);
  }
  return g;
}

/** The shell round a body whose shield is on (others see it; the player sees the pips). */
const GUARD_GEO = new THREE.SphereGeometry(0.75, 20, 12).scale(1, 1.35, 1);
const GUARD_MAT = new THREE.MeshBasicMaterial({ color: '#5fb0ff', transparent: true, opacity: 0.16, depthWrite: false });
const lerpAngle = (a: number, b: number, k: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;

export class GameView {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly input: Input;
  private readonly hud: Hud;
  private readonly minimap = new Minimap(180);
  private readonly view: ViewModel;
  private readonly fx: Effects;
  private readonly predict = new Predictor();
  private readonly playback = new Playback();
  private readonly figures = new Map<number, Figure>();
  private snaps: Snapshot[] = [];
  private rank: RankRow[] = [];
  private yaw = 0;
  private pitch = 0;
  private seq = 0;
  private acc = 0;
  private last = performance.now();
  private raf = 0;
  private zoom = 0; // 0 = normal view, 1 = fully scoped
  private fade = 0; // simple air drop: black screen 0..1
  private wantWeapon: WeaponId | null = null;
  private reloadPressed = false;
  /** Until when (performance.now() ms) a click is still waiting to fire (see FIRE_BUFFER). */
  private fireUntil = 0;
  private usePressed = false;
  /** Slot to select with the next input; and whether the wheel turned while the use key was held. */
  private wantSlot: number | null = null;
  private useTurned = false;
  /** The map's changeable things: explosives gone, items lying about (and their meshes; none in a cabinet). */
  private readonly gone = new Set<number>();
  private readonly items = new Map<number, { item: ItemState; mesh: THREE.Group | null; landed: boolean }>();
  /** Shells round the bodies with a shield on. */
  private readonly guards = new Map<number, THREE.Mesh>();
  /** Light props as the server last sent them, and as drawn (eased towards that). */
  private readonly props = new Map<number, { target: THREE.Vector3; turn: THREE.Quaternion; pos: THREE.Vector3; q: THREE.Quaternion }>();
  private killedBy: { name: string | null; how: string } | null = null;
  private dropSent = false;
  private menuOpen = false;
  private frameNo = 0;
  private disposed = false;
  private world: World | null = null;
  private sound: Sound | null = null;
  /** Distance walked since the last footstep, per body (the player's own included). */
  private readonly strides = new Map<number, { x: number; z: number; acc: number }>();
  private wasReloading = false;
  private lastPhase2 = '';
  /** When each light prop was last seen moving (a prop that starts moving makes a knock). */
  private readonly propMoved = new Map<number, number>();
  private kit: FigureKit | null = null;
  /** Watching (觀戰): the player followed (null: the free camera) and that player's own state. */
  private follow: number | null = null;
  private watched: SelfSnap | null = null;
  /** The free camera's place and turn. */
  private cam = { x: 0, y: 40, z: 60, yaw: 0, pitch: -0.5 };
  /** Whether a player has been picked to follow yet (the first snapshot picks one). */
  private watchStarted = false;
  /** Eye height as drawn for the followed player (eases between standing and crouching). */
  private eyeH: number = RULES.move.standEye;
  /** Names of those watching, from the ranking. */
  private watchers: string[] = [];
  /** Who last knocked down each player, and how (a spectator may follow someone already down). */
  private readonly lastKill = new Map<number, { name: string; how: string }>();
  private readonly tagAt = new THREE.Vector3();
  /** `?free` in the URL: never lock the pointer (embedded previews). */
  private readonly urlFree: boolean;
  /** A Game Hub maintenance closing the room: when (performance.now() ms) and the hub's note. */
  private maint: { at: number; note: string } | null = null;
  private readonly preset;
  private readonly governor: FrameGovernor;

  constructor(
    private readonly container: HTMLElement,
    private readonly net: Net,
    private readonly me: number,
    private readonly settings: Settings,
    private readonly onExit: () => void,
    /** Watching (觀戰): no player of its own (`me` is -1). */
    readonly watching = false,
  ) {
    const canvas = document.createElement('canvas');
    canvas.className = 'game';
    container.append(canvas);
    this.preset = presetOf(settings.quality);
    this.governor = new FrameGovernor(settings.quality === 'auto');
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: this.preset.antialias, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.shadowMap.enabled = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.05, 900);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);
    this.view = new ViewModel();
    this.fx = new Effects(this.scene);
    this.hud = new Hud(container);
    this.hud.appendMinimap(this.minimap.canvas);
    this.hud.loading(0);
    void this.load();
    this.urlFree = new URLSearchParams(location.search).has('free');
    this.input = new Input(canvas, this.urlFree);
    this.applyWatchCursor();
    canvas.addEventListener('click', () => {
      if (!this.hud.dropMapOpen && !this.hud.watchMapOpen && !this.menuOpen) this.input.lock();
    });
    this.input.onLockChange = (locked) => {
      // losing the lock means Esc was pressed (the menu), unless the spectator just set the pointer free
      if (!locked && !this.input.free && !this.hud.dropMapOpen && !this.hud.watchMapOpen && !this.disposed) this.openMenu(true);
      if (locked) this.openMenu(false);
    };
    net.onSnapshot = (s, at) => this.onSnapshot(s, at);
    addEventListener('resize', this.resize);
    this.resize();
    this.raf = requestAnimationFrame(this.frame);
    if (import.meta.env.DEV) (window as unknown as { __game: GameView }).__game = this; // for debugging in the dev server
  }

  private pixelRatio(): number {
    return Math.min(devicePixelRatio, this.preset.pixelRatio) * this.governor.scale;
  }

  /** Loads the textured map; the drop map waits for it. */
  private async load(): Promise<void> {
    const assets = new Assets(this.renderer);
    await assets.init();
    const [world, kit] = await Promise.all([
      buildWorld(this.scene, this.renderer, assets, {
        preset: this.preset,
        fogNear: 240,
        fogFar: 420,
        onProgress: (f) => this.hud.loading(f * 0.95),
      }),
      FigureKit.load(assets),
      (async () => {
        const s = new Sound(assets);
        await s.load();
        // left while it loaded: nothing may keep playing
        if (this.disposed) s.dispose();
        else this.sound = s;
      })().catch((err) => console.warn('sound failed to load', err)),
    ]);
    await this.view.load(assets, kit);
    if (this.disposed) return;
    this.view.setEnvironment(this.scene.environment);
    this.world = world;
    for (const i of this.gone) this.blownUp(i); // explosives that went off while the map loaded
    this.fx.ambient();
    this.kit = kit;
    this.hud.loading(null);
    if (import.meta.env.DEV) console.info('world', world.stats, 'loaded', (assets.bytes() / 1e6).toFixed(1), 'MB');
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    removeEventListener('resize', this.resize);
    this.input.dispose();
    this.hud.dispose();
    for (const f of this.figures.values()) f.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.net.onSnapshot = () => {};
    this.sound?.dispose();
    this.sound = null;
  }

  // ---- network --------------------------------------------------------------------------------

  /** Whose eyes the view is: the player's own, the followed player's, or nobody's (-1: the free camera). */
  private get pov(): number {
    return this.watching ? (this.follow ?? -1) : this.me;
  }

  onMessage(m: S2C): void {
    if (m.t === 'rank') {
      this.rank = m.rows;
      this.watchers = m.watchers;
    }
    if (m.t === 'maint') {
      this.maint = m.secs === null ? null : { at: performance.now() + m.secs * 1000, note: m.note };
      this.hud.kill(m.secs === null ? '<b class="me">維護已取消</b>，可以繼續玩' : `<b class="me">伺服器即將維護更新</b>：${m.secs} 秒後結束這場`, performance.now());
    }
    if (m.t === 'ev') for (const e of m.ev) this.onEvent(e);
    if (m.t === 'items') {
      for (const i of m.gone) this.blownUp(i);
      for (const k of [...this.items.values()]) this.removeItem(k.item.id);
      for (const k of m.items) this.addItem(k);
      for (const f of m.burns) this.fx.fire({ x: f.x, y: 0, z: f.z }, f.r, f.left);
    }
  }

  /** An explosive is gone: its shell is charred (once the world is there to draw it). */
  private blownUp(i: number): void {
    this.gone.add(i);
    const ex = EXPLOSIVES[i];
    if (ex?.placement !== undefined) this.world?.charProp(ex.placement);
  }

  private addItem(k: ItemState): void {
    let mesh: THREE.Group | null = null;
    if (!k.cabinet) {
      mesh = itemMesh(k.kind);
      mesh.position.set(k.x, k.y, k.z);
      this.scene.add(mesh);
    }
    const tick = this.snaps.at(-1)?.tick ?? 0;
    this.items.set(k.id, { item: k, mesh, landed: (k.land ?? 0) <= tick });
  }

  private removeItem(id: number): void {
    const k = this.items.get(id);
    k?.mesh?.removeFromParent();
    this.items.delete(id);
  }

  /** Can the player take this item now (the server's rule)? */
  private canTake(k: ItemState, tick: number): boolean {
    if (k.kind === 'crate') return (k.land ?? 0) <= tick;
    if (k.kind === 'vest') return !this.myBody()?.vest;
    return (this.predict.weapons?.items.length ?? 0) < RULES.slots;
  }

  /** The item within reach: the nearest one the player can take (as the server picks), else the nearest. */
  private itemNear(): ItemState | null {
    const m = this.predict.move;
    if (!m) return null;
    const tick = this.snaps.at(-1)?.tick ?? 0;
    let take: { k: ItemState; d: number } | null = null;
    let any: { k: ItemState; d: number } | null = null;
    for (const { item: k } of this.items.values()) {
      const d = Math.hypot(k.x - m.x, k.z - m.z);
      if (d > RULES.pack.reach || Math.abs(k.y - m.y) >= 2) continue;
      if (!any || d < any.d) any = { k, d };
      if (this.canTake(k, tick) && (!take || d < take.d)) take = { k, d };
    }
    return (take ?? any)?.k ?? null;
  }

  /** The supply crate on its way or not opened yet, if any. */
  private crate(): ItemState | null {
    for (const { item } of this.items.values()) if (item.kind === 'crate') return item;
    return null;
  }

  /**
   * Per frame: a falling crate comes down under its parachute (by the server's clock, drawn a little in
   * the past like the bodies) and thuds on landing; shields and vests turn slowly so they catch the eye.
   */
  private animateItems(renderTick: number, dt: number): void {
    const S = RULES.supply;
    for (const k of this.items.values()) {
      const { item, mesh } = k;
      if (!mesh) continue;
      if (item.kind === 'crate') {
        const left = Math.max(0, ((item.land ?? 0) - renderTick) / TICK_HZ);
        mesh.position.y = item.y + (left / S.fall) * S.height;
        const chute = mesh.getObjectByName('chute');
        if (chute) chute.visible = left > 0;
        if (!k.landed && left <= 0) {
          k.landed = true;
          this.fx.landing({ x: item.x, y: item.y, z: item.z });
          this.sound?.play('impact_body', { at: { x: item.x, y: item.y + 0.4, z: item.z }, volume: 1, rate: 0.5, ref: 8 });
        }
      } else if (item.kind === 'shield' || item.kind === 'vest') mesh.rotation.y += dt * 0.8;
    }
  }

  /** Per frame: a pale shell round every other body with a shield on. */
  private drawGuards(bodies: BodySnap[]): void {
    for (const b of bodies) {
      let g = this.guards.get(b.id);
      const on = b.id !== this.pov && b.phase === 'alive' && b.guard > 0;
      if (on && !g) {
        g = new THREE.Mesh(GUARD_GEO, GUARD_MAT);
        this.guards.set(b.id, g);
        this.scene.add(g);
      }
      if (!g) continue;
      g.visible = on;
      if (on) g.position.set(b.x, b.y + (b.crouch ? 0.65 : 0.95), b.z);
    }
    for (const [id, g] of this.guards) {
      if (!bodies.some((b) => b.id === id)) {
        g.removeFromParent();
        this.guards.delete(id);
      }
    }
  }

  private nameOf(id: number): string {
    return this.rank.find((r) => r.id === id)?.name ?? '電腦敵人';
  }

  private onEvent(e: GameEvent): void {
    const now = performance.now();
    switch (e.e) {
      case 'shot': {
        if (e.id === this.me) break; // drawn already when fired
        if (e.id === this.pov) {
          // watching through the shooter's eyes: the gun on screen fires
          this.firstPersonShot(e.w, e.o, e.d);
          break;
        }
        const fig = this.figures.get(e.id);
        fig?.fire();
        // drawn from the gun in the figure's hands; the path itself starts at the eye (e.o)
        const muzzle = fig?.muzzle() ?? e.o;
        this.fx.muzzle(muzzle);
        if (e.w === 'sniper') this.fx.bullet(e.o, e.d, muzzle);
        else this.fx.tracer(muzzle, this.pistolEnd(e.o, e.d));
        this.shotSound(e.w, muzzle, e.o, e.d);
        break;
      }
      case 'impact':
        this.fx.impact(e.p, e.body);
        this.fx.stopNear(e.p);
        this.impactSound(e.p, e.body);
        break;
      case 'boomhit': {
        const ex = EXPLOSIVES[e.i];
        if (ex) this.fx.leak({ x: ex.x, y: ex.top - 0.2, z: ex.z }, e.n);
        if (ex) this.sound?.play('whoosh', { at: { x: ex.x, y: ex.top, z: ex.z }, volume: 0.5 + 0.3 * e.n, rate: 1.6, ref: 4 });
        break;
      }
      case 'explode':
        this.blownUp(e.i);
        this.fx.explosion(e.p, e.r);
        this.sound?.play('explosion', { at: e.p, volume: 1, ref: 25, late: true, echo: 0.5 });
        if (this.sound && Math.hypot(e.p.x - this.sound.earAt.x, e.p.z - this.sound.earAt.z) > 80) this.sound.play('thunder', { at: e.p, volume: 0.7, ref: 60, late: true, noOcclusion: true });
        this.fx.fire({ x: e.p.x, y: 0, z: e.p.z }, e.fire + 0.5, RULES.burn.seconds);
        break;
      case 'landed': {
        const b = this.snaps.at(-1)?.bodies.find((x) => x.id === e.id);
        if (b) this.fx.landing({ x: b.x, y: 0, z: b.z });
        if (b) this.sound?.play('impact_body', e.id === this.pov ? { volume: 0.7, rate: 0.7 } : { at: { x: b.x, y: 0.3, z: b.z }, volume: 0.8, rate: 0.7, ref: 5 });
        break;
      }
      case 'item':
        if (e.taken) this.removeItem(e.id);
        else {
          this.addItem({ id: e.id, kind: e.kind, x: e.x, y: e.y, z: e.z, cabinet: e.cabinet, land: e.land });
          if (e.kind === 'crate') this.hud.kill(`<b class="me">補給箱</b> 空投中：小地圖上的藍色方塊，約 ${RULES.supply.fall} 秒後落地`, now);
        }
        break;
      case 'guard': {
        const b = this.snaps.at(-1)?.bodies.find((x) => x.id === e.id);
        const at = b ? { x: b.x, y: b.y + 1.2, z: b.z } : null;
        const where = e.id === this.pov || !at ? {} : { at, ref: 4 };
        // switched on: a rising hum; a bullet stopped: a hard ring
        if (e.left === RULES.shield.hits) this.sound?.play('whoosh', { ...where, volume: 0.6, rate: 1.8 });
        else this.sound?.play('impact_metal', { ...where, volume: 0.8, rate: 1.4 });
        break;
      }
      case 'hit':
        if (e.by === this.pov) {
          this.hud.hit(e.zone === 'head', now);
          this.sound?.tick(e.zone === 'head');
        }
        if (e.to === this.pov) this.sound?.play('impact_body', { volume: 0.6 });
        if (e.to === this.pov) {
          const me = this.myBody();
          if (me) {
            const a = Math.atan2(-(e.from.x - me.x), -(e.from.z - me.z)) - this.yaw;
            this.hud.hurtFrom(Math.atan2(Math.sin(a), Math.cos(a)), now);
          }
        }
        break;
      case 'kill': {
        const killer = this.nameOf(e.by);
        const victim = this.nameOf(e.to);
        const how = e.w === 'blast' || e.w === 'fire' ? `${CAUSE_NAME[e.w]}・${e.dist} 公尺` : `${CAUSE_NAME[e.w]}・${ZONE_NAME[e.zone]}・${e.dist} 公尺`;
        this.hud.kill(`<b class="${e.by === this.pov ? 'me' : ''}">${esc(killer)}</b> <span class="w">[${how}]</span> <b class="${e.to === this.pov ? 'me' : ''}">${esc(victim)}</b>`, now);
        if (e.to === this.pov) this.killedBy = { name: killer, how };
        this.lastKill.set(e.to, { name: killer, how });
        break;
      }
      default:
        break;
    }
  }

  private pistolEnd(o: Vec3, d: Vec3): Vec3 {
    const b = { x: o.x + d.x * 200, y: o.y + d.y * 200, z: o.z + d.z * 200 };
    const hit = rayWorld(o, b);
    return hit ? { x: o.x + (b.x - o.x) * hit.t, y: o.y + (b.y - o.y) * hit.t, z: o.z + (b.z - o.z) * hit.t } : b;
  }

  private onSnapshot(s: Snapshot, at: number): void {
    this.playback.observe(s.tick, at);
    for (const p of s.props) {
      // a prop that starts moving was knocked: thud, by what it is (full snapshots of still props are not moves)
      const known = this.props.get(p.id);
      const moving = !!known && Math.hypot(known.target.x - p.x, known.target.y - p.y, known.target.z - p.z) > 0.02;
      if (moving) {
        const last = this.propMoved.get(p.id) ?? -1e9;
        this.propMoved.set(p.id, at);
        if (at - last > 600) {
          const model = LIGHT_PROPS[p.id]?.model;
          this.sound?.play(model === 'wooden_crate_01' ? 'crate' : model === 'cardboard_box_01' ? 'box' : 'impact_body', { at: { x: p.x, y: p.y, z: p.z }, volume: 0.6, ref: 3, rate: 0.9 + Math.random() * 0.2 });
        }
      }
      const target = new THREE.Vector3(p.x, p.y, p.z);
      const turn = new THREE.Quaternion(p.qx, p.qy, p.qz, p.qw).normalize();
      const cur = this.props.get(p.id);
      if (cur) {
        cur.target.copy(target);
        cur.turn.copy(turn);
      } else this.props.set(p.id, { target, turn, pos: target.clone(), q: turn.clone() });
    }
    this.snaps.push(s);
    if (this.snaps.length > 40) this.snaps.shift();
    if (this.watching) {
      this.watchSnapshot(s);
      return;
    }
    const body = s.bodies.find((b) => b.id === this.me);
    if (!s.self || !body) return;
    // a reloaded page resumes the same player: continue numbering inputs after what the server has seen
    if (this.seq < s.self.lastSeq) this.seq = s.self.lastSeq;
    if (body.phase === 'alive') {
      if (!this.predict.active) {
        this.predict.reset(s.self);
        this.yaw = body.yaw;
      } else this.predict.reconcile(s.self);
    } else if (this.predict.active) this.predict.reset(null);
    this.phaseChanged(body.phase, s.self.respawnIn);
  }

  private lastPhase = '';
  private phaseChanged(phase: string, respawnIn: number): void {
    if (phase === 'waiting' || (phase === 'dead' && respawnIn <= 0)) {
      if (!this.hud.dropMapOpen && !this.dropSent && this.world) {
        this.hud.hideDeath();
        if (document.pointerLockElement) document.exitPointerLock();
        this.openMenu(false);
        this.hud.showDropMap((x, z) => {
          // a roof or the inside of a building: the player picks again, rather than being moved to the
          // nearest open ground without a word (the user's request, 2026-10-31)
          const spot = landingSpot(x, z);
          if (Math.hypot(spot.x - x, spot.z - z) > DROP_NUDGE) return '這裡有屋頂或在建築裡，不能降落：請改選露天的地方';
          this.dropSent = true;
          this.net.send({ t: 'drop', x, z });
          this.input.lock();
          return null;
        });
      }
    }
    if (phase === 'dead' && respawnIn > 0) this.hud.showDeath(this.killedBy?.name ?? null, this.killedBy?.how ?? '', respawnIn);
    if (phase === 'dropping' && this.lastPhase !== 'dropping') {
      this.hud.hideDropMap();
      this.hud.hideDeath();
    }
    if (phase !== 'dead' && phase !== 'waiting') this.dropSent = false;
    if (phase === 'dead' && this.lastPhase !== 'dead') this.dropSent = false;
    this.lastPhase = phase;
  }

  /** The body whose eyes the view is (the player's own, or the one watched). */
  private myBody(): BodySnap | undefined {
    return this.snaps.at(-1)?.bodies.find((b) => b.id === this.pov);
  }

  // ---- watching (觀戰) ------------------------------------------------------------------------

  /** After each snapshot: the followed player's own state, someone to follow, the death screen. */
  private watchSnapshot(s: Snapshot): void {
    const humans = s.bodies.filter((b) => !b.bot);
    if (!this.watchStarted) {
      if (!humans.length) return;
      this.watchStarted = true;
      this.setFollow(humans[0]!.id);
    } else if (this.follow !== null && !humans.some((b) => b.id === this.follow)) {
      // the followed player left: the next one
      this.setFollow(humans.find((b) => b.id > this.follow!)?.id ?? humans[0]?.id ?? null);
    }
    this.watched = s.self && s.self.id === this.follow ? s.self : null;
    const b = humans.find((x) => x.id === this.follow);
    const respawnIn = this.watched?.respawnIn ?? 0;
    if (b?.phase === 'dead' && respawnIn > 0) this.hud.showDeath(this.killedBy?.name ?? null, this.killedBy?.how ?? '', respawnIn, this.nameOf(b.id));
    else this.hud.hideDeath();
  }

  /** Follows a player (null: the free camera) and tells the server whose own state to send. */
  private setFollow(id: number | null): void {
    if (id === this.follow) return;
    this.follow = id;
    this.watched = null;
    this.killedBy = id === null ? null : (this.lastKill.get(id) ?? null);
    this.eyeH = RULES.move.standEye;
    this.lastPhase2 = '';
    this.wasReloading = false;
    this.hud.hideDeath();
    if (id !== null) this.hud.tags([]);
    this.net.send({ t: 'follow', id });
  }

  /** The connection came back: the server has to be told again whom this spectator follows. */
  rewatch(): void {
    this.net.send({ t: 'follow', id: this.follow });
  }

  /** The players in the room, in a fixed order (for stepping through them). */
  private humans(): BodySnap[] {
    return (this.snaps.at(-1)?.bodies ?? []).filter((b) => !b.bot).sort((a, b) => a.id - b.id);
  }

  /** The player nearest the camera (one choosing a drop point last), or null if there is none. */
  private nearestHuman(): number | null {
    const c = this.camera.position;
    const list = this.humans().map((b) => ({ id: b.id, d: b.phase === 'waiting' ? Infinity : Math.hypot(b.x - c.x, b.z - c.z) }));
    list.sort((a, b) => a.d - b.d);
    return list[0]?.id ?? null;
  }

  /** The spectator's pointer as the setting says: free (other windows stay in reach) or locked into the game. */
  private applyWatchCursor(): void {
    if (!this.watching) return;
    this.input.free = this.urlFree || this.settings.watchCursor;
    // with the pointer free, the free camera turns while the left or right button is held
    this.input.lookButtons = this.settings.watchCursor ? 3 : 4;
  }

  /** Sets the spectator's pointer free or locks it (the key, while watching). */
  private setWatchCursor(free: boolean): void {
    this.settings.watchCursor = free;
    saveSettings(this.settings);
    this.applyWatchCursor();
    if (this.input.free) {
      if (document.pointerLockElement) document.exitPointerLock();
    } else if (!this.hud.watchMapOpen && !this.menuOpen) this.input.lock();
  }

  /** Keys and mouse while watching: step through players, switch view, the map, fly the free camera. */
  private watchControls(mx: number, my: number, dt: number): void {
    const i = this.input;
    // works before the first click too: a spectator who never wants the pointer locked need not lock it once
    if (i.takePressed(KEYS.watchCursor)) this.setWatchCursor(!this.settings.watchCursor);
    if (i.takePressed(KEYS.watchView) && (i.active || this.hud.watchMapOpen)) {
      if (this.follow === null) this.setFollow(this.nearestHuman());
      else {
        // into the free camera from where the view is now
        const c = this.camera.position;
        this.cam = { x: c.x, y: clamp(c.y, FLY.low, FLY.high), z: c.z, yaw: this.yaw, pitch: this.pitch };
        this.setFollow(null);
      }
    }
    if (i.takePressed(KEYS.watchMap) && (i.active || this.hud.watchMapOpen)) this.watchMap(!this.hud.watchMapOpen);
    if (this.hud.watchMapOpen && i.takePressed('Escape')) this.watchMap(false);
    // left click: the next player; right click: the one before
    const step = i.takeClicks() - i.takeRightClicks();
    if (step && this.follow !== null) {
      const list = this.humans();
      const at = list.findIndex((b) => b.id === this.follow);
      const next = list[(at + (step > 0 ? 1 : -1) + list.length) % list.length];
      if (next) this.setFollow(next.id);
    }
    i.takeWheel();
    if (this.follow !== null || !i.active) return;
    // the free camera: the mouse turns it, the movement keys fly it where it looks
    const sens = BASE_SENS * this.settings.sens;
    const c = this.cam;
    c.yaw -= mx * sens;
    c.pitch = clamp(c.pitch - my * sens, -1.5, 1.5);
    const f = (i.is(KEYS.forward) ? 1 : 0) - (i.is(KEYS.back) ? 1 : 0);
    const r = (i.is(KEYS.right) ? 1 : 0) - (i.is(KEYS.left) ? 1 : 0);
    const u = (i.is(KEYS.jump) ? 1 : 0) - (i.is(KEYS.crouch) ? 1 : 0);
    const v = FLY.speed * (i.is(KEYS.sprint) ? FLY.fast : 1) * dt;
    const d = lookDir(c.yaw, c.pitch);
    const side = basis(c.yaw);
    c.x = clamp(c.x + (d.x * f + side.rx * r) * v, -MAP_HALF, MAP_HALF);
    c.z = clamp(c.z + (d.z * f + side.rz * r) * v, -MAP_HALF, MAP_HALF);
    c.y = clamp(c.y + (d.y * f + u) * v, FLY.low, FLY.high);
  }

  /** Opens or closes the spectator's whole map; a click on it flies the free camera there. */
  private watchMap(on: boolean): void {
    if (on) {
      this.input.takePressed('Escape'); // a stale press would close it at once
      this.hud.showWatchMap(true, `點一下，上帝模式的鏡頭就飛過去・${keyLabel(KEYS.watchMap)} 或 Esc 關閉`, (x, z) => {
        // above the spot and a little south of it, looking down at it
        this.cam = { x, y: 35, z: Math.min(MAP_HALF, z + 30), yaw: 0, pitch: -Math.atan2(35, 30) };
        this.setFollow(null);
        this.watchMap(false);
      });
      if (document.pointerLockElement) document.exitPointerLock();
    } else {
      this.hud.showWatchMap(false);
      this.input.lock();
    }
  }

  /** The spectator's view for this frame: eye position, and the turn in yaw/pitch (null: the slow look over the city). */
  private watchEye(b: BodySnap | undefined, dt: number): Vec3 | null {
    if (this.follow === null) {
      this.yaw = this.cam.yaw;
      this.pitch = this.cam.pitch;
      return { x: this.cam.x, y: this.cam.y, z: this.cam.z };
    }
    if (!b || b.phase === 'waiting') return null;
    const target = b.phase === 'dead' ? 0.6 : b.phase === 'alive' && b.crouch ? RULES.move.crouchEye : RULES.move.standEye;
    this.eyeH += (target - this.eyeH) * (1 - Math.exp(-dt * 14));
    this.yaw = b.yaw;
    this.pitch = b.pitch;
    return { x: b.x, y: b.y + this.eyeH, z: b.z };
  }

  /** The line at the top while watching: who, and the keys. */
  private watchLine(): string {
    const k = (code: string) => `<kbd>${esc(keyLabel(code))}</kbd>`;
    const loose = this.settings.watchCursor;
    const cursor = `${k(KEYS.watchCursor)} ${loose ? '鎖定滑鼠' : '釋放滑鼠'}`;
    if (this.follow === null) {
      return `<b>觀戰・上帝模式</b>　${k(KEYS.forward)}${k(KEYS.left)}${k(KEYS.back)}${k(KEYS.right)} 飛行・${k(KEYS.jump)}／${k(KEYS.crouch)} 上下・${k(KEYS.sprint)} 加速・${loose ? '按住滑鼠拖曳 轉向・' : ''}${k(KEYS.watchView)} 跟隨最近的玩家・${k(KEYS.watchMap)} 全圖・${cursor}・<kbd>Esc</kbd> 選單`;
    }
    const at = this.rank.findIndex((r) => r.id === this.follow);
    const row = this.rank[at];
    const score = row ? `（第 ${at + 1} 名・${row.score} 分）` : '';
    return `<b>觀戰・${esc(this.nameOf(this.follow))}</b>${score}　滑鼠左／右鍵 換人・${k(KEYS.watchView)} 上帝模式・${k(KEYS.watchMap)} 全圖・${cursor}・<kbd>Esc</kbd> 選單`;
  }

  /** Names over everyone's head in the free camera (on screen, in front of the camera). */
  private nameTags(bodies: BodySnap[]): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    const list: { x: number; y: number; text: string; bot: boolean }[] = [];
    for (const b of bodies) {
      if (b.phase !== 'alive' && b.phase !== 'dropping') continue;
      const v = this.tagAt.set(b.x, b.y + (b.crouch ? 1.5 : 2.05), b.z).project(this.camera);
      if (v.z > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1) continue;
      list.push({ x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, text: this.nameOf(b.id), bot: b.bot });
    }
    this.hud.tags(list);
  }

  // ---- input --------------------------------------------------------------------------------

  private openMenu(on: boolean): void {
    this.menuOpen = on;
    this.hud.showMenu(
      on,
      this.settings,
      (s) => {
        saveSettings(s);
        this.applyWatchCursor();
      },
      // without pointer lock nothing closes the menu by itself
      () => (this.input.free ? this.openMenu(false) : this.input.lock()),
      () => {
        this.net.send({ t: 'leave' });
        this.onExit();
      },
      this.watching ? '離開觀戰' : undefined,
    );
  }

  /** Builds one fixed-step input from the keys and the view; fires if a click is waiting. */
  private buildInput(renderTick: number): PlayerInput {
    const i = this.input;
    const on = i.active;
    const mz = on ? (i.is(KEYS.forward) ? 1 : 0) - (i.is(KEYS.back) ? 1 : 0) : 0;
    const mx = on ? (i.is(KEYS.right) ? 1 : 0) - (i.is(KEYS.left) ? 1 : 0) : 0;
    const w = this.predict.weapons;
    const scope = on && i.mouseRight && (this.wantWeapon ?? w?.cur) === 'sniper';
    const inp: PlayerInput = {
      seq: ++this.seq,
      mx,
      mz,
      yaw: this.yaw,
      pitch: this.pitch,
      jump: on && i.is(KEYS.jump),
      crouch: on && i.is(KEYS.crouch),
      sprint: on && i.is(KEYS.sprint),
      scope,
      breath: scope && i.is(KEYS.sprint),
      reload: this.reloadPressed,
      use: this.usePressed && this.canUse(),
      interact: on && i.is(KEYS.interact),
      weapon: this.wantWeapon ?? undefined,
      slot: this.wantSlot ?? undefined,
    };
    this.reloadPressed = false;
    this.usePressed = false;
    this.wantSlot = null;
    const clicks = i.takeClicks();
    // an empty gun clicks
    if (clicks > 0 && w && on && w.ammo[w.cur] === 0 && w.reload <= 0) this.sound?.play('click', { volume: 0.6 });
    if (clicks > 0 && on) this.fireUntil = performance.now() + FIRE_BUFFER * 1000;
    // the shot is asked for on every step until it leaves the gun (the rules decide which step that is)
    if (performance.now() <= this.fireUntil && w && this.predict.move && on) {
      const m = this.predict.move;
      const sprint = isSprinting(m, inp.sprint && mz > 0 && !scope);
      const spread = spreadOf(w, { moving: Math.hypot(m.vx, m.vz) > 0.5, sprint, air: !m.ground, crouch: m.crouch, scoped: this.predict.scoped });
      const sw = this.sway();
      const zero = w.cur === 'sniper' ? ZERO : 0;
      const aim = lookDir(this.yaw + sw.yaw, this.pitch + sw.pitch + zero);
      const d = spreadDir(aim, spread, Math.random(), Math.random());
      inp.fire = { x: d.x, y: d.y, z: d.z, rt: Math.floor(renderTick) };
    }
    return inp;
  }

  /**
   * Hand drift (radians) added to the aim. Scoped sniper: the view sways, holding breath steadies it
   * while breath lasts. Pistol: the aim drifts but the view stays still (`view` false): the crosshair
   * and the gun show the drift instead, which spares the stomach.
   */
  private sway(): { yaw: number; pitch: number; view: boolean } {
    const w = this.predict.weapons;
    const m = this.predict.move;
    const t = performance.now() / 1000;
    if (w?.cur === 'sniper' && this.predict.scoped) {
      const steady = this.input.is(KEYS.sprint) && w.breath > 0 ? 0.15 : 1;
      const amp = ((RULES.weapons.sniper.sway * Math.PI) / 180) * steady;
      return { yaw: Math.sin(t * 0.9) * amp, pitch: Math.sin(t * 1.3 + 1) * amp * 0.7, view: true };
    }
    if (w?.cur === 'pistol' && m && this.predict.active) {
      const P = RULES.weapons.pistol;
      const moving = Math.min(1, Math.hypot(m.vx, m.vz) / RULES.move.walk);
      const amp = ((P.sway * Math.PI) / 180) * (1 + (P.swayMove - 1) * moving) * (m.crouch ? 0.6 : 1);
      // two slow, unrelated waves per axis so the path does not repeat in an obvious loop
      const yaw = (Math.sin(t * 0.83) * 0.7 + Math.sin(t * 1.91 + 2) * 0.3) * amp;
      const pitch = (Math.sin(t * 1.17 + 1) * 0.7 + Math.sin(t * 2.3) * 0.3) * amp * 0.8;
      return { yaw, pitch, view: false };
    }
    return { yaw: 0, pitch: 0, view: false };
  }

  /** The selected item would not be wasted now: a pack below full health, a shield with none on (the server's rule). */
  private canUse(): boolean {
    const w = this.predict.weapons;
    const me = this.myBody();
    const it = w?.items[w.sel];
    if (!w || !me || !it || w.heal > 0) return false;
    return it === 'pack' ? me.hp < maxHp(me) : me.guard === 0;
  }

  private pack(inp: PlayerInput): PackedInput {
    const bits =
      (inp.jump ? BIT.jump : 0) |
      (inp.crouch ? BIT.crouch : 0) |
      (inp.sprint ? BIT.sprint : 0) |
      (inp.scope ? BIT.scope : 0) |
      (inp.breath ? BIT.breath : 0) |
      (inp.reload ? BIT.reload : 0) |
      (inp.use ? BIT.use : 0) |
      (inp.interact ? BIT.interact : 0) |
      (inp.slot !== undefined ? BIT.slot | (inp.slot ? BIT.slot2 : 0) : 0);
    return [inp.seq, inp.mx, inp.mz, inp.yaw, inp.pitch, bits, inp.weapon ? WEAPON_CODE[inp.weapon] : 0, inp.fire ? [inp.fire.x, inp.fire.y, inp.fire.z, inp.fire.rt] : 0];
  }

  // ---- frame --------------------------------------------------------------------------------

  private resize = (): void => {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  };

  private frame = (now: number): void => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.frameNo++;
    const i = this.input;
    const [mx, my] = i.takeMouse();
    const renderTick = this.playback.at(now);

    if (this.watching) this.watchControls(mx, my, dt);
    else {
      // look
      const scopedK = this.zoom > 0.5 ? (1 / SCOPE_ZOOM) * this.settings.scopeSens : 1;
      const sens = BASE_SENS * this.settings.sens * scopedK;
      this.yaw -= mx * sens;
      this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch - my * sens));

      // edge actions
      if (i.takePressed(KEYS.pistol)) this.wantWeapon = 'pistol';
      if (i.takePressed(KEYS.sniper)) this.wantWeapon = 'sniper';
      // the wheel: the other gun; with the use key held, the next item slot instead (and letting go then
      // uses nothing); a tap of the use key uses the selected item (the user's request, 2026-10-30)
      const wheel = i.takeWheel();
      if (i.takePressed(KEYS.use)) this.useTurned = false;
      if (wheel && i.is(KEYS.use)) {
        const w = this.predict.weapons;
        if (w && w.items.length > 1) this.wantSlot = (w.sel + (wheel > 0 ? 1 : w.items.length - 1)) % w.items.length;
        this.useTurned = true;
      } else if (wheel) this.wantWeapon = (this.wantWeapon ?? this.predict.weapons?.cur ?? 'pistol') === 'pistol' ? 'sniper' : 'pistol';
      if (i.takeReleased(KEYS.use) && !this.useTurned) this.usePressed = true;
      if (i.takePressed(KEYS.reload)) this.reloadPressed = true;

      // fixed steps: predict and send
      this.acc += dt;
      const batch: PackedInput[] = [];
      let steps = 0;
      while (this.acc >= DT && steps < 6) {
        this.acc -= DT;
        steps++;
        const inp = this.buildInput(renderTick);
        if (this.predict.active) {
          const r = this.predict.step(inp);
          if (r.fired) this.fireUntil = 0;
          if (r.fired && inp.fire && this.predict.move) this.localShot(r.weapon as WeaponId, inp.fire);
        }
        batch.push(this.pack(inp));
        if (this.wantWeapon && this.predict.weapons?.cur === this.wantWeapon) this.wantWeapon = null;
      }
      if (steps === 6) this.acc = 0;
      if (batch.length) this.net.send({ t: 'in', i: batch });
    }
    if (i.free && i.takePressed('Escape')) this.openMenu(!this.menuOpen); // test mode has no pointer lock to lose

    // others, drawn a little in the past (not the one whose eyes the view is)
    const bodies = this.interpolated(renderTick);
    for (const b of bodies) {
      if (!this.kit) break;
      let f = this.figures.get(b.id);
      if (b.id === this.pov) {
        if (f) f.root.visible = false;
        continue;
      }
      if (!f) {
        f = this.kit.make(b.bot);
        this.figures.set(b.id, f);
        this.scene.add(f.root);
      }
      f.update(b, dt, this.camera.position);
    }
    for (const [id, f] of this.figures) {
      if (!bodies.some((b) => b.id === id)) {
        f.dispose();
        this.figures.delete(id);
      }
    }
    this.drawGuards(bodies);
    this.animateItems(renderTick, dt);

    // the camera: the player's own eyes, the followed player's, or the free camera
    const mine = bodies.find((b) => b.id === this.pov);
    const p = this.predict;
    let eye: Vec3 | null = null;
    if (this.watching) eye = this.watchEye(mine, dt);
    else if (p.active && p.move) {
      const k = this.acc / DT;
      eye = { x: lerp(p.prev.x, p.move.x, k), y: lerp(p.prev.y, p.move.y, k) + eyeOf(p.move), z: lerp(p.prev.z, p.move.z, k) };
    } else if (mine && (mine.phase === 'dropping' || mine.phase === 'dead')) {
      eye = { x: mine.x, y: mine.y + (mine.phase === 'dead' ? 0.6 : RULES.move.standEye), z: mine.z };
    }
    if (eye) this.camera.position.set(eye.x, eye.y, eye.z);
    else {
      // waiting to drop (or watching someone choose): a slow look over the city
      const t = now / 20000;
      this.camera.position.set(Math.cos(t) * 140, 90, Math.sin(t) * 140);
      this.camera.lookAt(0, 0, 0);
    }
    const sw = this.sway();
    if (eye) this.camera.rotation.set(this.pitch + (sw.view ? sw.pitch : 0), this.yaw + (sw.view ? sw.yaw : 0), 0);

    // what the eyes hold: the player's predicted state, or the followed player's from the server
    const following = this.watching && this.follow !== null && !!mine;
    const live = this.watching ? following && mine!.phase === 'alive' : p.active;
    const w = this.watching ? (following ? (this.watched?.weapons ?? null) : null) : p.weapons;
    const m = this.watching ? (following ? (this.watched?.move ?? null) : null) : p.move;
    const scopedNow = this.watching ? live && !!mine?.scoped : p.active && p.scoped;
    const reloading = this.watching ? live && !!mine?.reloading : !!w && w.reload > 0;
    const weapon: WeaponId = (this.watching ? mine?.weapon : w?.cur) ?? 'pistol';
    const speed = m ? Math.hypot(m.vx, m.vz) : 0;

    // field of view: settings are horizontal degrees; scoping zooms in 4× over 0.15 s
    this.zoom = Math.max(0, Math.min(1, this.zoom + (scopedNow ? dt : -dt) / 0.15));
    const sprinting = !this.watching && this.settings.sprintFov && i.is(KEYS.sprint) && i.is(KEYS.forward) ? 1.06 : 1;
    const hfov = (this.settings.fov * Math.PI) / 180;
    const tanH = (Math.tan(hfov / 2) * sprinting) / (1 + (SCOPE_ZOOM - 1) * this.zoom);
    const vfov = (2 * Math.atan(tanH / this.camera.aspect) * 180) / Math.PI;
    if (Math.abs(this.camera.fov - vfov) > 1e-3) {
      this.camera.fov = vfov;
      this.camera.updateProjectionMatrix();
    }

    // gun, effects
    this.view.update(dt, {
      weapon,
      scoped: this.zoom > 0.6,
      lowered: reloading || (!!w && w.switching > 0),
      reloading,
      visible: live,
      moving: m ? Math.min(1, speed / RULES.move.sprint) * (m.ground ? 1 : 0) : 0,
      aspect: this.camera.aspect,
      fov: 55,
      // the pistol's drift moves the gun (the view stays still)
      drift: sw.view ? { yaw: 0, pitch: 0 } : sw,
    });
    this.fx.blood = this.settings.blood;
    this.fx.follow(this.camera.position);
    this.fx.update(dt, this.camera, this.container.clientHeight * this.renderer.getPixelRatio());

    // HUD
    const myRank = this.rank.findIndex((r) => r.id === this.me);
    const rankRow = this.rank[myRank];
    const width = this.container.clientWidth;
    // a watched player's sprint is told from the speed (the keys are not known)
    const sprint = !!m && (this.watching ? m.ground && speed > RULES.move.walk + 0.5 : isSprinting(m, i.active && i.is(KEYS.sprint) && i.is(KEYS.forward) && !p.scoped));
    const spread = w && m ? spreadOf(w, { moving: speed > 0.5, sprint, air: !m.ground, crouch: m.crouch, scoped: scopedNow }) : 0;
    const spreadPx = (Math.tan((spread * Math.PI) / 180) / tanH) * (width / 2);
    let center = '';
    if (this.watching && following && (mine!.phase === 'waiting' || (mine!.phase === 'dead' && (this.watched?.respawnIn ?? 1) <= 0))) center = `${this.nameOf(mine!.id)} 正在選擇降落點…`;
    else if (mine?.phase === 'dropping') center = '空投中…';
    else if (mine?.shield) center = '降落保護中';
    // simple air drop (企劃 九, comfort option): fade out for the fall, fade in on landing
    const simpleDrop = !this.watching && this.settings.dropAnim === 'simple' && mine?.phase === 'dropping';
    this.fade = Math.max(0, Math.min(1, this.fade + (simpleDrop ? dt : -dt) / 0.35));
    this.hud.fade(this.fade);
    this.hud.frame(now, {
      hp: mine?.hp ?? RULES.hp,
      weapon: live && w ? weapon : null,
      ammo: w ? w.ammo[weapon] : 0,
      reloading,
      scoped: this.zoom > 0.6,
      spreadPx,
      // the pistol's drift, in pixels from the centre (yaw left and pitch up move it left and up)
      crossX: sw.view ? 0 : (-Math.tan(sw.yaw) / tanH) * (width / 2),
      crossY: sw.view ? 0 : (-Math.tan(sw.pitch) / (tanH / this.camera.aspect)) * (this.container.clientHeight / 2),
      rankText: !this.watching && rankRow ? `第 ${myRank + 1} 名・${rankRow.score} 分` : '',
      center,
      items: Array.from({ length: RULES.slots }, (_, k) => w?.items[k] ?? null),
      sel: w?.sel ?? 0,
      guard: mine?.guard ?? 0,
      vest: !!mine?.vest,
      maxHp: mine ? maxHp(mine) : RULES.hp,
      prompt: this.prompt(),
      marks: this.scopeMarks(),
    });
    this.hud.showRank(i.is(KEYS.rank), this.rank, this.pov, this.watchers);
    // not over the loading bar: only once the map is there to play in
    this.hud.setClickPrompt(!!this.world && !i.active && !this.menuOpen && !this.hud.dropMapOpen && !this.hud.watchMapOpen && (this.watching || mine?.phase !== 'dead'));
    if (this.maint) {
      const left = Math.max(0, Math.ceil((this.maint.at - now) / 1000));
      const after = this.watching ? '' : '，你這次的戰績會照常寫入';
      this.hud.maint(`伺服器即將維護更新：<b>${left}</b> 秒後結束這場${after}${this.maint.note ? `<small>${esc(this.maint.note)}</small>` : ''}`);
    } else this.hud.maint(null);
    if (this.watching) {
      this.hud.watchBar(this.watchLine());
      if (this.follow === null) this.nameTags(bodies);
    }
    if (this.frameNo % 4 === 0) {
      if (this.watching) {
        // the free camera's minimap shows everyone; a followed player's only that player
        const free = this.follow === null;
        const pos = free ? this.cam : following && mine!.phase !== 'waiting' ? mine! : null;
        const shown = bodies.filter((b) => b.phase === 'alive' || b.phase === 'dropping');
        this.minimap.draw(pos ? { x: pos.x, z: pos.z, yaw: this.yaw } : null, this.crate(), free ? shown : []);
        if (this.hud.watchMapOpen) {
          const c = this.camera.position;
          this.hud.drawWatchMap(
            shown.map((b) => ({ x: b.x, z: b.z, name: this.nameOf(b.id), bot: b.bot, followed: b.id === this.follow })),
            this.crate(),
            { x: c.x, z: c.z, yaw: this.yaw },
          );
        }
      } else {
        const pos = p.move ?? (mine && mine.phase !== 'waiting' ? mine : null);
        this.minimap.draw(pos ? { x: pos.x, z: pos.z, yaw: this.yaw } : null, this.crate());
      }
    }

    if (!this.world) return;
    // light props: ease towards where the server has them (snapshots come 30 times a second)
    const k = 1 - Math.exp(-dt * 18);
    for (const [id, pr] of this.props) {
      if (pr.pos.distanceToSquared(pr.target) < 1e-8 && pr.q.angleTo(pr.turn) < 1e-4) continue;
      pr.pos.lerp(pr.target, k);
      pr.q.slerp(pr.turn, k);
      this.world.moveProp(id, pr.pos, pr.q);
    }
    this.world.update(this.camera.position);
    this.sounds(bodies, dt);
    if (this.governor.frame(dt * 1000)) this.renderer.setPixelRatio(this.pixelRatio());
    if (this.governor.dropShadows && this.world.sun.castShadow) this.world.setShadows(false);
    this.renderer.render(this.scene, this.camera);
    this.view.render(this.renderer);
  };

  /** Another body's shot: near and far layers, late by distance, and a crack if it passes close by. */
  private shotSound(w: WeaponId, at: Vec3, o: Vec3, d: Vec3): void {
    const s = this.sound;
    if (!s) return;
    const ear = s.earAt;
    const dist = Math.hypot(at.x - ear.x, at.y - ear.y, at.z - ear.z);
    const near = Math.max(0, Math.min(1, (150 - dist) / 90));
    if (near > 0) s.play(w, { at, volume: near, ref: 18, late: true, echo: 0.2, rate: 0.96 + Math.random() * 0.08 });
    if (dist > 60) s.play(w === 'sniper' ? 'sniper_far' : 'pistol', { at, volume: Math.min(1, (dist - 60) / 60) * (w === 'sniper' ? 1 : 0.6), ref: 60, late: true, echo: 0.6, noOcclusion: true, rate: w === 'pistol' ? 0.8 : 1 });
    // the closest the shot comes to the ears: a whizz if within 3 m (and not fired from right beside)
    const rx = ear.x - o.x;
    const ry = ear.y - o.y;
    const rz = ear.z - o.z;
    const along = rx * d.x + ry * d.y + rz * d.z;
    if (along > 8) {
      const cx = o.x + d.x * along;
      const cy = o.y + d.y * along;
      const cz = o.z + d.z * along;
      if (Math.hypot(cx - ear.x, cy - ear.y, cz - ear.z) < 3) s.play('whizz', { at: { x: cx, y: cy, z: cz }, volume: 0.8, ref: 2, noOcclusion: true });
    }
  }

  private impactSound(p: Vec3, body: boolean): void {
    const s = this.sound;
    if (!s) return;
    if (body) {
      s.play('impact_body', { at: p, volume: 0.5, ref: 4 });
      return;
    }
    const kind = surfaceAt(p).kind;
    const name = kind === 'metal' ? 'impact_metal' : kind === 'wood' ? 'impact_wood' : 'impact_stone';
    s.play(name, { at: p, volume: 0.45, ref: 4, rate: 0.9 + Math.random() * 0.2 });
    if ((kind === 'metal' || kind === 'concrete') && Math.random() < 0.2) s.play('ricochet', { at: p, volume: 0.4, ref: 5 });
  }

  /** Per frame: the ears, the beds, footsteps of everyone moving, reload sounds, the drop. */
  private sounds(bodies: BodySnap[], dt: number): void {
    const s = this.sound;
    if (!s) return;
    s.setVolume(this.settings.volume);
    s.listen(this.camera);
    const mine = bodies.find((b) => b.id === this.pov);
    s.update(mine?.phase === 'alive' ? mine.hp : null, mine?.phase === 'dropping');
    // the drop: the canopy opens as the fall starts
    if (mine && mine.phase !== this.lastPhase2) {
      if (mine.phase === 'dropping') s.play('chute', { volume: 0.7 });
      this.lastPhase2 = mine.phase;
    }
    // footsteps: one every 1.6 m walking, 2.2 m running; crouching is silent
    const p = this.predict;
    for (const b of bodies) {
      const own = b.id === this.pov;
      const pos = own && p.active && p.move ? p.move : b;
      const crouch = own && p.move ? p.move.crouch : b.crouch;
      if (b.phase !== 'alive' || crouch) {
        this.strides.delete(b.id);
        continue;
      }
      const st = this.strides.get(b.id) ?? { x: pos.x, z: pos.z, acc: 0 };
      const moved = Math.hypot(pos.x - st.x, pos.z - st.z);
      const speed = dt > 0 ? moved / dt : 0;
      st.x = pos.x;
      st.z = pos.z;
      if (moved < 3) st.acc += moved; // a jump in position is a respawn, not a step
      const run = speed > 5.2;
      if (st.acc >= (run ? 2.2 : 1.6)) {
        st.acc = 0;
        const name = stepAt(pos.x, pos.y, pos.z);
        if (own) s.play(name, { volume: run ? 0.32 : 0.22, rate: 0.95 + Math.random() * 0.1 });
        else s.play(name, { at: { x: pos.x, y: pos.y, z: pos.z }, volume: run ? 1 : 0.6, ref: run ? 3 : 1.5, rate: 0.95 + Math.random() * 0.1, noOcclusion: true });
      }
      this.strides.set(b.id, st);
    }
    // the reload of the one whose eyes the view is
    const w = p.weapons;
    const reloading = this.watching ? mine?.phase === 'alive' && mine.reloading : !!w && w.reload > 0;
    const cur = this.watching ? mine?.weapon : w?.cur;
    if (reloading && !this.wasReloading && cur) s.play(cur === 'pistol' ? 'reload_pistol' : 'bolt', { volume: 0.6 });
    this.wasReloading = reloading;
  }

  /** What the line near the centre says: using a pack, opening a cabinet or crate, or how to take what is near. */
  private prompt(): { text: string; progress: number | null } | null {
    const w = this.predict.weapons;
    if (!this.predict.active || !w) return null;
    if (w.heal > 0) return { text: '使用補血包…', progress: 1 - w.heal / RULES.pack.use };
    const k = this.itemNear();
    if (!k) return null;
    const opening = this.snaps.at(-1)?.self?.opening ?? 0;
    const key = keyLabel(KEYS.interact);
    const tick = this.snaps.at(-1)?.tick ?? 0;
    if (k.kind === 'crate') {
      if (!this.canTake(k, tick)) return { text: '補給箱還在降落', progress: null };
      return { text: `按住 ${key} 打開補給箱`, progress: opening > 0 ? Math.min(1, opening / RULES.supply.open) : null };
    }
    if (k.kind === 'vest') return this.canTake(k, tick) ? { text: `按 ${key} 穿上防彈背心（血量上限 +${RULES.vest.hp}）`, progress: null } : { text: '已穿著防彈背心', progress: null };
    if (!this.canTake(k, tick)) return { text: `道具欄已滿（最多 ${RULES.slots} 個）`, progress: null };
    if (k.cabinet) return { text: `按住 ${key} 打開櫃子（補血包）`, progress: opening > 0 ? Math.min(1, opening / RULES.pack.openCabinet) : null };
    return { text: `按 ${key} 拿起${ITEM_NAME[k.kind]}`, progress: null };
  }

  /** Pixels below the scope centre of the 150 m and 200 m marks. */
  private scopeMarks(): { m150: number; m200: number } {
    const tanV = Math.tan((this.camera.fov * Math.PI) / 360);
    const h = this.container.clientHeight / 2;
    const px = (a: number) => (Math.tan(a) / tanV) * h;
    return { m150: px(markAngle(150)), m200: px(markAngle(200)) };
  }

  /** Shows the player's own shot at once (the server's events for it are skipped). */
  private localShot(weapon: WeaponId, f: { x: number; y: number; z: number }): void {
    const m = this.predict.move!;
    const eye = { x: m.x, y: m.y + eyeOf(m), z: m.z };
    // the camera is placed now, not at the end of the frame, so the muzzle is not a frame behind
    const sw = this.sway();
    this.camera.position.set(eye.x, eye.y, eye.z);
    this.camera.rotation.set(this.pitch + (sw.view ? sw.pitch : 0), this.yaw + (sw.view ? sw.yaw : 0), 0);
    this.firstPersonShot(weapon, eye, { x: f.x, y: f.y, z: f.z });
  }

  /** A shot from the eyes the view is: the gun on screen fires, close sound, a streak from its muzzle. */
  private firstPersonShot(weapon: WeaponId, eye: Vec3, d: Vec3): void {
    this.view.shot(weapon);
    this.sound?.play(weapon, { volume: 0.85, rate: 0.97 + Math.random() * 0.06, echo: 0.15 });
    if (weapon === 'sniper') setTimeout(() => this.sound?.play('bolt', { volume: 0.5 }), 450);
    // the shot travels from the eye (as on the server); its streak starts at the gun on screen
    const mz = this.view.muzzleWorld(this.camera);
    const muzzle = mz ? { x: mz.x, y: mz.y, z: mz.z } : { x: eye.x, y: eye.y - 0.12, z: eye.z };
    if (mz) this.fx.muzzle(muzzle);
    if (weapon === 'sniper') this.fx.bullet(eye, d, muzzle);
    else this.fx.tracer(muzzle, this.pistolEnd(eye, d));
  }

  /** Bodies at a fractional server tick, between the two snapshots around it. */
  private interpolated(tick: number): BodySnap[] {
    const s = this.snaps;
    if (!s.length) return [];
    let a = s[0]!;
    let b = s[0]!;
    for (let k = 0; k < s.length; k++) {
      if (s[k]!.tick <= tick) a = s[k]!;
      if (s[k]!.tick >= tick) {
        b = s[k]!;
        break;
      }
      b = s[k]!;
    }
    const span = b.tick - a.tick;
    const k = span > 0 ? Math.max(0, Math.min(1, (tick - a.tick) / span)) : 1;
    return b.bodies.map((nb) => {
      const ob = a.bodies.find((x) => x.id === nb.id);
      if (!ob || ob.phase !== nb.phase) return nb;
      return { ...nb, x: lerp(ob.x, nb.x, k), y: lerp(ob.y, nb.y, k), z: lerp(ob.z, nb.z, k), yaw: lerpAngle(ob.yaw, nb.yaw, k), pitch: lerp(ob.pitch, nb.pitch, k) };
    });
  }
}

export const SERVER_HZ = TICK_HZ;
