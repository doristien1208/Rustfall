// Other players and the computer enemies as skinned characters (企劃 八): player model C (MILITARY 1
// US) and the enemy model B (terrorist), each with its Mixamo clips, a gun in the right hand, a
// parachute while dropping, the spine bent to where the body aims.
//
// Each clip is split in two: the legs come from the walk/run/crouch clips, the upper body from the
// gun clips (hold, rifle shot, reload). So a body that walks while shooting shows both, and the gun
// stays in the hands whatever the legs do. A pistol shot is a kick of the hand, not its clip: that
// clip pulls the gun up beside the head for its first 0.7 s, all a 250 ms shot would show.

import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { WeaponId } from '../../shared/constants';
import type { BodySnap } from '../../shared/net/snapshot';
import type { Assets } from './assets';

type Kind = 'player' | 'bot';

interface KindSpec {
  model: string;
  hips: string;
  /** First bone of the upper body: it and everything under it play the gun clips. */
  upper: string;
  /** Bones bent to the aim. */
  spine: string[];
  hand: string;
  /** First finger bone of the right hand: the palm is half way between it and the wrist. */
  finger: string;
  /** Nodes of the source model not to draw (the enemy model's own pistol hangs off its hips). */
  hide: string[];
}

const SPECS: Record<Kind, KindSpec> = {
  player: {
    model: 'player-military1',
    hips: 'mixamorigHips',
    upper: 'mixamorigSpine',
    spine: ['mixamorigSpine1', 'mixamorigSpine2'],
    hand: 'mixamorigRightHand',
    finger: 'mixamorigRightHandIndex1',
    hide: [],
  },
  bot: { model: 'bot-terrorist', hips: 'hip', upper: 'spine', spine: ['spine', 'chest'], hand: 'R_wrist', finger: 'R_middle1', hide: ['pistolow'] },
};

const HEIGHT = 1.8;
const UP = new THREE.Vector3(0, 1, 0);
/** How long a shot shows (ms), and how far a pistol shot flips the hand up (radians). */
const SHOT_MS = 250;
const KICK = 0.3;
/** Above this speed (m/s) the legs run; above SPRINT the arms run too (gun lowered). */
const RUN = 3.2;
const SPRINT = 5.6;

/** A gun model re-centred so its barrel points along -z, in metres, with its grip at the origin. */
function gunFrom(src: THREE.Object3D, grip: THREE.Vector3, flip: boolean): THREE.Group {
  // keep the turn and size the node has inside its file (the files are in centimetres)
  src.updateWorldMatrix(true, false);
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  src.matrixWorld.decompose(new THREE.Vector3(), q, s);
  const inner = src.clone(true);
  inner.position.set(0, 0, 0);
  inner.quaternion.copy(q);
  if (flip) inner.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(UP, Math.PI));
  inner.scale.copy(s).multiplyScalar(0.01);
  inner.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(inner);
  const c = box.getCenter(new THREE.Vector3());
  inner.position.sub(c).sub(grip);
  const g = new THREE.Group();
  g.add(inner);
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) o.castShadow = true;
  });
  return g;
}

/**
 * Front of a gun's barrel in `frame`'s space: the middle of its foremost vertices (barrels point -z).
 * Matrices must be up to date.
 */
export function muzzleIn(gun: THREE.Object3D, frame: THREE.Object3D): THREE.Vector3 {
  gun.updateWorldMatrix(true, true);
  const inv = frame.matrixWorld.clone().invert();
  const pts: THREE.Vector3[] = [];
  gun.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || !o.visible) return;
    const a = o.geometry.getAttribute('position') as THREE.BufferAttribute;
    const m = inv.clone().multiply(o.matrixWorld);
    for (let i = 0; i < a.count; i++) pts.push(new THREE.Vector3().fromBufferAttribute(a, i).applyMatrix4(m));
  });
  let minZ = Infinity;
  for (const p of pts) minZ = Math.min(minZ, p.z);
  const front = pts.filter((p) => p.z < minZ + 0.02);
  const c = new THREE.Vector3();
  for (const p of front) c.add(p);
  return front.length ? c.divideScalar(front.length) : c;
}

interface Template {
  spec: KindSpec;
  scene: THREE.Object3D;
  /** Each clip's upper-body and lower-body halves. */
  upper: Map<string, THREE.AnimationClip>;
  lower: Map<string, THREE.AnimationClip>;
  /** Speed (m/s) each clip moves at when played at normal speed (from its root motion). */
  pace: Map<string, number>;
  scale: number;
  lift: number;
  /** Where each gun sits in the hand's frame (found once from the hold pose). */
  grips: Record<WeaponId, THREE.Matrix4>;
}

/** Loads both characters and the guns they carry; makes figures. */
export class FigureKit {
  /** Muzzle of each gun in the gun's own frame. */
  readonly muzzles: Record<WeaponId, THREE.Vector3>;

  private constructor(
    private readonly templates: Record<Kind, Template>,
    readonly guns: Record<WeaponId, THREE.Group>,
  ) {
    this.muzzles = { sniper: muzzleIn(guns.sniper, guns.sniper), pistol: muzzleIn(guns.pistol, guns.pistol) };
  }

  static async load(assets: Assets): Promise<FigureKit> {
    const [sniperSrc, pistolSrc] = await Promise.all([assets.animated('weapons', 'sniper'), assets.animated('weapons', 'pistol')]);
    // both barrels point +z in their files, so both are turned round; the pistol is taken out of its
    // first-person arms (its handle is the low part at the back: the hand holds it there; unturned,
    // it pointed back at its holder's face until v1.0.2)
    const guns: Record<WeaponId, THREE.Group> = {
      sniper: gunFrom(sniperSrc.scene, new THREE.Vector3(0, -0.05, 0.28), true),
      pistol: gunFrom(pistolSrc.scene.getObjectByName('talon')!, new THREE.Vector3(0, -0.05, 0.09), true),
    };
    const templates = {} as Record<Kind, Template>;
    for (const kind of ['player', 'bot'] as const) {
      const spec = SPECS[kind];
      const g = await assets.animated('characters', spec.model);
      // a private copy: the loaded file may be shown elsewhere (the asset gallery) and moved there
      const scene = cloneSkinned(g.scene);
      scene.position.set(0, 0, 0);
      scene.rotation.set(0, 0, 0);
      scene.scale.set(1, 1, 1);
      scene.updateMatrixWorld(true);
      for (const n of spec.hide) {
        const o = scene.getObjectByName(n);
        if (o) o.visible = false;
      }
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.castShadow = true;
          o.frustumCulled = false; // skinned bounds follow the bind pose, not the animation
        }
      });
      // normalise height, feet on the ground, facing -z like the body's yaw
      const box = new THREE.Box3().setFromObject(scene);
      const scale = HEIGHT / (box.max.y - box.min.y);
      const upperBones = new Set<string>();
      scene.getObjectByName(spec.upper)?.traverse((o) => upperBones.add(o.name));
      const upper = new Map<string, THREE.AnimationClip>();
      const lower = new Map<string, THREE.AnimationClip>();
      const pace = new Map<string, number>();
      for (const c of g.animations) {
        // the source clips are shared with other users of the file: work on a copy
        const clip = c.clone();
        pace.set(clip.name, stripRootMotion(clip, spec.hips) * scale * 0.01);
        const isUpper = (t: THREE.KeyframeTrack) => upperBones.has(t.name.slice(0, t.name.lastIndexOf('.')));
        upper.set(clip.name, new THREE.AnimationClip(`${clip.name}@upper`, clip.duration, clip.tracks.filter(isUpper)));
        lower.set(clip.name, new THREE.AnimationClip(`${clip.name}@lower`, clip.duration, clip.tracks.filter((t) => !isUpper(t))));
      }
      // scoped, the rifle is held up on the shot's first frame (its hold is a low ready, pointing aside)
      for (const half of [upper, lower]) {
        const shot = half.get('rifle_fire');
        if (shot) half.set('rifle_aim', stillFrame(shot));
      }
      const t: Template = { spec, scene, upper, lower, pace, scale, lift: -box.min.y * scale, grips: {} as Record<WeaponId, THREE.Matrix4> };
      t.grips.sniper = grip(t, g.animations, 'rifle_fire');
      t.grips.pistol = grip(t, g.animations, 'pistol_idle');
      templates[kind] = t;
    }
    return new FigureKit(templates, guns);
  }

  make(bot: boolean): Figure {
    return new Figure(this.templates[bot ? 'bot' : 'player'], this.guns, this.muzzles);
  }
}

/**
 * Removes the walk forward from a clip's hips track (the server moves the body), returning how fast
 * the clip walked in source units per second.
 */
function stripRootMotion(clip: THREE.AnimationClip, hips: string): number {
  const track = clip.tracks.find((t) => t.name === `${hips}.position`);
  if (!track || clip.duration <= 0) return 0;
  const v = track.values;
  const n = v.length / 3;
  // Mixamo armatures are z-up inside a rotated root: x and y are horizontal
  const dist = Math.hypot(v[n * 3 - 3]! - v[0]!, v[n * 3 - 2]! - v[1]!);
  for (let i = 0; i < n; i++) {
    v[i * 3] = v[0]!;
    v[i * 3 + 1] = v[1]!;
  }
  return dist / clip.duration;
}

/** The first frame of a clip, held. */
function stillFrame(clip: THREE.AnimationClip): THREE.AnimationClip {
  const tracks = clip.tracks.map((t) => {
    const k = t.clone();
    k.times = k.times.slice(0, 1);
    k.values = k.values.slice(0, k.getValueSize());
    return k;
  });
  return new THREE.AnimationClip(`${clip.name}@still`, 1, tracks);
}

/**
 * The gun's pose in the hand's frame, taken from the first frame of a clip that aims it (the pistol's
 * hold, the rifle's shot): the grip sits in the right palm and the barrel points straight ahead. Other
 * clips then move the gun with the hand. (The rifle's hold is a low ready whose palms are no guide:
 * on the enemy model the left hand hangs below the right, which stood the rifle on its muzzle.)
 */
function grip(t: Template, clips: THREE.AnimationClip[], clipName: string): THREE.Matrix4 {
  const scene = cloneSkinned(t.scene);
  const mixer = new THREE.AnimationMixer(scene);
  const clip = clips.find((c) => c.name === clipName);
  if (clip) mixer.clipAction(clip).play();
  mixer.update(0);
  scene.updateMatrixWorld(true);
  const at = (n: string) => scene.getObjectByName(n)!.getWorldPosition(new THREE.Vector3());
  const palm = at(t.spec.hand).lerp(at(t.spec.finger), 0.5);
  // gun frame: barrel along -z, so its z axis points back (Mixamo characters face +z)
  const z = new THREE.Vector3(0, 0, -1);
  const x = new THREE.Vector3().crossVectors(UP, z).normalize();
  const y = new THREE.Vector3().crossVectors(z, x);
  const world = new THREE.Matrix4().makeBasis(x, y, z).setPosition(palm);
  const hand = scene.getObjectByName(t.spec.hand)!;
  return hand.matrixWorld.clone().invert().multiply(world);
}

/** The scope's glint (企劃 五: a computer sniper's lens flashes while it aims, a warning to the player). */
const GLINT = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.2, 'rgba(255,240,200,0.9)');
  r.addColorStop(1, 'rgba(255,220,150,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: false, fog: false });
})();

const PARACHUTE = new THREE.MeshStandardMaterial({ color: '#b9a57e', side: THREE.DoubleSide, roughness: 0.9 });
const CHUTE_GEO = new THREE.SphereGeometry(2.2, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2.6);

/** One half of the body (legs or upper body) playing one clip at a time, crossfading between them. */
class Slot {
  private readonly actions = new Map<string, THREE.AnimationAction>();
  current = '';

  constructor(mixer: THREE.AnimationMixer, clips: Map<string, THREE.AnimationClip>) {
    for (const [name, clip] of clips) {
      const a = mixer.clipAction(clip);
      if (name === 'death') {
        a.setLoop(THREE.LoopOnce, 1);
        a.clampWhenFinished = true;
      }
      this.actions.set(name, a);
    }
  }

  play(name: string, timeScale = 1): void {
    const next = this.actions.get(name);
    if (!next) return;
    next.timeScale = timeScale;
    if (name === this.current) return;
    const prev = this.actions.get(this.current);
    next.reset().play();
    if (prev) next.crossFadeFrom(prev, name === 'death' ? 0.1 : 0.2, false);
    this.current = name;
  }
}

export class Figure {
  readonly root = new THREE.Group();
  private readonly model: THREE.Object3D;
  private readonly mixer: THREE.AnimationMixer;
  private readonly legs: Slot;
  private readonly arms: Slot;
  private readonly spine: THREE.Object3D[];
  private readonly hand: THREE.Object3D;
  private readonly guns: Record<WeaponId, THREE.Object3D>;
  private readonly chute: THREE.Mesh;
  private readonly glint = new THREE.Sprite(GLINT);
  private last: { x: number; z: number } | null = null;
  private speed = 0;
  private fireUntil = 0;

  constructor(
    private readonly t: Template,
    guns: Record<WeaponId, THREE.Group>,
    private readonly muzzles: Record<WeaponId, THREE.Vector3>,
  ) {
    this.model = cloneSkinned(t.scene);
    this.model.scale.multiplyScalar(t.scale);
    this.model.position.y = t.lift;
    this.model.rotation.y = Math.PI;
    this.root.add(this.model);
    this.mixer = new THREE.AnimationMixer(this.model);
    this.legs = new Slot(this.mixer, t.lower);
    this.arms = new Slot(this.mixer, t.upper);
    this.spine = t.spec.spine.map((n) => this.model.getObjectByName(n)).filter((o): o is THREE.Object3D => !!o);
    this.hand = this.model.getObjectByName(t.spec.hand)!;
    this.guns = { sniper: guns.sniper.clone(), pistol: guns.pistol.clone() };
    for (const w of ['sniper', 'pistol'] as const) {
      const g = this.guns[w];
      g.matrixAutoUpdate = false;
      g.matrix.copy(t.grips[w]);
      this.hand.add(g);
    }
    this.chute = new THREE.Mesh(CHUTE_GEO, PARACHUTE);
    this.chute.position.y = 4.5;
    this.root.add(this.chute);
    // on the scope's front lens: back from the muzzle, above the barrel
    this.glint.position.copy(muzzles.sniper).add(new THREE.Vector3(0, 0.07, 0.55));
    this.glint.visible = false;
    this.guns.sniper.add(this.glint);
  }

  /** Where the gun in its hands points from (world), or null when no gun shows. */
  muzzle(): THREE.Vector3 | null {
    for (const w of ['sniper', 'pistol'] as const) {
      const g = this.guns[w];
      if (!g.visible || !this.root.visible) continue;
      g.updateWorldMatrix(true, false);
      return g.localToWorld(this.muzzles[w].clone());
    }
    return null;
  }

  /** The body fired: play the shot for a moment. */
  fire(): void {
    this.fireUntil = performance.now() + SHOT_MS;
  }

  /** `viewer`: the camera, for the scope glint (it shows only to someone in front of the scope). */
  update(b: BodySnap, dt: number, viewer?: THREE.Vector3): void {
    this.root.visible = b.phase === 'alive' || b.phase === 'dropping' || b.phase === 'dead';
    if (!this.root.visible) {
      this.last = null;
      return;
    }
    this.root.position.set(b.x, b.y, b.z);
    this.root.rotation.y = b.yaw;
    this.chute.visible = b.phase === 'dropping';

    if (this.last && dt > 0) {
      const v = Math.hypot(b.x - this.last.x, b.z - this.last.z) / dt;
      this.speed += (Math.min(v, 12) - this.speed) * Math.min(1, dt * 10);
    }
    this.last = { x: b.x, z: b.z };

    const weapon = b.weapon as WeaponId;
    this.animate(b, weapon);
    for (const w of ['sniper', 'pistol'] as const) this.guns[w].visible = w === weapon && b.phase !== 'dropping';
    this.glint.visible = false;
    if (b.bot && b.scoped && b.phase === 'alive' && viewer) {
      const fx = -Math.sin(b.yaw);
      const fz = -Math.cos(b.yaw);
      const dx = viewer.x - b.x;
      const dz = viewer.z - b.z;
      const facing = (fx * dx + fz * dz) / (Math.hypot(dx, dz) || 1);
      if (facing > 0.85) {
        // brighter the straighter it points at the viewer, with a slow flicker
        const k = (facing - 0.85) / 0.15;
        this.glint.visible = true;
        this.glint.material.opacity = 1;
        this.glint.scale.setScalar(0.012 + 0.02 * k * (0.8 + 0.2 * Math.sin(performance.now() / 90)));
      }
    }

    this.mixer.update(dt);
    if (b.phase === 'alive') {
      this.aim(b.pitch, b.yaw);
      if (weapon === 'pistol') this.kick(b.yaw);
    }
  }

  private animate(b: BodySnap, weapon: WeaponId): void {
    if (b.phase === 'dead' || b.phase === 'dropping') {
      const whole = b.phase === 'dead' ? 'death' : 'falling_idle';
      this.legs.play(whole);
      this.arms.play(whole);
      return;
    }
    const rifle = weapon === 'sniper';
    const hold = rifle ? (b.scoped ? 'rifle_aim' : 'rifle_idle') : 'pistol_idle';
    const moving = this.speed > 0.5;
    // legs: walk, run or crouch at the body's speed; standing still they take the hold pose
    const legs = b.crouch ? 'crouch_walk' : !moving ? hold : this.speed > RUN ? 'rifle_run' : rifle ? 'rifle_walk' : 'pistol_walk';
    const pace = this.t.pace.get(legs) ?? 0;
    const rate = pace > 0.3 ? Math.max(0.5, Math.min(1.8, this.speed / pace)) : b.crouch && !moving ? 0 : 1;
    this.legs.play(legs, rate);
    // upper body: the rifle's shot, the rifle reload, else the gun pose (lowered while sprinting)
    let arms = hold;
    if (rifle && performance.now() < this.fireUntil) arms = 'rifle_fire';
    else if (b.reloading && rifle) arms = 'rifle_reload';
    else if (this.speed > SPRINT && !b.crouch) arms = 'rifle_run';
    this.arms.play(arms, arms === 'rifle_run' ? rate : 1);
  }

  /** Bends the spine up or down to the aim (pitch, radians, up positive). */
  private aim(pitch: number, yaw: number): void {
    if (!this.spine.length) return;
    this.model.updateMatrixWorld(true);
    const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    const turn = new THREE.Quaternion().setFromAxisAngle(right, pitch / this.spine.length);
    const parent = new THREE.Quaternion();
    for (const bone of this.spine) {
      bone.parent!.getWorldQuaternion(parent);
      // local = parent⁻¹ · turn · parent · local
      const q = parent.clone().invert().multiply(turn).multiply(parent);
      bone.quaternion.premultiply(q);
      bone.updateMatrixWorld(true);
    }
  }

  /** A pistol shot: the hand flips the gun up and settles back by the end of the shot. */
  private kick(yaw: number): void {
    const left = this.fireUntil - performance.now();
    if (left <= 0) return;
    this.model.updateMatrixWorld(true);
    const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    const turn = new THREE.Quaternion().setFromAxisAngle(right, (KICK * left) / SHOT_MS);
    const parent = this.hand.parent!.getWorldQuaternion(new THREE.Quaternion());
    this.hand.quaternion.premultiply(parent.clone().invert().multiply(turn).multiply(parent));
    this.hand.updateMatrixWorld(true);
  }

  dispose(): void {
    this.mixer.stopAllAction();
    this.root.removeFromParent();
  }
}
