// Other players and the computer enemies as skinned characters (企劃 八): player model C (MILITARY 1
// US) and the enemy model B (terrorist), each with its Mixamo clips, a gun in the right hand, a
// parachute while dropping, the spine bent to where the body aims.

import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { WeaponId } from '../../shared/constants';
import type { BodySnap } from '../../shared/net/snapshot';
import type { Assets } from './assets';

type Kind = 'player' | 'bot';

interface KindSpec {
  model: string;
  hips: string;
  spine: string[];
  hand: string;
  /** Nodes of the source model not to draw (the enemy model's own pistol hangs off its hips). */
  hide: string[];
}

const SPECS: Record<Kind, KindSpec> = {
  player: { model: 'player-military1', hips: 'mixamorigHips', spine: ['mixamorigSpine1', 'mixamorigSpine2'], hand: 'mixamorigRightHand', hide: [] },
  bot: { model: 'bot-terrorist', hips: 'hip', spine: ['spine', 'chest'], hand: 'R_wrist', hide: ['pistolow'] },
};

const HEIGHT = 1.8;
const UP = new THREE.Vector3(0, 1, 0);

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

interface Template {
  spec: KindSpec;
  scene: THREE.Object3D;
  clips: Map<string, THREE.AnimationClip>;
  /** Speed (m/s) each clip moves at when played at normal speed (from its root motion). */
  pace: Map<string, number>;
  scale: number;
  lift: number;
  /** Where each gun sits in the hand's frame (found once from the idle pose). */
  grips: Record<WeaponId, THREE.Matrix4>;
}

/** Loads both characters and the guns they carry; makes figures. */
export class FigureKit {
  private constructor(
    private readonly templates: Record<Kind, Template>,
    readonly guns: Record<WeaponId, THREE.Group>,
  ) {}

  static async load(assets: Assets): Promise<FigureKit> {
    const [sniperSrc, pistolSrc] = await Promise.all([assets.animated('weapons', 'sniper'), assets.animated('weapons', 'pistol')]);
    // the sniper file's barrel points +z; the pistol is taken out of its first-person arms
    const guns: Record<WeaponId, THREE.Group> = {
      sniper: gunFrom(sniperSrc.scene, new THREE.Vector3(0, -0.05, 0.28), true),
      pistol: gunFrom(pistolSrc.scene.getObjectByName('talon')!, new THREE.Vector3(0, -0.04, 0.02), false),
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
      const clips = new Map<string, THREE.AnimationClip>();
      const pace = new Map<string, number>();
      for (const c of g.animations) {
        pace.set(c.name, stripRootMotion(c, spec.hips) * scale * 0.01);
        clips.set(c.name, c);
      }
      const t: Template = { spec, scene, clips, pace, scale, lift: -box.min.y * scale, grips: {} as Record<WeaponId, THREE.Matrix4> };
      t.grips.sniper = grip(t, 'rifle_idle');
      t.grips.pistol = grip(t, 'pistol_idle');
      templates[kind] = t;
    }
    return new FigureKit(templates, guns);
  }

  make(bot: boolean): Figure {
    return new Figure(this.templates[bot ? 'bot' : 'player'], this.guns);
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

/**
 * The gun's pose in the hand's frame, taken from the first frame of the idle clip: in that pose the
 * barrel points straight ahead, level with the ground; other clips then move it with the hand.
 */
function grip(t: Template, clipName: string): THREE.Matrix4 {
  const scene = cloneSkinned(t.scene);
  const mixer = new THREE.AnimationMixer(scene);
  const clip = t.clips.get(clipName);
  if (clip) mixer.clipAction(clip).play();
  mixer.update(0);
  scene.updateMatrixWorld(true);
  const hand = scene.getObjectByName(t.spec.hand)!;
  const hp = hand.getWorldPosition(new THREE.Vector3());
  const forward = new THREE.Vector3(0, 0, 1); // Mixamo characters face +z
  // gun frame: barrel along -z, so its z axis is -forward; the hand's scale is undone so the gun keeps its size
  const z = forward.clone().negate();
  const x = new THREE.Vector3().crossVectors(UP, z).normalize();
  const y = new THREE.Vector3().crossVectors(z, x);
  const world = new THREE.Matrix4().makeBasis(x, y, z).setPosition(hp);
  return hand.matrixWorld.clone().invert().multiply(world);
}

const PARACHUTE = new THREE.MeshStandardMaterial({ color: '#b9a57e', side: THREE.DoubleSide, roughness: 0.9 });
const CHUTE_GEO = new THREE.SphereGeometry(2.2, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2.6);

export class Figure {
  readonly root = new THREE.Group();
  private readonly model: THREE.Object3D;
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions = new Map<string, THREE.AnimationAction>();
  private readonly spine: THREE.Object3D[];
  private readonly hand: THREE.Object3D;
  private readonly guns: Record<WeaponId, THREE.Object3D>;
  private readonly chute: THREE.Mesh;
  private current = '';
  private last: { x: number; z: number } | null = null;
  private speed = 0;
  private fireUntil = 0;

  constructor(
    private readonly t: Template,
    guns: Record<WeaponId, THREE.Group>,
  ) {
    this.model = cloneSkinned(t.scene);
    this.model.scale.multiplyScalar(t.scale);
    this.model.position.y = t.lift;
    this.model.rotation.y = Math.PI;
    this.root.add(this.model);
    this.mixer = new THREE.AnimationMixer(this.model);
    for (const [name, clip] of t.clips) this.actions.set(name, this.mixer.clipAction(clip));
    const death = this.actions.get('death');
    if (death) {
      death.setLoop(THREE.LoopOnce, 1);
      death.clampWhenFinished = true;
    }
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
  }

  /** The body fired: play the shot for a moment. */
  fire(): void {
    this.fireUntil = performance.now() + 250;
  }

  update(b: BodySnap, dt: number): void {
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
    const clip = this.pick(b, weapon);
    this.play(clip);
    const pace = this.t.pace.get(clip) ?? 0;
    const a = this.actions.get(clip);
    if (a) a.timeScale = pace > 0.3 ? Math.max(0.5, Math.min(1.8, this.speed / pace)) : b.crouch && this.speed < 0.4 ? 0 : 1;

    for (const w of ['sniper', 'pistol'] as const) this.guns[w].visible = w === weapon && b.phase !== 'dropping';

    this.mixer.update(dt);
    if (b.phase === 'alive') this.aim(b.pitch, b.yaw);
  }

  private pick(b: BodySnap, weapon: WeaponId): string {
    if (b.phase === 'dead') return 'death';
    if (b.phase === 'dropping') return 'falling_idle';
    if (b.crouch) return 'crouch_walk';
    const rifle = weapon === 'sniper';
    if (b.reloading && rifle && this.speed < 1) return 'rifle_reload';
    if (performance.now() < this.fireUntil && this.speed < 1) return rifle ? 'rifle_fire' : 'pistol_fire';
    if (this.speed < 0.5) return rifle ? 'rifle_idle' : 'pistol_idle';
    if (this.speed > 3.2) return 'rifle_run';
    return rifle ? 'rifle_walk' : 'pistol_walk';
  }

  private play(name: string): void {
    if (name === this.current) return;
    const next = this.actions.get(name);
    if (!next) return;
    const prev = this.actions.get(this.current);
    next.reset().play();
    if (prev) next.crossFadeFrom(prev, name === 'death' ? 0.1 : 0.2, false);
    this.current = name;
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

  dispose(): void {
    this.mixer.stopAllAction();
    this.root.removeFromParent();
  }
}
