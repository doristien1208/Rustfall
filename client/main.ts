// M0 grey-box viewer: draws shared/map/layout.ts. Click any spot (a roof, a wagon, the street) to
// see the ground a player standing there can see; sniping is not tied to fixed perches.
// Query: ?view=top|bird, ?look=<lookout id>, ?at=x,y,z (a spot), ?eye (stand there), ?clean (no
// panel, for screenshots). Clicking the panel title folds it.

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { VERSION } from '../shared/constants';
import { bottom, type Shape, type Vec3 } from '../shared/map/geom';
import { LANDMARKS, LOOKOUTS, MAP_HALF, SHAPES, TUNNELS, ZONES, type Lookout } from '../shared/map/layout';
import { CELL, groundCells, share, visibleCells } from '../shared/map/analysis';

const COLORS: Record<Shape['kind'], string> = {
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

const params = new URLSearchParams(location.search);
document.querySelector('#version')!.textContent = `v${VERSION}`;
const panel = document.querySelector<HTMLElement>('#panel')!;
panel.hidden = params.has('clean');
panel.querySelector('h1')!.addEventListener('click', () => panel.classList.toggle('folded'));

// ---- Renderer, scene, camera ----------------------------------------------------------------
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#b8c2c7');
scene.fog = new THREE.Fog('#b8c2c7', 260, 520);

const camera = new THREE.PerspectiveCamera(55, 1, 0.5, 1200);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.495;

scene.add(new THREE.HemisphereLight('#dfe6ea', '#6b6458', 1.6));
const sun = new THREE.DirectionalLight('#fff4e0', 1.8);
sun.position.set(-80, 160, -60);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -140, right: 140, top: 140, bottom: -140, near: 10, far: 400 });
scene.add(sun);

/** Meshes a click can land on (ground and shapes). */
const pickable: THREE.Object3D[] = [];

// ---- Ground: one tinted plane per zone ---------------------------------------------------------
function groundPatch(x0: number, z0: number, x1: number, z1: number, color: string): void {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), new THREE.MeshLambertMaterial({ color }));
  m.rotation.x = -Math.PI / 2;
  m.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2);
  m.receiveShadow = true;
  scene.add(m);
  pickable.push(m);
}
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

// Rail tracks.
for (const x of [-7, 0, 7]) {
  const t = new THREE.Mesh(new THREE.PlaneGeometry(1.5, ZONES.forestNorthZ + H), new THREE.MeshLambertMaterial({ color: '#5a5048' }));
  t.rotation.x = -Math.PI / 2;
  t.position.set(x, 0.03, (ZONES.forestNorthZ - H) / 2);
  scene.add(t);
}

// ---- Shapes: one InstancedMesh per geometry (the same technique the game will use) ------------
const boxGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
const cylGeo = new THREE.CylinderGeometry(1, 1, 1, 20).translate(0, 0.5, 0);
const canopyGeo = new THREE.IcosahedronGeometry(1, 1).scale(1, 0.5, 1).translate(0, 0.5, 0);

function instanced(geo: THREE.BufferGeometry, list: Shape[]): void {
  const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ flatShading: geo === canopyGeo }), list.length);
  const m = new THREE.Matrix4();
  const color = new THREE.Color();
  list.forEach((s, i) => {
    const sx = s.shape === 'box' ? s.w : s.r * 2 * (geo === cylGeo ? 0.5 : 1);
    const sz = s.shape === 'box' ? s.d : s.r * 2 * (geo === cylGeo ? 0.5 : 1);
    m.makeScale(geo === canopyGeo ? sx / 2 : sx, s.h, geo === canopyGeo ? sz / 2 : sz);
    m.setPosition(s.x, bottom(s), s.z);
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, color.set(COLORS[s.kind]));
  });
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);
  pickable.push(mesh);
}
instanced(boxGeo, SHAPES.filter((s) => s.shape === 'box'));
instanced(cylGeo, SHAPES.filter((s) => s.shape === 'cyl' && s.kind !== 'canopy'));
instanced(canopyGeo, SHAPES.filter((s) => s.kind === 'canopy'));

// ---- Tunnel route (drawn on the ground, dashed) -----------------------------------------------
const tunnelGroup = new THREE.Group();
for (const t of TUNNELS) {
  const pts = t.points.map(([x, z]) => new THREE.Vector3(x, 0.25, z));
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: '#c9a227', dashSize: 3, gapSize: 2 }));
  line.computeLineDistances();
  tunnelGroup.add(line);
  for (const p of [pts[0]!, pts.at(-1)!]) {
    const hatch = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, 0.3, 12), new THREE.MeshLambertMaterial({ color: '#c9a227' }));
    hatch.position.copy(p);
    tunnelGroup.add(hatch);
  }
}
scene.add(tunnelGroup);

// ---- The spot being checked: a marker, and the ground it sees as red cells (one InstancedMesh) --
const marker = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), new THREE.MeshBasicMaterial({ color: '#d0583c' }));
marker.visible = false;
scene.add(marker);

const cells = groundCells();
const cellMesh = new THREE.InstancedMesh(
  new THREE.PlaneGeometry(CELL * 0.92, CELL * 0.92).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: '#d0583c', transparent: true, opacity: 0.55, depthWrite: false }),
  cells.length,
);
cellMesh.count = 0;
scene.add(cellMesh);

/** Show what can be seen from the eyes; returns the share of walkable ground. */
function showSight(eyes: readonly Vec3[] | null): number {
  if (!eyes) {
    cellMesh.count = 0;
    marker.visible = false;
    return 0;
  }
  const seen = visibleCells(eyes, cells);
  const m = new THREE.Matrix4();
  let n = 0;
  seen.forEach((v, i) => {
    if (!v) return;
    const c = cells[i]!;
    m.makeTranslation(c.x, 0.12, c.z);
    cellMesh.setMatrixAt(n++, m);
  });
  cellMesh.count = n;
  cellMesh.instanceMatrix.needsUpdate = true;
  return share(seen);
}

// ---- Labels ------------------------------------------------------------------------------------
const labelRoot = document.querySelector<HTMLDivElement>('#labels')!;
const labels = LANDMARKS.map((l) => {
  const el = document.createElement('div');
  el.className = LOOKOUTS.some((p) => p.id === l.id) ? 'label lookout' : 'label';
  el.textContent = l.name;
  labelRoot.append(el);
  return { el, pos: new THREE.Vector3(l.x, l.y, l.z) };
});
const tmp = new THREE.Vector3();
function placeLabels(): void {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  for (const { el, pos } of labels) {
    tmp.copy(pos).project(camera);
    const visible = tmp.z < 1 && Math.abs(tmp.x) < 1.1 && Math.abs(tmp.y) < 1.1;
    el.style.display = visible ? '' : 'none';
    if (visible) el.style.left = `${((tmp.x + 1) / 2) * w}px`;
    if (visible) el.style.top = `${((1 - tmp.y) / 2) * h}px`;
  }
}

// ---- Views and UI ------------------------------------------------------------------------------
type View = 'bird' | 'top';
/** The spot being checked: a lookout (all round its edge) or a single clicked spot. */
let current: { name: string; eyes: Vec3[] } | null = null;

function setView(v: View): void {
  controls.enableZoom = true;
  controls.minDistance = 5;
  if (v === 'top') {
    camera.position.set(0, 330, 0.01);
    controls.target.set(0, 0, 0);
  } else {
    camera.position.set(-150, 170, 210);
    controls.target.set(0, 0, 0);
  }
  controls.update();
}

/** Stand at the eye nearest the middle of the map, looking towards the middle. */
function standAt(eyes: readonly Vec3[]): void {
  const e = eyes.reduce((a, b) => (Math.hypot(b.x, b.z) < Math.hypot(a.x, a.z) ? b : a));
  const a = Math.atan2(-e.z, -e.x);
  camera.position.set(e.x, e.y, e.z);
  controls.target.set(e.x + Math.cos(a) * 0.5, e.y - 0.08, e.z + Math.sin(a) * 0.5);
  controls.enableZoom = false;
  controls.minDistance = 0;
  controls.update();
}

const statsEl = document.querySelector<HTMLParagraphElement>('#stats')!;
function check(name: string, eyes: Vec3[] | null): void {
  current = eyes ? { name, eyes } : null;
  const seen = showSight(eyes);
  for (const { l, b } of lookButtons) b.classList.toggle('on', l.name === name && !!eyes);
  if (eyes?.length === 1) {
    marker.position.set(eyes[0]!.x, eyes[0]!.y, eyes[0]!.z);
    marker.visible = true;
  } else marker.visible = false;
  statsEl.textContent = eyes ? `${name}：看得到 ${(seen * 100).toFixed(1)}% 的可走地面（${cells.length} 格，每格 ${CELL} 公尺）` : `可走地面 ${cells.length} 格（每格 ${CELL} 公尺）`;
}

function button(parent: HTMLElement, text: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.textContent = text;
  b.addEventListener('click', onClick);
  parent.append(b);
  return b;
}

const views = document.querySelector<HTMLDivElement>('#views')!;
button(views, '鳥瞰', () => setView('bird'));
button(views, '俯視', () => setView('top'));
const lookRow = document.querySelector<HTMLDivElement>('#lookouts')!;
const lookButtons = LOOKOUTS.map((l: Lookout) => ({ l, b: button(lookRow, l.name, () => check(l.name, current?.name === l.name ? null : l.eyes)) }));
button(lookRow, '站上去看', () => {
  if (current) standAt(current.eyes);
});

// Click (not drag) on the map: check the spot a player would stand on there.
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let down: { x: number; y: number; t: number } | null = null;
canvas.addEventListener('pointerdown', (e) => {
  down = { x: e.clientX, y: e.clientY, t: performance.now() };
});
canvas.addEventListener('pointerup', (e) => {
  if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4 || performance.now() - down.t > 400) return;
  const r = canvas.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObjects(pickable, false)[0];
  if (!hit?.face) return;
  const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
  // On a top surface the player stands there; on a wall, at a window at that height.
  const eye = n.y > 0.5 ? hit.point.clone().add(new THREE.Vector3(0, 1.6, 0)) : hit.point.clone().addScaledVector(n, 0.6);
  check(`點選位置（${eye.x.toFixed(0)}, ${eye.z.toFixed(0)}，眼高 ${eye.y.toFixed(1)} m）`, [{ x: eye.x, y: eye.y, z: eye.z }]);
});

document.querySelector<HTMLInputElement>('#tunnel')!.addEventListener('change', (e) => {
  tunnelGroup.visible = (e.target as HTMLInputElement).checked;
});

check('', null);
setView(params.get('view') === 'top' ? 'top' : 'bird');
const startLook = LOOKOUTS.find((l) => l.id === params.get('look'));
const at = params.get('at')?.split(',').map(Number);
if (startLook) check(startLook.name, startLook.eyes);
else if (at?.length === 3 && at.every(Number.isFinite)) check(`位置（${at[0]}, ${at[2]}）`, [{ x: at[0]!, y: at[1]!, z: at[2]! }]);
// `check` set `current`; TypeScript cannot see that through the call.
const start = current as { eyes: Vec3[] } | null;
if (start && params.has('eye')) standAt(start.eyes);

// ---- Loop --------------------------------------------------------------------------------------
function resize(): void {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

renderer.setAnimationLoop(() => {
  controls.update();
  renderer.render(scene, camera);
  placeLabels();
});
