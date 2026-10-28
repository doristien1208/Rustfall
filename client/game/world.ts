// Draws the grey-box map: tinted ground per zone, rail tracks, every shape with one InstancedMesh per
// geometry (GPU instancing, 企劃 十), ladders, sky light and fog. Used by the game and the M0 viewer.

import * as THREE from 'three';
import { bottom, type Shape } from '../../shared/map/geom';
import { LADDERS, MAP_HALF, SHAPES, ZONES } from '../../shared/map/layout';

export const COLORS: Record<Shape['kind'], string> = {
  building: '#8a8a85',
  lookout: '#4f7f78',
  parapet: '#76736c',
  access: '#6e6f6b',
  hall: '#9c8f80',
  wall: '#6e6f6b',
  wagon: '#8b4a2b',
  container: '#a0522d',
  car: '#5b4636',
  barrier: '#c4bfb3',
  rubble: '#9a958c',
  tank: '#b7b09c',
  trunk: '#5b4636',
  canopy: '#5e6b3a',
};

export const SKY = '#b8c2c7';

export interface World {
  /** Meshes a click or a ray can land on. */
  pickable: THREE.Object3D[];
  sun: THREE.DirectionalLight;
}

export function buildWorld(scene: THREE.Scene, opts: { shadows: boolean; fogNear?: number; fogFar?: number }): World {
  scene.background = new THREE.Color(SKY);
  scene.fog = new THREE.Fog(SKY, opts.fogNear ?? 260, opts.fogFar ?? 520);
  scene.add(new THREE.HemisphereLight('#dfe6ea', '#6b6458', 1.6));
  const sun = new THREE.DirectionalLight('#fff4e0', 1.8);
  sun.position.set(-80, 160, -60);
  sun.castShadow = opts.shadows;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -140, right: 140, top: 140, bottom: -140, near: 10, far: 400 });
  scene.add(sun);

  const pickable: THREE.Object3D[] = [];
  const groundPatch = (x0: number, z0: number, x1: number, z1: number, color: string): void => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), new THREE.MeshLambertMaterial({ color }));
    m.rotation.x = -Math.PI / 2;
    m.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2);
    m.receiveShadow = true;
    scene.add(m);
    pickable.push(m);
  };
  const H = MAP_HALF;
  groundPatch(-H, -H, ZONES.cityEastX, ZONES.forestNorthZ, '#a39e94');
  groundPatch(ZONES.cityEastX, -H, ZONES.factoryWestX, ZONES.forestNorthZ, '#857c70');
  groundPatch(ZONES.factoryWestX, -H, H, ZONES.forestNorthZ, '#93918b');
  groundPatch(-H, ZONES.forestNorthZ, H, H, '#66704a');
  const grid = new THREE.GridHelper(H * 2, H / 5, '#000000', '#000000');
  (grid.material as THREE.Material).opacity = 0.08;
  (grid.material as THREE.Material).transparent = true;
  grid.position.y = 0.02;
  scene.add(grid);

  for (const x of [-7, 0, 7]) {
    const t = new THREE.Mesh(new THREE.PlaneGeometry(1.5, ZONES.forestNorthZ + H), new THREE.MeshLambertMaterial({ color: '#5a5048' }));
    t.rotation.x = -Math.PI / 2;
    t.position.set(x, 0.03, (ZONES.forestNorthZ - H) / 2);
    scene.add(t);
  }

  const boxGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const cylGeo = new THREE.CylinderGeometry(1, 1, 1, 20).translate(0, 0.5, 0);
  const canopyGeo = new THREE.IcosahedronGeometry(1, 1).scale(1, 0.5, 1).translate(0, 0.5, 0);
  const instanced = (geo: THREE.BufferGeometry, list: Shape[]): void => {
    const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ flatShading: geo === canopyGeo }), list.length);
    const m = new THREE.Matrix4();
    const color = new THREE.Color();
    list.forEach((s, i) => {
      const sx = s.shape === 'box' ? s.w : geo === cylGeo ? s.r : s.r;
      const sz = s.shape === 'box' ? s.d : geo === cylGeo ? s.r : s.r;
      m.makeScale(sx, s.h, sz);
      m.setPosition(s.x, bottom(s), s.z);
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, color.set(COLORS[s.kind]));
    });
    mesh.castShadow = opts.shadows;
    mesh.receiveShadow = opts.shadows;
    scene.add(mesh);
    pickable.push(mesh);
  };
  instanced(boxGeo, SHAPES.filter((s) => s.shape === 'box'));
  instanced(cylGeo, SHAPES.filter((s) => s.shape === 'cyl' && s.kind !== 'canopy'));
  instanced(canopyGeo, SHAPES.filter((s) => s.kind === 'canopy'));

  // ladders: two rails and rungs, drawn as thin boxes
  const ladderMat = new THREE.MeshLambertMaterial({ color: '#c9a227' });
  for (const l of LADDERS) {
    const g = new THREE.Group();
    const railGeo = new THREE.BoxGeometry(0.06, l.top + 1, 0.06).translate(0, (l.top + 1) / 2, 0);
    for (const side of [-1, 1]) {
      const r = new THREE.Mesh(railGeo, ladderMat);
      r.position.x = (side * l.width) / 2;
      g.add(r);
    }
    const rungs = Math.floor(l.top / 0.35);
    const rungGeo = new THREE.BoxGeometry(l.width, 0.04, 0.04);
    const rungMesh = new THREE.InstancedMesh(rungGeo, ladderMat, rungs);
    const m = new THREE.Matrix4();
    for (let i = 0; i < rungs; i++) rungMesh.setMatrixAt(i, m.makeTranslation(0, 0.3 + i * 0.35, 0));
    g.add(rungMesh);
    g.position.set(l.x + l.nx * 0.08, 0, l.z + l.nz * 0.08);
    g.rotation.y = Math.atan2(l.nx, l.nz);
    scene.add(g);
  }

  return { pickable, sun };
}
