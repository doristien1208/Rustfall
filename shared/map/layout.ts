// M0 grey-box draft of the one map: 240 × 240 m, abandoned city (west), rail yard (centre),
// abandoned factory (east), forest strip (south). Buildings are solid blocks for now; their
// interiors come in M1/M2. Every number here is a draft to be tuned by play-testing.

import type { Box, Cyl, Kind, Shape, Vec3 } from './geom';

export const MAP_HALF = 120;
/** x of the city / rail-yard and rail-yard / factory boundaries, z where the forest strip starts. */
export const ZONES = { cityEastX: -12, factoryWestX: 12, forestNorthZ: 104 } as const;

export type Zone = 'city' | 'yard' | 'factory' | 'forest';

export function zoneAt(x: number, z: number): Zone {
  if (z >= ZONES.forestNorthZ) return 'forest';
  if (x < ZONES.cityEastX) return 'city';
  if (x > ZONES.factoryWestX) return 'factory';
  return 'yard';
}

/**
 * A tall landmark players can climb (stairs or ladder). Sniping is not tied to these: any roof,
 * wagon, crate or window that a player can reach is fair game (the user's decision, 2026-10-28).
 */
export interface Lookout {
  id: string;
  name: string;
  /** Id of the shape players stand on. */
  structure: string;
  /** Eye positions all round its edge, used by the viewer's sight check. */
  eyes: Vec3[];
}

export interface Landmark {
  id: string;
  name: string;
  x: number;
  z: number;
  /** Height the label floats at. */
  y: number;
}

/** A ladder against a face; players climb it by walking into it (M1: every lookout and some wagons). */
export interface Ladder {
  id: string;
  /** Foot of the ladder, on the face. */
  x: number;
  z: number;
  /** Unit normal of the face, pointing away from the structure (towards the climber). */
  nx: number;
  nz: number;
  width: number;
  /** Height of the top the ladder leads onto. */
  top: number;
}

export interface Tunnel {
  name: string;
  /** Floor depth below ground. */
  depth: number;
  /** Centre line in the xz plane. */
  points: [number, number][];
}

const shapes: Shape[] = [];

function box(id: string, kind: Kind, x0: number, z0: number, x1: number, z1: number, h: number, y?: number): Box {
  const s: Box = { shape: 'box', id, kind, x: (x0 + x1) / 2, z: (z0 + z1) / 2, w: x1 - x0, d: z1 - z0, h, opaque: true };
  if (y !== undefined) s.y = y;
  shapes.push(s);
  return s;
}

function cyl(id: string, kind: Kind, x: number, z: number, r: number, h: number, y?: number): Cyl {
  const s: Cyl = { shape: 'cyl', id, kind, x, z, r, h, opaque: true };
  if (y !== undefined) s.y = y;
  shapes.push(s);
  return s;
}

/** A tree: a trunk that stops bullets and a canopy that only stops sight. */
function tree(id: string, x: number, z: number, size = 1): void {
  cyl(`${id}-trunk`, 'trunk', x, z, 0.3 * size, 4 * size);
  const c = cyl(`${id}-canopy`, 'canopy', x, z, 2.6 * size, 6 * size, 3 * size);
  c.soft = true;
}

/** A car parked along x (or along z with `alongZ`). */
function car(id: string, x: number, z: number, alongZ = false): void {
  const [hw, hd] = alongZ ? [0.9, 2.2] : [2.2, 0.9];
  box(id, 'car', x - hw, z - hd, x + hw, z + hd, 1.4);
}

function barrier(id: string, x: number, z: number, alongZ = false): void {
  const [hw, hd] = alongZ ? [0.3, 1.5] : [1.5, 0.3];
  box(id, 'barrier', x - hw, z - hd, x + hw, z + hd, 1);
}

function rubble(id: string, x: number, z: number, size: number): void {
  box(id, 'rubble', x - size / 2, z - size / 2, x + size / 2, z + size / 2, 1.2);
}

/** Rail wagon on a north-south track. */
function wagon(id: string, x: number, z: number): void {
  box(id, 'wagon', x - 1.6, z - 7, x + 1.6, z + 7, 4.2);
}

function container(id: string, x: number, z: number, alongZ: boolean): void {
  const [hw, hd] = alongZ ? [1.2, 3] : [3, 1.2];
  box(id, 'container', x - hw, z - hd, x + hw, z + hd, 2.6);
}

/** Tiny deterministic random numbers, so the forest is the same on every build. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

// ---- Edges ------------------------------------------------------------------------------
box('sea-wall', 'wall', -120, -120, -117, 104, 3);
box('city-north-fence', 'wall', -117, -120, 12, -119, 2.5);
box('factory-north-wall', 'wall', 12, -120, 120, -119, 4);
box('factory-east-wall', 'wall', 119, -119, 120, 104, 4);
box('south-fence', 'wall', -117, 119.5, 119, 120, 2);

// ---- City (west) ------------------------------------------------------------------------
// Tower blocks in the north-west; only the middle one has roof access.
box('tower-west', 'building', -108, -101, -94, -87, 36);
const towerRoof = box('tower-roof', 'lookout', -90, -104, -76, -90, 45);
box('tower-east', 'building', -71, -99, -57, -85, 36);
box('block-ne', 'building', -40, -108, -22, -92, 12);
box('shop-1', 'building', -110, -78, -98, -68, 6);
box('shop-2', 'building', -70, -80, -58, -70, 6);
box('shop-3', 'building', -50, -84, -40, -72, 8);
// Two rows of blocks either side of the avenue (z -29..-18).
box('block-1a', 'building', -108, -56, -92, -40, 12);
box('block-1b', 'building', -84, -56, -68, -40, 15);
box('block-1c', 'building', -60, -56, -44, -40, 9);
box('block-1d', 'building', -36, -56, -20, -40, 12);
box('block-2a', 'building', -108, -6, -92, 10, 9);
box('block-2b', 'building', -84, -6, -68, 10, 12);
box('block-2c', 'building', -60, -6, -44, 10, 15);
box('block-2d', 'building', -36, -6, -20, 10, 9);
// South of the blocks: a cellar entrance block, a collapsed building, a small park.
box('block-3a', 'building', -110, 22, -94, 38, 9);
box('ruin-3b', 'building', -62, 20, -46, 34, 5);
box('block-3c', 'building', -36, 18, -22, 32, 10);
const hotel = box('hotel', 'lookout', -100, 53, -36, 69, 30);
box('kiosk', 'building', -30, 78, -18, 92, 6);

for (let i = 0; i < 9; i++) {
  const x = -110 + i * 11.5;
  tree(`avenue-n${i}`, x, -31.5);
  tree(`avenue-s${i}`, x + 5, -15.5);
}
tree('plaza-1', -30, -80);
tree('plaza-2', -24, -72, 1.2);
tree('plaza-3', -34, -66);
for (const [i, x] of [-88, -64, -40].entries()) {
  tree(`gap-n${i}`, x, -62);
  tree(`gap-s${i}`, x, 15, 1.1);
}
tree('park-1', -84, 26, 1.2);
tree('park-2', -74, 33);
tree('park-3', -86, 42, 1.1);
tree('park-4', -70, 45);
tree('lot-1', -90, 80, 1.2);
tree('lot-2', -70, 84);
tree('lot-3', -50, 79, 1.1);
tree('lot-4', -102, 97);
tree('lot-5', -60, 98, 1.2);

car('car-av1', -100, -25);
car('car-av2', -78, -21);
car('car-av3', -55, -26);
car('car-av4', -34, -21.5);
car('car-lot1', -95, 76);
car('car-lot2', -80, 77);
car('car-lot3', -64, 90);
car('car-lot4', -44, 88);
car('car-lot5', -86, 93);
barrier('bar-av1', -66, -23.5);
barrier('bar-av2', -44, -23.5);
barrier('bar-edge1', -14.5, -40, true);
barrier('bar-edge2', -14.5, 60, true);
rubble('rubble-ruin', -54, 37, 5);
rubble('rubble-plaza', -30, -60, 4);
rubble('rubble-west', -98, -63, 4);

// ---- Rail yard (centre, x -12..12): three tracks of wagons, a water tower, a gantry crane ----
for (const [i, z] of [-105, -60, -5, 45, 85].entries()) wagon(`wagon-w${i}`, -7, z);
for (const [i, z] of [-88, -35, 20, 66].entries()) wagon(`wagon-m${i}`, 0, z);
for (const [i, z] of [-100, -50, 0, 50, 95].entries()) wagon(`wagon-e${i}`, 7, z);
for (const [dx, dz] of [[-2.5, -2.5], [2.5, -2.5], [-2.5, 2.5], [2.5, 2.5]] as const) {
  box(`water-leg${dx}${dz}`, 'access', dx - 0.3, -71 + dz - 0.3, dx + 0.3, -71 + dz + 0.3, 18);
}
const waterTank = cyl('water-tank', 'lookout', 0, -71, 4, 7, 18);
box('gantry-leg-w', 'access', -13, -15, -12, -12, 28);
box('gantry-leg-e', 'access', 12, -15, 13, -12, 28);
const gantryBeam = box('gantry-beam', 'lookout', -13, -15, 13, -12, 2, 28);
container('cont-y1', 3.5, -22, true);
container('cont-y2', -3.5, 32, true);
container('cont-y3', 3.5, 76, true);

// ---- Factory (east) ---------------------------------------------------------------------
const furnace = cyl('furnace', 'lookout', 84, -87, 9, 36);
box('furnace-stairs', 'access', 97, -96, 104, -79, 34);
box('shed-north', 'building', 24, -104, 58, -82, 9);
box('warehouse', 'building', 24, -72, 46, -56, 8);
box('pump-house', 'building', 60, -72, 74, -60, 6);
box('hall', 'hall', 24, -47, 108, 21, 14);
box('office', 'building', 64, 32, 84, 48, 12);
cyl('tank-1', 'tank', 31, 62, 4.5, 10);
cyl('tank-2', 'tank', 43, 70, 4.5, 10);
cyl('tank-3', 'tank', 32, 78, 4.5, 10);
box('chimney', 'building', 51, 56, 55, 60, 25);
const cooling = cyl('cooling-tower', 'lookout', 92, 70, 13, 40);
container('cont-f1', 66, -112, false);
container('cont-f2', 110, -60, true);
container('cont-f3', 52, -51, false);
container('cont-f4', 100, 27, false);
box('truck-1', 'container', 31.5, 38.75, 38.5, 41.25, 3);
box('truck-2', 'container', 96.5, 49, 103.5, 51.5, 3);
barrier('bar-f1', 70, 57);
barrier('bar-f2', 58, 26);
rubble('rubble-f1', 16, -60, 4);
rubble('rubble-f2', 16, 58, 4);
tree('fac-1', 20, 92, 1.2);
tree('fac-2', 60, 95);
tree('fac-3', 112, 94, 1.1);
tree('fac-4', 18, 30);
tree('fac-5', 112, 32);
tree('fac-6', 54, 40, 1.1);

// ---- Forest strip (south, z 104..120): flank route ----------------------------------------
{
  const rand = rng(1208);
  for (let row = 0; row < 3; row++) {
    for (let x = -114; x <= 114; x += 7) {
      const jx = (rand() - 0.5) * 3;
      const jz = (rand() - 0.5) * 2;
      tree(`forest-${row}-${x}`, x + jx, 107 + row * 5.5 + jz, 0.9 + rand() * 0.4);
    }
  }
}

// ---- Lookouts and parapets ----------------------------------------------------------------

const EYE = 1.6;
const OUT = 0.4;
const PARAPET_H = 1.1;

/**
 * A parapet round a flat roof: 1.1 m wall pieces with 1.2 m openings between them. Standing,
 * you see over it; crouching, you shoot through the openings.
 */
function parapet(b: Box, piece = 4, gap = 1.2): void {
  const y = (b.y ?? 0) + b.h;
  const t = 0.3;
  const x0 = b.x - b.w / 2;
  const x1 = b.x + b.w / 2;
  const z0 = b.z - b.d / 2;
  const z1 = b.z + b.d / 2;
  const run = (from: number, to: number, put: (a: number, c: number, i: number) => void) => {
    let i = 0;
    for (let a = from; a < to - 0.5; a += piece + gap) put(a, Math.min(a + piece, to), i++);
  };
  run(x0, x1, (a, c, i) => box(`${b.id}-parapet-n${i}`, 'parapet', a, z0, c, z0 + t, PARAPET_H, y));
  run(x0, x1, (a, c, i) => box(`${b.id}-parapet-s${i}`, 'parapet', a, z1 - t, c, z1, PARAPET_H, y));
  run(z0 + t, z1 - t, (a, c, i) => box(`${b.id}-parapet-w${i}`, 'parapet', x0, a, x0 + t, c, PARAPET_H, y));
  run(z0 + t, z1 - t, (a, c, i) => box(`${b.id}-parapet-e${i}`, 'parapet', x1 - t, a, x1, c, PARAPET_H, y));
}
parapet(towerRoof);
parapet(hotel);

/** Standing spots along a roof's edge: corners and points every `step` metres. */
function edgeEyes(b: Box, step = 8): Vec3[] {
  const y = (b.y ?? 0) + b.h + EYE;
  const x0 = b.x - b.w / 2 - OUT;
  const x1 = b.x + b.w / 2 + OUT;
  const z0 = b.z - b.d / 2 - OUT;
  const z1 = b.z + b.d / 2 + OUT;
  const eyes: Vec3[] = [];
  const along = (len: number) => Math.max(1, Math.round(len / step));
  for (let i = 0, n = along(x1 - x0); i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    eyes.push({ x, y, z: z0 }, { x, y, z: z1 });
  }
  for (let i = 1, n = along(z1 - z0); i < n; i++) {
    const z = z0 + ((z1 - z0) * i) / n;
    eyes.push({ x: x0, y, z }, { x: x1, y, z });
  }
  return eyes;
}

function rimEyes(c: Cyl, n = 12): Vec3[] {
  const y = (c.y ?? 0) + c.h + EYE;
  const r = c.r + OUT;
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return { x: c.x + Math.cos(a) * r, y, z: c.z + Math.sin(a) * r };
  });
}

export const LOOKOUTS: Lookout[] = [
  { id: 'towers', name: '住宅塔群', structure: towerRoof.id, eyes: edgeEyes(towerRoof) },
  { id: 'hotel', name: '旅館板樓頂樓', structure: hotel.id, eyes: edgeEyes(hotel) },
  { id: 'water', name: '水塔', structure: waterTank.id, eyes: rimEyes(waterTank) },
  { id: 'gantry', name: '龍門吊', structure: gantryBeam.id, eyes: edgeEyes(gantryBeam) },
  { id: 'furnace', name: '高爐', structure: furnace.id, eyes: rimEyes(furnace) },
  { id: 'cooling', name: '冷卻塔', structure: cooling.id, eyes: rimEyes(cooling) },
];

export const LANDMARKS: Landmark[] = [
  { id: 'towers', name: '住宅塔群 45 m', x: -83, z: -97, y: 50 },
  { id: 'avenue', name: '主大街', x: -64, z: -23.5, y: 6 },
  { id: 'hotel', name: '旅館板樓 30 m', x: -68, z: 61, y: 35 },
  { id: 'park', name: '小公園', x: -78, z: 36, y: 12 },
  { id: 'yard', name: '鐵道貨場', x: 0, z: 40, y: 10 },
  { id: 'water', name: '水塔 25 m', x: 0, z: -71, y: 30 },
  { id: 'gantry', name: '龍門吊 30 m', x: 0, z: -13.5, y: 35 },
  { id: 'furnace', name: '高爐 36 m', x: 88, z: -87, y: 42 },
  { id: 'hall', name: '組裝大廳', x: 66, z: -13, y: 19 },
  { id: 'tanks', name: '儲槽群＋煙囪', x: 40, z: 68, y: 28 },
  { id: 'cooling', name: '冷卻塔 40 m', x: 92, z: 70, y: 46 },
  { id: 'forest', name: '南側密林', x: 0, z: 112, y: 12 },
];

export const TUNNELS: Tunnel[] = [
  {
    name: '地下通道（地下室→涵洞→維修隧道）',
    depth: 4,
    points: [
      [-104, 30],
      [-16, 30],
      [-16, 42],
      [20, 42],
      [20, 33],
      [104, 33],
    ],
  },
];

// Ladders. The roof ones end at an opening of the parapet (pieces 4 m, openings 1.2 m).
export const LADDERS: Ladder[] = [
  { id: 'ladder-towers', x: -85.4, z: -90, nx: 0, nz: 1, width: 0.9, top: 45 },
  { id: 'ladder-hotel', x: -36, z: 57.9, nx: 1, nz: 0, width: 0.9, top: 30 },
  { id: 'ladder-water', x: 0, z: -67, nx: 0, nz: 1, width: 0.9, top: 25 },
  { id: 'ladder-gantry', x: -13, z: -13.5, nx: -1, nz: 0, width: 0.9, top: 30 },
  { id: 'ladder-furnace', x: 75, z: -87, nx: -1, nz: 0, width: 0.9, top: 36 },
  { id: 'ladder-cooling', x: 79, z: 70, nx: -1, nz: 0, width: 0.9, top: 40 },
  { id: 'ladder-wagon-w2', x: -7, z: 2, nx: 0, nz: 1, width: 0.8, top: 4.2 },
  { id: 'ladder-wagon-m2', x: 0, z: 27, nx: 0, nz: 1, width: 0.8, top: 4.2 },
  { id: 'ladder-wagon-e3', x: 7, z: 57, nx: 0, nz: 1, width: 0.8, top: 4.2 },
  { id: 'ladder-wagon-w4', x: -7, z: 92, nx: 0, nz: 1, width: 0.8, top: 4.2 },
  { id: 'ladder-wagon-m0', x: 0, z: -81, nx: 0, nz: 1, width: 0.8, top: 4.2 },
];

export const SHAPES: readonly Shape[] = shapes;
