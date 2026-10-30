// The one map: 240 × 240 m, abandoned city (west), rail yard (centre), abandoned factory (east),
// forest strip (south). Most buildings are solid blocks; the factory hall and four more (INTERIORS)
// can be gone into. Every number here is a draft to be tuned by play-testing.

import { subtract, type Box, type Cyl, type Kind, type Rect, type Shape, type Vec3 } from './geom';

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

/** A model placed on the map (企劃 十: one model, many copies drawn with instancing). */
export interface Placement {
  model: string;
  x: number;
  y: number;
  z: number;
  /** Turn about the vertical axis, radians (multiples of π/2 for anything that has a collision box). */
  rot: number;
  scale: number;
  /** Id of its collision box, when it has one. */
  shape?: string;
}

/** A rectangle where the ground is open (stairwells down to the tunnel). */
export interface Hole {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export interface Tunnel {
  name: string;
  /** Floor depth below ground. */
  depth: number;
  /** Centre line in the xz plane. */
  points: [number, number][];
}

/** A building players and computer enemies can go into (企劃 六): drawn darker inside, walked into by the tests. */
export interface Interior {
  id: string;
  name: string;
  /** Outline: the outer faces of its walls. */
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** Thickness of the outer walls. */
  t: number;
  /** Top of the roof; 0 when it is open to the sky. */
  roof: number;
  /** The ground floor's surface. */
  floor: Skin;
  /** A spot just outside each ground-floor door, and one inside they all lead to. */
  doors: { x: number; z: number }[];
  inside: { x: number; z: number };
}

/** Surface material and tint of a building's pieces. */
export interface Skin {
  mat: string;
  tint?: string;
}

const shapes: Shape[] = [];
const interiors: Interior[] = [];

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

const placements: Placement[] = [];

/** Footprint (x, z) and height of the models that get a collision box, from the asset build. */
const PROP_SIZE: Record<string, [number, number, number]> = {
  covered_car: [1.8, 4.38, 1.41],
  Barrel_01: [0.56, 0.56, 0.88],
  barrel_03: [0.64, 0.64, 0.93],
  wooden_crate_02: [0.53, 1.17, 0.46],
  propane_tank: [0.34, 0.34, 0.55],
  small_lpg_tank: [0.41, 0.41, 0.64],
  drawer_cabinet: [1.14, 0.49, 1.88],
  steel_frame_shelves_01: [1.26, 0.58, 2.46],
  utility_box_01: [0.52, 0.43, 1.12],
  metal_trash_can: [1.78, 0.56, 0.91],
  metal_tool_chest: [0.69, 0.41, 0.65],
};

/**
 * Places a model. Models with a known size also get an axis-aligned collision box (so `rot` should be
 * a multiple of π/2 for them); small clutter (plants, tyres, small crates) only gets drawn.
 */
function prop(model: string, x: number, z: number, rot = 0, y = 0, scale = 1): void {
  placements.push({ model, x, y, z, rot, scale });
  const size = PROP_SIZE[model];
  if (!size) return;
  const quarter = Math.round(rot / (Math.PI / 2)) % 2 !== 0;
  const [w, d] = quarter ? [size[1] * scale, size[0] * scale] : [size[0] * scale, size[1] * scale];
  const b = box(`prop-${model}-${placements.length}`, 'prop', x - w / 2, z - d / 2, x + w / 2, z + d / 2, size[2] * scale, y || undefined);
  b.hidden = true;
  placements.at(-1)!.shape = b.id;
}

/** An abandoned car (a covered car model) parked along x (or along z with `alongZ`). */
function car(_id: string, x: number, z: number, alongZ = false): void {
  prop('covered_car', x, z, alongZ ? 0 : Math.PI / 2);
}

/**
 * A wall along x (`alongX`) or z from `a` to `b` at `at`, `t` thick and `h` high, with door openings
 * [centre, width, height]. Each piece is a box; the part over a door is a lintel.
 */
function wallWithDoors(id: string, kind: Kind, alongX: boolean, a: number, b: number, at: number, t: number, h: number, doors: [number, number, number][], mat?: string): void {
  const piece = (k: string, p0: number, p1: number, y0: number, y1: number) => {
    if (p1 - p0 < 0.05 || y1 - y0 < 0.05) return;
    const s = alongX ? box(`${id}-${k}`, kind, p0, at - t / 2, p1, at + t / 2, y1 - y0, y0 || undefined) : box(`${id}-${k}`, kind, at - t / 2, p0, at + t / 2, p1, y1 - y0, y0 || undefined);
    if (mat) s.mat = mat;
  };
  let p = a;
  const sorted = [...doors].sort((x, y) => x[0] - y[0]);
  for (const [i, [c, w, dh]] of sorted.entries()) {
    piece(`p${i}`, p, c - w / 2, 0, h);
    piece(`l${i}`, c - w / 2, c + w / 2, dh, h);
    p = c + w / 2;
  }
  piece('end', p, b, 0, h);
}

/**
 * Straight steps from (x, z) along (ux, uz), `width` wide, rising `rise` over `n` steps from `base`.
 * Each step is solid down to `floor` (no gaps to fall into).
 */
function steps(id: string, x: number, z: number, ux: number, uz: number, width: number, n: number, tread: number, rise: number, base: number, floor = base, mat = 'rustmetal'): void {
  for (let i = 0; i < n; i++) {
    const s0 = i * tread;
    const s1 = (i + 1) * tread;
    // corners of the step along the run and across it
    const ax = x + ux * s0;
    const az = z + uz * s0;
    const bx = x + ux * s1;
    const bz = z + uz * s1;
    const vx = -uz * (width / 2);
    const vz = ux * (width / 2);
    // rounded so neighbouring steps meet exactly instead of overlapping by a rounding error
    const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
    const x0 = r4(Math.min(ax + vx, ax - vx, bx + vx, bx - vx));
    const x1 = r4(Math.max(ax + vx, ax - vx, bx + vx, bx - vx));
    const z0 = r4(Math.min(az + vz, az - vz, bz + vz, bz - vz));
    const z1 = r4(Math.max(az + vz, az - vz, bz + vz, bz - vz));
    const top = base + (i + 1) * rise;
    const st = box(`${id}-${i}`, 'stair', x0, z0, x1, z1, top - floor, floor || undefined);
    st.mat = mat;
  }
}

/**
 * Switchback stairs (an outside fire escape up a building face, or a stairwell inside one): flights of
 * 10 steps zig-zagging in two lanes 1.2 m wide (the first against the wall), with landings at both
 * ends. `p` is where the first flight starts on the face, (ux, uz) the run along the face, (nx, nz)
 * away from it. The whole thing takes 5.4 m along the face and 2.4 m out. An odd number of flights
 * ends on the far landing, an even number on the near one (2.4 m × 1.2 m just before `p`).
 */
function switchback(id: string, px: number, pz: number, ux: number, uz: number, nx: number, nz: number, height: number, flights: number, stepMat = 'rustmetal', landingMat = 'grate'): void {
  const lane = 1.2;
  const run = 3;
  const rise = height / flights;
  for (let k = 0; k < flights; k++) {
    const base = k * rise;
    const laneOff = (k % 2 === 0 ? 0.5 : 1.5) * lane;
    const cx = px + nx * laneOff;
    const cz = pz + nz * laneOff;
    if (k % 2 === 0) steps(`${id}-f${k}`, cx, cz, ux, uz, lane, 10, run / 10, rise / 10, base, base, stepMat);
    else steps(`${id}-f${k}`, cx + ux * run, cz + uz * run, -ux, -uz, lane, 10, run / 10, rise / 10, base, base, stepMat);
    // landing at the end of this flight, across both lanes
    const at = k % 2 === 0 ? run : -lane;
    const lx0 = px + ux * at;
    const lz0 = pz + uz * at;
    const lx1 = px + ux * (at + lane) + nx * 2 * lane;
    const lz1 = pz + uz * (at + lane) + nz * 2 * lane;
    const top = base + rise;
    const l = box(`${id}-land${k}`, 'stair', Math.min(lx0, lx1), Math.min(lz0, lz1), Math.max(lx0, lx1), Math.max(lz0, lz1), 0.2, top - 0.2);
    l.mat = landingMat;
  }
}

/** A box of a building one can go into, in its skin. */
function part(id: string, x0: number, z0: number, x1: number, z1: number, h: number, y: number, skin: Skin): Box {
  const b = box(id, 'room', x0, z0, x1, z1, h, y || undefined);
  b.mat = skin.mat;
  if (skin.tint) b.tint = skin.tint;
  return b;
}

/** An opening in a wall: a column [centre, width] cut by gaps [bottom, top] (a door from 0, windows above). */
type Opening = [number, number, [number, number][]];

/**
 * A wall along x (`alongX`) or z from `a` to `b` at `at`, `t` thick and `h` high from `y`, with openings
 * (their heights counted from `y`): full-height pieces between the openings, and in each opening the
 * parts below, between and above its gaps.
 */
function openWall(id: string, alongX: boolean, a: number, b: number, at: number, t: number, h: number, openings: Opening[], skin: Skin, y = 0): void {
  const piece = (k: string, p0: number, p1: number, y0: number, y1: number) => {
    if (p1 - p0 < 0.05 || y1 - y0 < 0.05) return;
    if (alongX) part(`${id}-${k}`, p0, at - t / 2, p1, at + t / 2, y1 - y0, y + y0, skin);
    else part(`${id}-${k}`, at - t / 2, p0, at + t / 2, p1, y1 - y0, y + y0, skin);
  };
  let p = a;
  for (const [i, [c, w, gaps]] of [...openings].sort((m, n) => m[0] - n[0]).entries()) {
    piece(`p${i}`, p, c - w / 2, 0, h);
    let top = 0;
    for (const [j, [g0, g1]] of [...gaps].sort((m, n) => m[0] - n[0]).entries()) {
      piece(`o${i}-${j}`, c - w / 2, c + w / 2, top, g0);
      top = g1;
    }
    piece(`o${i}-top`, c - w / 2, c + w / 2, top, h);
    p = c + w / 2;
  }
  piece('end', p, b, 0, h);
}

/** A floor or roof slab over a rectangle, its top at `top`, open over the holes (stairwells). */
function floorSlab(id: string, r: Rect, top: number, thick: number, holes: Rect[], skin: Skin): void {
  let pieces: Rect[] = [r];
  for (const h of holes) pieces = pieces.flatMap((p) => subtract(p, h));
  pieces.forEach(([x0, z0, x1, z1], i) => part(`${id}-${i}`, x0, z0, x1, z1, thick, top - thick, skin));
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
cornerShop();
box('block-1d', 'building', -36, -56, -20, -40, 12);
box('block-2a', 'building', -108, -6, -92, 10, 9);
box('block-2b', 'building', -84, -6, -68, 10, 12);
box('block-2c', 'building', -60, -6, -44, 10, 15);
box('block-2d', 'building', -36, -6, -20, 10, 9);
// South of the blocks: a cellar entrance block, a collapsed building, a small park.
box('block-3a', 'building', -110, 22, -94, 38, 9);
ruin();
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
warehouse();
box('pump-house', 'building', 60, -72, 74, -60, 6);
hallInterior();
officeBlock();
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

/**
 * The assembly hall (企劃 六): corrugated walls with doors, a roof with three skylights, a grid of
 * columns, catwalks at 6 m along both long walls joined by a bridge, a hole to drop through, and two
 * stairs up. The pistol zone of the factory.
 */
function hallInterior(): void {
  const [x0, x1, z0, z1, H, t] = [24, 108, -47, 21, 14, 0.4];
  wallWithDoors('hall-n', 'hall', true, x0, x1, z0, t, H, [[40, 4, 5], [90, 4, 5]]);
  wallWithDoors('hall-s', 'hall', true, x0, x1, z1, t, H, [[50, 4, 5], [80, 4, 5]]);
  wallWithDoors('hall-w', 'hall', false, z0 + t / 2, z1 - t / 2, x0, t, H, [[-13, 5, 5]]);
  wallWithDoors('hall-e', 'hall', false, z0 + t / 2, z1 - t / 2, x1, t, H, [[-20, 4, 5]]);
  // roof in bands, leaving three skylights across the hall
  const bands: [number, number][] = [[z0, -30], [-26, -14], [-10, 2], [6, z1]];
  for (const [i, [a, b]] of bands.entries()) box(`hall-roof${i}`, 'slab', x0, a, x1, b, 0.4, H - 0.4).mat = 'corrugated';
  for (const x of [36, 48, 60, 72, 84, 96]) for (const z of [-35, -23, -11, 1, 13]) box(`hall-col${x}${z}`, 'column', x - 0.25, z - 0.25, x + 0.25, z + 0.25, H - 0.4);
  // catwalks at 6 m (grating), with a hole in the north one to drop through
  const cw = 6;
  box('hall-walk-n1', 'slab', x0 + t / 2, z0 + t / 2, 56, z0 + t / 2 + 2, 0.15, cw - 0.15).mat = 'grate';
  box('hall-walk-n2', 'slab', 58, z0 + t / 2, x1 - t / 2, z0 + t / 2 + 2, 0.15, cw - 0.15).mat = 'grate';
  box('hall-walk-s', 'slab', x0 + t / 2, z1 - t / 2 - 2, x1 - t / 2, z1 - t / 2, 0.15, cw - 0.15).mat = 'grate';
  box('hall-bridge', 'slab', 65, z0 + t / 2 + 2, 67, z1 - t / 2 - 2, 0.15, cw - 0.15).mat = 'grate';
  // stairs up to the catwalks (20 steps of 0.3 m), beside them
  steps('hall-stair-nw', 28, z0 + t / 2 + 2.6, 1, 0, 1.2, 20, 0.3, 0.3, 0, 0, 'grate');
  steps('hall-stair-se', 104, z1 - t / 2 - 2.6, -1, 0, 1.2, 20, 0.3, 0.3, 0, 0, 'grate');
}

// ---- Buildings to go into (企劃 六: fights indoors) ----------------------------------------------
// Walls 0.3 m thick with real doors and windows (you see and shoot through them), floors joined by
// switchback stairs. Computer enemies walk the ground floors only (nav.ts), where their 1 m grid keeps
// 0.45 m off walls: a door there is 2 m wide on a half metre (one free cell) or 3 m on a whole one (two).

/** The corner shop on the avenue (block-1c): a shop and a back room below, a flat above. */
function cornerShop(): void {
  const [x0, z0, x1, z1, H, t] = [-60, -56, -44, -40, 9, 0.3];
  const up = 4.5; // the flat's floor
  const wall: Skin = { mat: 'plaster', tint: '#d8c8b0' };
  const inner: Skin = { mat: 'plaster', tint: '#e4ddcf' };
  const win: [number, number] = [up + 1, up + 2.5];
  const low: [number, number] = [1.2, 2.4];
  // the shop front on the avenue (a door between two shop windows), a back door north, a side door east
  openWall('shop-s', true, x0, x1, z1 - t / 2, t, H, [[-57, 2.4, [[0.9, 2.6], win]], [-52, 3, [[0, 2.6], win]], [-47, 2.4, [[0.9, 2.6], win]]], wall);
  openWall('shop-n', true, x0, x1, z0 + t / 2, t, H, [[-56, 1.4, [win]], [-52, 1.4, [low, win]], [-48.5, 2, [[0, 2.4], win]]], wall);
  openWall('shop-w', false, z0 + t, z1 - t, x0 + t / 2, t, H, [[-53, 1.4, [win]], [-45, 1.4, [low, win]]], wall);
  openWall('shop-e', false, z0 + t, z1 - t, x1 - t / 2, t, H, [[-54, 1.4, [low, win]], [-50.5, 2, [[0, 2.4], win]], [-44, 1.4, [low, win]]], wall);
  // stairs up the west wall of the back room (x -59.7..-57.3, z -55.7..-50.3), arriving at its south end
  switchback('shop-stair', x0 + t, -51.5, 0, -1, 1, 0, up, 2, 'concrete', 'concrete');
  openWall('shop-back', true, x0 + t, x1 - t, -48.5, 0.2, up - 0.25, [[-55.5, 2, [[0, 2.4]]], [-48.5, 2, [[0, 2.4]]]], inner);
  floorSlab('shop-floor', [x0 + t, z0 + t, x1 - t, z1 - t], up, 0.25, [[x0 + t, z0 + t, x0 + t + 2.4, -50.3]], { mat: 'concrete', tint: '#e6e1d8' });
  floorSlab('shop-roof', [x0 + t, z0 + t, x1 - t, z1 - t], H, 0.3, [], { mat: 'concrete', tint: '#c9c4ba' });
  // upstairs: two rooms
  openWall('shop-up', false, z0 + t, z1 - t, -52, 0.2, H - 0.3 - up, [[-49, 2, [[0, 2.3]]], [-43, 2, [[0, 2.3]]]], inner, up);
  // the shop: a counter with a gas bottle behind it, shelves; the back room: crates and the cabinet
  part('shop-counter', -50, -46.4, -45.6, -45.6, 1.05, 0, { mat: 'plaster', tint: '#bfb3a0' });
  prop('propane_tank', -47.5, -47.2);
  prop('steel_frame_shelves_01', -58, -46.5);
  prop('steel_frame_shelves_01', -58, -44);
  prop('steel_frame_shelves_01', -55, -44.5, Math.PI / 2);
  prop('drawer_cabinet', -46, -55.2);
  prop('wooden_crate_02', -50.5, -54.5, Math.PI / 2);
  prop('wooden_crate_01', -50.2, -53.5, 0.4);
  prop('cardboard_box_01', -51.5, -53.6, 1.1);
  prop('wooden_crate_02', -47, -53, 0, up);
  prop('steel_frame_shelves_01', -56, -42, 0, up);
  prop('metal_tool_chest', -50, -41, 0, up);
  prop('cardboard_box_01', -48.5, -44, 0.7, up);
  interiors.push({
    id: 'block-1c',
    name: '街角商店',
    x0,
    z0,
    x1,
    z1,
    t,
    roof: H,
    floor: { mat: 'tiles', tint: '#c9c2b4' },
    doors: [
      { x: -52, z: -38.5 },
      { x: -48.5, z: -57.5 },
      { x: -42.5, z: -50.5 },
    ],
    inside: { x: -52, z: -44 },
  });
}

/** A collapsed building by the park (ruin-3b): broken brick walls, open to the sky but one corner, rubble. */
function ruin(): void {
  const [x0, z0, x1, z1, t] = [-62, 20, -46, 34, 0.4];
  const brick: Skin = { mat: 'brick', tint: '#c9b9a6' };
  const win: [number, number] = [1.1, 2.4];
  openWall('ruin-n', true, x0, x1, z0 + t / 2, t, 4.2, [[-59, 1.4, [win]], [-53.5, 4, [[0, 4.2]]], [-49, 1.4, [win]]], brick);
  // the south wall fell: a low stub, a 6 m gap, a piece still standing
  openWall('ruin-s', true, x0, x1, z1 - t / 2, t, 2.6, [[-60, 4, [[1.3, 2.6]]], [-53, 6, [[0, 2.6]]]], brick);
  openWall('ruin-w', false, z0 + t, z1 - t, x0 + t / 2, t, 3.4, [[23, 1.4, [win]], [27, 3, [[0, 3.4]]], [31, 1.4, [win]]], brick);
  openWall('ruin-e', false, z0 + t, z1 - t, x1 - t / 2, t, 4.2, [[24, 1.4, [win]], [30.5, 2.2, [[0, 2.6]]]], brick);
  part('ruin-in', -56.15, z0 + t, -55.85, 26.5, 2.2, 0, brick);
  box('ruin-rubble-1', 'rubble', -60, 29, -57.5, 31, 1.1);
  box('ruin-rubble-2', 'rubble', -51, 23, -49, 25, 0.9);
  part('ruin-roof', -52, z0 + t, x1 - t, 25.5, 0.3, 3.9, { mat: 'concrete', tint: '#b9b3a8' });
  prop('barrel_03', -48, 32);
  interiors.push({
    id: 'ruin-3b',
    name: '坍塌廢墟',
    x0,
    z0,
    x1,
    z1,
    t,
    roof: 0,
    floor: { mat: 'gravel', tint: '#b3ada2' },
    doors: [
      { x: -53.5, z: 18.5 },
      { x: -63.5, z: 27 },
      { x: -44.5, z: 30.5 },
    ],
    inside: { x: -52, z: 29 },
  });
}

/** The warehouse (factory, north): one tall room of shelf rows with two loading doors, an office in a corner. */
function warehouse(): void {
  const [x0, z0, x1, z1, H, t] = [24, -72, 46, -56, 8, 0.3];
  const sheet: Skin = { mat: 'corrugated', tint: '#a8a196' };
  const high: [number, number] = [5.2, 6.4];
  openWall('wh-n', true, x0, x1, z0 + t / 2, t, H, [[30, 1.6, [high]], [35, 1.6, [high]], [40.5, 2, [[0, 2.4]]]], sheet);
  openWall('wh-s', true, x0, x1, z1 - t / 2, t, H, [[30, 4, [[0, 4.5]]], [38, 1.6, [high]], [42, 1.6, [high]]], sheet);
  openWall('wh-w', false, z0 + t, z1 - t, x0 + t / 2, t, H, [[-67, 1.6, [high]], [-62.5, 2, [[0, 2.4]]]], sheet);
  openWall('wh-e', false, z0 + t, z1 - t, x1 - t / 2, t, H, [[-69, 1.6, [high]], [-64, 4, [[0, 4.5]]], [-59, 1.6, [high]]], sheet);
  // the roof in three bands with two skylights between them
  for (const [i, [a, b]] of [[x0 + t, 30.5], [32, 37.5], [39, x1 - t]].entries()) part(`wh-roof${i}`, a!, z0 + t, b!, z1 - t, 0.3, H - 0.3, sheet);
  // the office in the north-east corner: 3 m walls, open above, its own door to the outside
  const office: Skin = { mat: 'plaster', tint: '#cfc8b8' };
  openWall('wh-office-s', true, 38, x1 - t, -67, 0.2, 3, [[41.5, 2, [[0, 2.2]]], [44, 1.4, [[1, 2]]]], office);
  openWall('wh-office-w', false, z0 + t, -67.1, 38, 0.2, 3, [[-69.5, 1.2, [[1, 2]]]], office);
  for (const z of [-70.5, -69.2, -67.9, -61.5, -60.2, -58.9]) prop('steel_frame_shelves_01', 33, z, Math.PI / 2);
  for (const z of [-65, -63.7]) prop('steel_frame_shelves_01', 36.5, z, Math.PI / 2);
  prop('wooden_crate_02', 27, -68);
  prop('wooden_crate_01', 28.1, -67.7, 0.6);
  prop('cardboard_box_01', 26.2, -68.3, 2.1);
  prop('wooden_crate_02', 42, -60, Math.PI / 2);
  prop('wooden_crate_01', 42.3, -58.9, 1.3);
  prop('barrel_03', 26, -58);
  prop('barrel_03', 26.7, -57.8);
  prop('drawer_cabinet', 44.5, -71.1);
  interiors.push({
    id: 'warehouse',
    name: '倉庫',
    x0,
    z0,
    x1,
    z1,
    t,
    roof: H,
    floor: { mat: 'concrete', tint: '#c4c0b6' },
    doors: [
      { x: 30, z: -54.5 },
      { x: 47.5, z: -64 },
      { x: 22.5, z: -62.5 },
      { x: 40.5, z: -73.5 },
    ],
    inside: { x: 34.5, z: -63.5 },
  });
}

/** The office block (factory, south): three floors of rooms beside a stairwell, windows all round. */
function officeBlock(): void {
  const [x0, z0, x1, z1, H, t] = [64, 32, 84, 48, 12, 0.3];
  const wall: Skin = { mat: 'plaster', tint: '#c3c6c2' };
  const inner: Skin = { mat: 'plaster', tint: '#dcdad2' };
  const tiles: Skin = { mat: 'tiles', tint: '#b9b5ac' };
  const win: [number, number][] = [[1, 2.2], [5, 6.2], [9, 10.2]];
  const w = (c: number): Opening => [c, 1.4, win];
  const door = (c: number, width = 2): Opening => [c, width, [[0, 2.4], ...win.slice(1)]];
  openWall('office-n', true, x0, x1, z0 + t / 2, t, H, [w(68), w(72), door(78.5), w(82)], wall);
  openWall('office-s', true, x0, x1, z1 - t / 2, t, H, [w(66), door(70, 3), w(76), w(80)], wall);
  openWall('office-w', false, z0 + t, z1 - t, x0 + t / 2, t, H, [w(36), w(44)], wall);
  openWall('office-e', false, z0 + t, z1 - t, x1 - t / 2, t, H, [w(36), w(40), door(44.5)], wall);
  // the stairwell up the west wall (x 64.3..66.7, z 34.2..39.6): floors at 4 and 8 m, railed off
  switchback('office-stair', x0 + t, 38.4, 0, -1, 1, 0, 8, 4, 'concrete', 'concrete');
  const well: Rect = [x0 + t, 34.2, 66.7, 39.6];
  for (const [i, top] of [4, 8].entries()) {
    floorSlab(`office-f${i + 1}`, [x0 + t, z0 + t, x1 - t, z1 - t], top, 0.25, [well], tiles);
    part(`office-rail${i + 1}e`, 66.7, 34.2, 66.85, 38.4, 1, top, inner);
    part(`office-rail${i + 1}n`, x0 + t, 34.05, 66.85, 34.2, 1, top, inner);
  }
  floorSlab('office-roof', [x0 + t, z0 + t, x1 - t, z1 - t], H, 0.3, [], { mat: 'concrete', tint: '#bfbab0' });
  // ground floor: a lobby (south door, stairs) and a back hall (north and east doors)
  openWall('office-g', false, z0 + t, z1 - t, 74, 0.2, 3.75, [[36.5, 2, [[0, 2.4]]], [44.5, 2, [[0, 2.4]]]], inner);
  // first floor: a corridor wall across, the north half in two rooms
  openWall('office-1a', true, x0 + t, x1 - t, 42, 0.2, 3.75, [[70, 2, [[0, 2.4]]], [80, 2, [[0, 2.4]]]], inner, 4);
  openWall('office-1b', false, z0 + t, 41.9, 75, 0.2, 3.75, [[37, 2, [[0, 2.4]]]], inner, 4);
  // second floor: open, a room in the south-west corner and a desk-high partition
  openWall('office-2a', true, x0 + t, 72.1, 42, 0.2, 3.7, [[68, 2, [[0, 2.4]]]], inner, 8);
  openWall('office-2b', false, 42.1, z1 - t, 72, 0.2, 3.7, [[45, 2, [[0, 2.4]]]], inner, 8);
  part('office-desk', 70, 37.9, 78, 38.1, 1.1, 8, inner);
  prop('barrel_03', 82.6, 33.4);
  prop('metal_tool_chest', 67.5, 46.9);
  prop('wooden_crate_02', 79, 46.5, Math.PI / 2);
  prop('steel_frame_shelves_01', 80, 34, 0, 4);
  prop('wooden_crate_02', 70, 45, 0, 4);
  prop('cardboard_box_01', 71, 44.4, 0.5, 4);
  prop('drawer_cabinet', 82.9, 46.9, 0, 8);
  prop('wooden_crate_02', 76, 44, Math.PI / 2, 8);
  prop('wooden_crate_01', 76.4, 45.1, 2.2, 8);
  interiors.push({
    id: 'office',
    name: '辦公樓',
    x0,
    z0,
    x1,
    z1,
    t,
    roof: H,
    floor: tiles,
    doors: [
      { x: 70, z: 49.5 },
      { x: 78.5, z: 30.5 },
      { x: 85.5, z: 44.5 },
    ],
    inside: { x: 70, z: 44 },
  });
}

// ---- Fire escapes: the way up the tower block and the hotel (slow and in the open) ----------
// Towers: south face z = -90, parapet opening centred at x = -85.4; 15 flights of 3 m.
switchback('fire-towers', -89, -90, 1, 0, 0, 1, 45, 15);
// Hotel: east face x = -36, parapet opening centred at z = 57.9; 11 flights of 2.73 m.
switchback('fire-hotel', -36, 54.3, 0, 1, 1, 0, 30, 11);

// ---- The culvert under the rail yard (企劃 六: a safe crossing for pistol players) -------------
// Stairwells at both ends go down 4 m; the tunnel runs x -20..20 at z 36..40, roofed by ground slabs.
export const HOLES: Hole[] = [
  { x0: -24, z0: 36, x1: -20, z1: 40 },
  { x0: 20, z0: 36, x1: 24, z1: 40 },
];
{
  const D = 4;
  box('tunnel-floor', 'slab', -24.4, 35.6, 24.4, 40.4, 0.4, -D - 0.4).mat = 'concrete';
  box('tunnel-roof', 'slab', -20, 35.6, 20, 40.4, 0.6, -0.6).mat = 'concrete';
  for (const [side, z0, z1] of [['n', 35.6, 36], ['s', 40, 40.4]] as const) {
    box(`tunnel-wall-${side}`, 'wall', -24.4, z0, 24.4, z1, D - 0.6, -D).mat = 'concrete';
    // rails along the open sides of both stairwells
    box(`well-rail-w${side}`, 'wall', -24, z0, -20, z1, 1, 0).mat = 'rustmetal';
    box(`well-rail-e${side}`, 'wall', 20, z0, 24, z1, 1, 0).mat = 'rustmetal';
  }
  // 12 steps of 1/3 m down from the ground to the tunnel floor; the top step is at the outer end
  // (x = -24 and x = 24), so players walk in from the city and the factory side
  steps('well-w', -20, 38, -1, 0, 4, 12, 1 / 3, 1 / 3, -D, -D, 'concrete');
  steps('well-e', 20, 38, 1, 0, 4, 12, 1 / 3, 1 / 3, -D, -D, 'concrete');
}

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

// ---- Props (Poly Haven models, drawn with instancing) ---------------------------------------
{
  const rand = rng(28);
  const Q = Math.PI / 2;
  // barrels in groups: red ones (explosive in M4) and rusty ones
  const barrels: [number, number][] = [
    [-14, -28], [-15, 8], [4.5, -40], [-4.5, 12], [4.5, 58], [-4, 98], [30, -52], [62, -50], [110, -36], [104, 10],
    [70, 30], [48, 64], [-104, -64], [-66, -63], [-42, 16], [-100, 46], [-28, 70], [16, -100],
  ];
  for (const [i, [x, z]] of barrels.entries()) {
    prop(i % 3 === 0 ? 'barrel_03' : 'Barrel_01', x, z);
    // every sixth group is two red barrels side by side (one sets the other off)
    if (i % 2 === 0) prop(i % 3 === 0 ? 'barrel_03' : 'Barrel_01', x + 0.7, z + 0.2);
  }
  // crate stacks
  const crates: [number, number, number][] = [
    [-15, -50, 0], [15, -30, Q], [-4.5, -90, 0], [4.5, 20, Q], [-4.2, 64, 0], [40, -38, Q], [78, -30, 0], [96, 0, Q],
    [44, 8, 0], [58, 52, Q], [-30, 40, 0], [-110, 12, Q], [-46, -66, 0], [-18, 98, Q],
  ];
  for (const [x, z, r] of crates) {
    prop('wooden_crate_02', x, z, r);
    prop('wooden_crate_01', x + 1.1, z + 0.3, rand() * Math.PI * 2);
    if (rand() < 0.6) prop('cardboard_box_01', x - 0.9, z - 0.2, rand() * Math.PI * 2);
    // (plastic crates left out: their far LOD stays at 10k triangles)
    if (rand() < 0.5) prop('cardboard_box_01', x + 0.4, z - 0.9, rand() * Math.PI * 2);
  }
  // inside the hall: shelf rows, tool chests, two of the five cabinets with health packs (the other
  // three are in the corner shop, the warehouse and the office block)
  for (const z of [-30, -6, 8]) for (const x of [32, 34, 46, 48]) prop('steel_frame_shelves_01', x, z, Q);
  for (const [x, z] of [[74, -40], [100, 14]] as const) prop('drawer_cabinet', x, z, 0);
  for (const [x, z] of [[78, 10], [90, -8], [40, -40]] as const) prop('metal_tool_chest', x, z, 0);
  // street furniture
  for (const [x, z] of [[-90, -33], [-52, -33], [-30, -14], [-96, 12], [-16, -84], [60, 24], [86, 52], [20, -76]] as const) prop('utility_box_01', x, z, 0);
  for (const [x, z, r] of [[-94, -16, 0], [-62, -33, 0], [-38, 16, Q], [-24, -66, Q], [-104, 72, 0], [74, 56, 0]] as const) prop('metal_trash_can', x, z, r);
  // small clutter: tyres, gas bottles, pipes, plants (drawn only)
  for (let i = 0; i < 24; i++) {
    const x = -110 + rand() * 220;
    const z = -110 + rand() * 210;
    if (!fitsGround(x, z)) continue;
    prop(['old_tyre', 'propane_tank', 'small_lpg_tank', 'old_tyre'][i % 4]!, x, z, rand() * Math.PI * 2);
  }
  for (const [x, z, r] of [[22, -60, 0], [22, -20, 0], [110, -70, Q], [110, -10, Q], [56, 28, 0], [86, 28, 0]] as const) {
    prop('modular_industrial_pipes_01_1', x, z, r);
    prop('modular_industrial_pipes_01_2', x + 0.6, z + 0.2, r);
  }
  for (let i = 0; i < 140; i++) {
    // ferns and weeds in the parks, along the avenue and on the forest floor
    const area = i % 4;
    const x = area === 0 ? -92 + rand() * 30 : area === 1 ? -112 + rand() * 96 : -116 + rand() * 232;
    const z = area === 0 ? 22 + rand() * 26 : area === 1 ? (rand() < 0.5 ? -33 : -14) + rand() * 2 : 105 + rand() * 13;
    if (!fitsGround(x, z)) continue;
    prop(rand() < 0.3 ? 'shrub_sorrel_01' : `fern_02_${Math.floor(rand() * 4)}`, x, z, rand() * Math.PI * 2, 0, 0.8 + rand() * 0.6);
  }
}

/** Is this spot of ground clear of solid shapes (for scattering clutter)? */
function fitsGround(x: number, z: number): boolean {
  if (HOLES.some((h) => x > h.x0 - 1 && x < h.x1 + 1 && z > h.z0 - 1 && z < h.z1 + 1)) return false;
  // not in the buildings one can enter (kept as when they were solid, so the scatter stays the same)
  if (interiors.some((r) => x > r.x0 - 0.6 && x < r.x1 + 0.6 && z > r.z0 - 0.6 && z < r.z1 + 0.6)) return false;
  return !shapes.some((s) => !s.soft && (s.y ?? 0) <= 0.1 && (s.shape === 'box' ? Math.abs(x - s.x) < s.w / 2 + 0.6 && Math.abs(z - s.z) < s.d / 2 + 0.6 : Math.hypot(x - s.x, z - s.z) < s.r + 0.6));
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
    name: '涵洞（貨場地下，兩端樓梯）',
    depth: 4,
    points: [
      [-24, 38],
      [24, 38],
    ],
  },
];

// Ladders (the tower block and the hotel have fire escapes instead).
export const LADDERS: Ladder[] = [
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
export const PROPS: readonly Placement[] = placements;
export const INTERIORS: readonly Interior[] = interiors;

/** Is (x, z) over an opening in the ground? */
export function inHole(x: number, z: number): boolean {
  return HOLES.some((h) => x > h.x0 && x < h.x1 && z > h.z0 && z < h.z1);
}
