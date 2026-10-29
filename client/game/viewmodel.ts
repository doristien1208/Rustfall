// The gun in the player's hands, drawn in a scene of its own over the world (so it never sinks into a
// wall): the pistol with its first-person arms and their clips (fire, reload), the sniper rifle on
// its own. Kicks back on each shot, bobs while walking, lowers while switching, and is hidden behind
// the scope.

import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { RULES, type WeaponId } from '../../shared/constants';
import type { Assets } from './assets';
import { muzzleIn, type FigureKit } from './figures';

interface Rig {
  root: THREE.Object3D;
  /** Rest position in front of the camera, and turn about the vertical axis. */
  rest: THREE.Vector3;
  yaw: number;
  /** Muzzle, in the rig's frame. */
  muzzle: THREE.Vector3;
  mixer?: THREE.AnimationMixer;
  idle?: THREE.AnimationAction;
  fire?: THREE.AnimationAction;
  reload?: THREE.AnimationAction;
}

/**
 * Parts of the pistol file's single 9 s clip (30 fps frames). Only the idle part has the right hand
 * closed round the grip; the shot and the reload end back in that pose. The idle part moves the arms
 * a lot, so one still frame of it is used; the drift and a little breathing give the life.
 */
const PISTOL_CLIPS = { idle: [230, 231], fire: [0, 15], reload: [15, 69] } as const;

export class ViewModel {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(60, 1, 0.01, 20);
  private rigs: Partial<Record<WeaponId, Rig>> = {};
  private kick = 0;
  private bob = 0;
  private reloading = false;
  private weapon: WeaponId = 'pistol';
  private readonly flash: THREE.Mesh;

  constructor() {
    this.scene.add(new THREE.HemisphereLight('#e6ecef', '#4d473d', 1.2));
    const key = new THREE.DirectionalLight('#fff1dc', 2);
    key.position.set(-1, 2, 1);
    this.scene.add(key, this.camera);
    this.flash = new THREE.Mesh(new THREE.SphereGeometry(0.025, 8, 6), new THREE.MeshBasicMaterial({ color: '#ffd27a' }));
    this.flash.visible = false;
    this.camera.add(this.flash);
  }

  async load(assets: Assets, kit: FigureKit): Promise<void> {
    // pistol: the arms file faces +z with the shoulders at the back, in centimetres; turned round,
    // the shoulders sit just behind the eye and the pistol about half a metre ahead
    const src = await assets.animated('weapons', 'pistol');
    const arms = cloneSkinned(src.scene);
    arms.scale.setScalar(0.01);
    arms.traverse((o) => {
      if (o instanceof THREE.Mesh) o.frustumCulled = false;
    });
    const pistol: Rig = { root: arms, rest: new THREE.Vector3(0.11, -0.15, -0.46), yaw: Math.PI, muzzle: new THREE.Vector3() };
    const all = src.animations[0];
    if (all) {
      const mixer = new THREE.AnimationMixer(arms);
      const part = (name: string, [a, b]: readonly [number, number], once: boolean) => {
        const act = mixer.clipAction(THREE.AnimationUtils.subclip(all, name, a, b, 30));
        if (once) act.setLoop(THREE.LoopOnce, 1);
        return act;
      };
      pistol.mixer = mixer;
      pistol.idle = part('idle', PISTOL_CLIPS.idle, false);
      pistol.fire = part('fire', PISTOL_CLIPS.fire, true);
      pistol.reload = part('reload', PISTOL_CLIPS.reload, true);
      // stretch the reload clip to the game's reload time
      pistol.reload.timeScale = (PISTOL_CLIPS.reload[1] - PISTOL_CLIPS.reload[0]) / 30 / RULES.weapons.pistol.reload;
      // one clip at a time (two at once would blend half and half): back to idle when a one-off ends
      mixer.addEventListener('finished', () => {
        pistol.idle!.reset().play();
      });
      pistol.idle.play();
      mixer.update(0);
    }
    // sniper: the same rifle the figures carry, its grip in the right hand's place
    const rifle = kit.guns.sniper.clone();
    const sniper: Rig = { root: rifle, rest: new THREE.Vector3(0.15, -0.19, -0.34), yaw: 0, muzzle: new THREE.Vector3() };
    for (const r of [pistol, sniper]) {
      this.camera.add(r.root);
      // the muzzle at rest, in the camera's frame (the pistol already in its idle pose)
      r.root.position.copy(r.rest);
      r.root.rotation.set(0, r.yaw, 0);
      r.muzzle.copy(muzzleIn(r === pistol ? arms.getObjectByName('talon')! : rifle, this.camera));
      r.root.visible = false;
    }
    this.rigs = { pistol, sniper };
  }

  /** Copies the world's sky light so the guns match it. */
  setEnvironment(env: THREE.Texture | null): void {
    this.scene.environment = env;
  }

  shot(weapon: WeaponId): void {
    this.kick = 1;
    const r = this.rigs[weapon];
    if (r?.fire) this.only(r, r.fire);
  }

  update(
    dt: number,
    s: { weapon: WeaponId; scoped: boolean; lowered: boolean; reloading: boolean; visible: boolean; moving: number; aspect: number; fov: number; drift?: { yaw: number; pitch: number } },
  ): void {
    if (Math.abs(this.camera.aspect - s.aspect) > 1e-4 || Math.abs(this.camera.fov - s.fov) > 0.01) {
      this.camera.aspect = s.aspect;
      this.camera.fov = s.fov;
      this.camera.updateProjectionMatrix();
    }
    this.kick = Math.max(0, this.kick - dt * 8);
    this.bob += dt * (4 + 6 * s.moving);
    this.flash.visible = false;
    for (const w of ['pistol', 'sniper'] as const) {
      const r = this.rigs[w];
      if (!r) continue;
      r.root.visible = s.visible && !s.scoped && w === s.weapon;
      if (w === s.weapon) this.weapon = w;
      if (w !== s.weapon) continue;
      // reload: the pistol plays its clip; the rifle just dips
      if (s.reloading && !this.reloading && r.reload) this.only(r, r.reload);
      const dip = (s.lowered && !(s.reloading && r.reload) ? 0.12 : 0) + (s.reloading && !r.reload ? 0.04 : 0);
      const sway = 0.006 * s.moving + 0.0012; // walking bob, or breathing when still
      const drift = s.drift ?? { yaw: 0, pitch: 0 };
      r.root.position.set(r.rest.x + Math.sin(this.bob) * sway, r.rest.y - dip + Math.abs(Math.cos(this.bob)) * sway, r.rest.z + this.kick * 0.04);
      r.root.rotation.set(this.kick * 0.12 - dip + drift.pitch, r.yaw + drift.yaw, 0);
      r.mixer?.update(dt);
      this.flash.visible = r.root.visible && this.kick > 0.75;
      this.flash.position.copy(r.muzzle).add(r.root.position).sub(r.rest);
      if (this.flash.visible) this.flash.scale.setScalar(w === 'sniper' ? 1.6 : 1);
    }
    this.reloading = s.reloading;
  }

  /**
   * The muzzle as the player sees it, placed in the world: the same spot on screen through the main
   * camera (its field of view differs from the gun's), at the same distance from the eye. Null while
   * the gun is hidden (scoped).
   */
  muzzleWorld(main: THREE.PerspectiveCamera): THREE.Vector3 | null {
    const r = this.rigs[this.weapon];
    if (!r?.root.visible) return null;
    const p = r.muzzle.clone().add(r.root.position).sub(r.rest);
    const ndc = p.clone().applyMatrix4(this.camera.projectionMatrix);
    main.updateMatrixWorld();
    const eye = main.getWorldPosition(new THREE.Vector3());
    const dir = new THREE.Vector3(ndc.x, ndc.y, 0.5).unproject(main).sub(eye).normalize();
    return eye.addScaledVector(dir, p.length());
  }

  /** Plays one clip of the rig alone, from its start. */
  private only(r: Rig, act: THREE.AnimationAction): void {
    for (const a of [r.idle, r.fire, r.reload]) if (a && a !== act) a.stop();
    act.reset().play();
  }

  render(renderer: THREE.WebGLRenderer): void {
    if (!Object.values(this.rigs).some((r) => r?.root.visible)) return;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = true;
  }
}
