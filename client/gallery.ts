// M2 asset check: every prop (LOD 0, 1, 2 side by side), both characters with their clips, the
// weapons and a few world surfaces, lit by the sky HDRI. Open /gallery.html in the dev server.

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import type { BodySnap } from '../shared/net/snapshot';
import { Assets } from './game/assets';
import { FigureKit } from './game/figures';
import { ViewModel } from './game/viewmodel';

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
const scene = new THREE.Scene();
scene.background = new THREE.Color('#b8c2c7');
const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 500);
camera.position.set(6, 5, 16);
const controls = new OrbitControls(camera, canvas);
controls.target.set(6, 1, 0);
const sun = new THREE.DirectionalLight('#fff4e0', 2);
sun.position.set(-10, 20, 10);
sun.castShadow = true;
Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30 });
scene.add(sun);

const assets = new Assets(renderer);
const stats = document.querySelector('#stats')!;
const mixers: THREE.AnimationMixer[] = [];

await assets.init();
const pmrem = new THREE.PMREMGenerator(renderer);
new RGBELoader().load(assets.url('res/sky/abandoned_slipway_2k.hdr'), (hdr) => {
  const env = pmrem.fromEquirectangular(hdr).texture;
  scene.environment = env;
  hdr.dispose();
});

// ground: a strip of each world surface
const names = Object.keys(assets.manifest.materials);
for (const [i, name] of names.entries()) {
  const { mat, tile } = await assets.surface(name);
  const geo = new THREE.PlaneGeometry(4, 4).rotateX(-Math.PI / 2);
  geo.getAttribute('uv').array.forEach((_, k, a) => ((a as Float32Array)[k] = ((a as Float32Array)[k]! * 4) / tile));
  const m = new THREE.Mesh(geo, mat);
  m.position.set(i * 4 - 4, 0, 10);
  m.receiveShadow = true;
  scene.add(m);
  const wall = new THREE.Mesh(new THREE.BoxGeometry(3.6, 3, 0.3), mat);
  wall.position.set(i * 4 - 4, 1.5, 13);
  scene.add(wall);
}

// props: LOD 0 in the front row, then LOD 1 and LOD 2 behind it
let x = 0;
for (const id of Object.keys(assets.manifest.models)) {
  const e = assets.manifest.models[id]!;
  const w = e.bounds.max[0]! - e.bounds.min[0]!;
  for (let lod = 0; lod < 3; lod++) {
    const { geometry, materials } = await assets.prop(id, lod);
    const m = new THREE.Mesh(geometry, materials);
    m.position.set(x + w / 2, 0, -lod * 3);
    m.castShadow = true;
    scene.add(m);
  }
  x += w + 0.6;
}

// characters and weapons
const clipRow = document.querySelector('#clips')!;
const chars: { mixer: THREE.AnimationMixer; clips: THREE.AnimationClip[] }[] = [];
for (const [i, name] of Object.keys(assets.manifest.characters).entries()) {
  const g = await assets.animated('characters', name);
  const root = g.scene;
  // normalise to 1.8 m tall with the feet at y = 0
  const box = new THREE.Box3().setFromObject(root);
  const s = 1.8 / (box.max.y - box.min.y);
  root.scale.multiplyScalar(s);
  root.position.set(-6 - i * 2, -box.min.y * s, 4);
  root.traverse((o) => (o.castShadow = true));
  scene.add(root);
  const mixer = new THREE.AnimationMixer(root);
  mixers.push(mixer);
  chars.push({ mixer, clips: g.animations });
  stats.textContent += `${name}: 高 ${(box.max.y - box.min.y).toFixed(2)}（原始單位），${g.animations.length} 個動作\n`;
}
const clipNames = [...new Set(chars.flatMap((c) => c.clips.map((k) => k.name)))];
for (const n of clipNames) {
  const b = document.createElement('button');
  b.textContent = n;
  b.onclick = () => {
    for (const c of chars) {
      c.mixer.stopAllAction();
      const clip = c.clips.find((k) => k.name === n);
      if (clip) c.mixer.clipAction(clip).play();
    }
  };
  clipRow.append(b);
}
for (const [i, name] of Object.keys(assets.manifest.weapons).entries()) {
  const g = await assets.animated('weapons', name);
  const box = new THREE.Box3().setFromObject(g.scene);
  stats.textContent += `${name}: ${box.getSize(new THREE.Vector3()).toArray().map((v) => v.toFixed(2)).join('×')}\n`;
  g.scene.position.set(-10, 1, -i * 2);
  scene.add(g.scene);
  if (g.animations[0]) {
    const mixer = new THREE.AnimationMixer(g.scene);
    mixer.clipAction(g.animations[0]).play();
    mixers.push(mixer);
  }
}
stats.textContent += `下載 ${(performance.getEntriesByType('resource').reduce((a, r) => a + ((r as PerformanceResourceTiming).transferSize || 0), 0) / 1e6).toFixed(1)} MB`;

// in-game figures: player and enemy with each gun, driven like the game drives them (?figures)
const kit = await FigureKit.load(assets);
const figs = [false, false, true, true].map((bot, i) => {
  const f = kit.make(bot);
  const b: BodySnap = { id: i, phase: 'alive', crouch: false, scoped: false, weapon: i % 2 ? 'sniper' : 'pistol', shield: false, reloading: false, bot, x: 14 + i * 1.6, y: 0, z: 6, yaw: 0, pitch: 0, hp: 100, guard: 0, vest: false };
  scene.add(f.root);
  return { f, b };
});
// first-person rigs, hung in the scene to look at from outside (camera at 24, 1.6, 6 looking -z)
const vm = new ViewModel();
await vm.load(assets, kit);
vm.camera.position.set(24, 1.6, 6);
vm.camera.updateMatrixWorld();
scene.add(vm.camera);
let vmWeapon: 'pistol' | 'sniper' = 'pistol';
const figureTick = (dt: number) => {
  for (const { f, b } of figs) f.update(b, dt);
  vm.update(dt, { weapon: vmWeapon, scoped: false, lowered: false, reloading: false, visible: true, moving: 0, aspect: 1, fov: 55 });
};

const clock = new THREE.Clock();
function resize(): void {
  renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  camera.aspect = canvas.clientWidth / canvas.clientHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();
renderer.setAnimationLoop(() => {
  const dt = clock.getDelta();
  for (const m of mixers) m.update(dt);
  figureTick(dt);
  controls.update();
  renderer.render(scene, camera);
});
(window as unknown as { __gallery: unknown }).__gallery = {
  scene,
  camera,
  controls,
  renderer,
  figs,
  assets,
  kit,
  vm,
  setVm: (w: 'pistol' | 'sniper') => (vmWeapon = w),
  frame: (dt = 1 / 60) => {
    figureTick(dt);
    controls.update();
    renderer.render(scene, camera);
  },
};
