// Grey-box stand-ins for other players until the real characters arrive in M2: boxes for the four hit
// zones (so what you see is what you hit), a gun, a parachute while dropping.

import * as THREE from 'three';
import { RULES } from '../../shared/constants';
import type { BodySnap } from '../../shared/net/snapshot';

const PALETTE = ['#4a7fb5', '#c9a227', '#7a9a4a', '#a0522d', '#8a5aa8', '#4f7f78'];
const K = RULES.move.crouchHeight / RULES.move.standHeight;

export class Figure {
  readonly root = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly gun: THREE.Mesh;
  private readonly chute: THREE.Mesh;

  constructor(id: number, bot: boolean) {
    const color = new THREE.Color(bot ? '#7d3b30' : PALETTE[id % PALETTE.length]!);
    const skin = new THREE.MeshLambertMaterial({ color: '#c8a27a' });
    const cloth = new THREE.MeshLambertMaterial({ color });
    const dark = new THREE.MeshLambertMaterial({ color: '#2e2f31' });
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(x, y + h / 2, z);
      mesh.castShadow = true;
      this.body.add(mesh);
      return mesh;
    };
    // same sizes as shared/sim/hitbox.ts (z forward is -z in three.js, so the forward offsets are negated)
    box(0.4, 0.58, 0.26, 0, 0.9, 0, cloth); // torso
    box(0.13, 0.63, 0.2, -0.265, 0.85, -0.09, cloth); // arms
    box(0.13, 0.63, 0.2, 0.265, 0.85, -0.09, cloth);
    box(0.18, 0.9, 0.24, -0.095, 0, 0, dark); // legs
    box(0.18, 0.9, 0.24, 0.095, 0, 0, dark);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), skin);
    head.position.set(0, RULES.move.standEye, -0.02);
    head.castShadow = true;
    this.body.add(head);
    this.gun = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.09, 0.3), dark);
    this.gun.position.set(0.12, 1.3, -0.35);
    this.body.add(this.gun);
    this.root.add(this.body);
    this.chute = new THREE.Mesh(
      new THREE.SphereGeometry(2.2, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2.6),
      new THREE.MeshLambertMaterial({ color: '#c9b48a', side: THREE.DoubleSide }),
    );
    this.chute.position.y = 4.5;
    this.root.add(this.chute);
  }

  update(b: BodySnap): void {
    this.root.visible = b.phase === 'alive' || b.phase === 'dropping';
    this.root.position.set(b.x, b.y, b.z);
    this.root.rotation.y = b.yaw;
    this.body.scale.y = b.crouch ? K : 1;
    this.chute.visible = b.phase === 'dropping';
    this.gun.scale.z = b.weapon === 'sniper' ? 3.5 : 1;
    this.gun.position.z = b.weapon === 'sniper' ? -0.6 : -0.35;
  }

  dispose(): void {
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    this.root.removeFromParent();
  }
}
