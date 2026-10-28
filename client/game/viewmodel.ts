// The gun in the player's hands (grey-box until M2): drawn in front of the camera, kicks back on each
// shot, lowers while switching or reloading, and is hidden behind the scope.

import * as THREE from 'three';
import type { WeaponId } from '../../shared/constants';

export class ViewModel {
  readonly root = new THREE.Group();
  private readonly guns: Record<WeaponId, THREE.Group>;
  private kick = 0;
  private readonly flash: THREE.Mesh;

  constructor(camera: THREE.Camera) {
    const metal = new THREE.MeshLambertMaterial({ color: '#2b2c2e' });
    const wood = new THREE.MeshLambertMaterial({ color: '#5b4636' });
    const part = (g: THREE.Group, w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(x, y, z);
      g.add(mesh);
    };
    const pistol = new THREE.Group();
    part(pistol, 0.035, 0.05, 0.2, 0, 0, -0.1, metal); // slide
    part(pistol, 0.03, 0.11, 0.05, 0, -0.07, -0.02, metal); // grip
    const sniper = new THREE.Group();
    part(sniper, 0.04, 0.06, 0.7, 0, 0, -0.35, metal); // barrel and action
    part(sniper, 0.05, 0.09, 0.32, 0, -0.04, 0.12, wood); // stock
    const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.26, 12), metal);
    scope.rotation.x = Math.PI / 2;
    scope.position.set(0, 0.06, -0.2);
    sniper.add(scope);
    this.guns = { pistol, sniper };
    for (const g of [pistol, sniper]) this.root.add(g);
    this.flash = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), new THREE.MeshBasicMaterial({ color: '#ffd27a' }));
    this.root.add(this.flash);
    this.root.position.set(0.2, -0.2, -0.45);
    camera.add(this.root);
  }

  shot(): void {
    this.kick = 1;
  }

  update(dt: number, s: { weapon: WeaponId; scoped: boolean; lowered: boolean; visible: boolean }): void {
    this.kick = Math.max(0, this.kick - dt * 8);
    this.guns.pistol.visible = s.weapon === 'pistol';
    this.guns.sniper.visible = s.weapon === 'sniper';
    this.root.visible = s.visible && !s.scoped;
    const low = s.lowered ? 0.12 : 0;
    this.root.position.set(0.2, -0.2 - low, -0.45 + this.kick * 0.05);
    this.root.rotation.x = this.kick * 0.15 - low;
    this.flash.visible = this.kick > 0.75;
    this.flash.position.set(0, 0.01, s.weapon === 'sniper' ? -0.72 : -0.22);
  }
}
