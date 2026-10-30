// Ground navigation for the computer enemies (企劃 五): a 1 m grid over the map where a standing body
// fits on the ground, A* with corner cutting refused, paths pulled straight, and the cells beside cover
// (anything from waist height up) for the fight. Computer enemies stay on the ground level: no stairs,
// roofs, catwalks or the culvert. Built once from the static map.

import { RULES } from '../constants';
import { bottom, footprint } from '../map/geom';
import { HOLES, MAP_HALF, SHAPES } from '../map/layout';

const M = RULES.move;
export const CELL = 1;
export const N = Math.round((MAP_HALF * 2) / CELL);
/** How far from a solid a body's centre must stay (its radius plus a little room). */
const CLEARANCE = M.radius + 0.1;
/** Cover must reach at least this high to hide a crouching body's head. */
const COVER_MIN = 1.1;

export interface Point {
  x: number;
  z: number;
}

export const cellOf = (x: number, z: number): number => {
  const gx = Math.max(0, Math.min(N - 1, Math.floor((x + MAP_HALF) / CELL)));
  const gz = Math.max(0, Math.min(N - 1, Math.floor((z + MAP_HALF) / CELL)));
  return gz * N + gx;
};
export const centreOf = (c: number): Point => ({ x: -MAP_HALF + ((c % N) + 0.5) * CELL, z: -MAP_HALF + (Math.floor(c / N) + 0.5) * CELL });

/** 1 where a standing body cannot be. */
export const BLOCKED = new Uint8Array(N * N);
/** Height of the tallest solid over a blocked cell (what it hides). */
const BLOCK_H = new Float32Array(N * N);

{
  const mark = (x0: number, z0: number, x1: number, z1: number, inside: (x: number, z: number) => boolean, h: number) => {
    const g0 = Math.max(0, Math.floor((x0 + MAP_HALF) / CELL));
    const g1 = Math.min(N - 1, Math.floor((x1 + MAP_HALF) / CELL));
    const k0 = Math.max(0, Math.floor((z0 + MAP_HALF) / CELL));
    const k1 = Math.min(N - 1, Math.floor((z1 + MAP_HALF) / CELL));
    for (let gz = k0; gz <= k1; gz++) {
      for (let gx = g0; gx <= g1; gx++) {
        const c = gz * N + gx;
        const p = centreOf(c);
        if (!inside(p.x, p.z)) continue;
        BLOCKED[c] = 1;
        BLOCK_H[c] = Math.max(BLOCK_H[c]!, h);
      }
    }
  };
  for (const s of SHAPES) {
    if (s.soft) continue;
    const y0 = bottom(s);
    const y1 = y0 + s.h;
    // only what a standing body on the ground bumps into: not steps it walks over, not things overhead
    if (y1 <= M.step + 1e-3 || y0 >= M.standHeight) continue;
    const [fx0, fz0, fx1, fz1] = footprint(s);
    const r = CLEARANCE;
    if (s.shape === 'box') mark(fx0 - r, fz0 - r, fx1 + r, fz1 + r, () => true, y1);
    else mark(fx0 - r, fz0 - r, fx1 + r, fz1 + r, (x, z) => Math.hypot(x - s.x, z - s.z) < s.r + r, y1);
  }
  for (const h of HOLES) mark(h.x0 - CLEARANCE, h.z0 - CLEARANCE, h.x1 + CLEARANCE, h.z1 + CLEARANCE, () => true, 0);
  // the map's edge
  for (let i = 0; i < N; i++) {
    for (const c of [i, (N - 1) * N + i, i * N, i * N + N - 1, N + i, (N - 2) * N + i, i * N + 1, i * N + N - 2]) BLOCKED[c] = 1;
  }
}

export const free = (c: number): boolean => c >= 0 && c < N * N && BLOCKED[c] === 0;
export const freeAt = (x: number, z: number): boolean => Math.abs(x) < MAP_HALF && Math.abs(z) < MAP_HALF && free(cellOf(x, z));

/** Free cells beside cover at least waist high, bucketed by 16 m squares for nearby queries. */
const BUCKET = 16;
const BN = Math.ceil((MAP_HALF * 2) / BUCKET);
const coverBuckets: number[][] = Array.from({ length: BN * BN }, () => []);
export let coverCount = 0;
{
  for (let c = 0; c < N * N; c++) {
    if (BLOCKED[c]) continue;
    const gx = c % N;
    const gz = Math.floor(c / N);
    let cover = false;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const n = (gz + dz) * N + gx + dx;
      if (BLOCKED[n] && BLOCK_H[n]! >= COVER_MIN) cover = true;
    }
    if (!cover) continue;
    const p = centreOf(c);
    const b = Math.floor((p.z + MAP_HALF) / BUCKET) * BN + Math.floor((p.x + MAP_HALF) / BUCKET);
    coverBuckets[b]!.push(c);
    coverCount++;
  }
}

/** Cover cells within `r` metres of a point. */
export function coverNear(x: number, z: number, r: number): number[] {
  const out: number[] = [];
  const b0 = Math.max(0, Math.floor((x - r + MAP_HALF) / BUCKET));
  const b1 = Math.min(BN - 1, Math.floor((x + r + MAP_HALF) / BUCKET));
  const k0 = Math.max(0, Math.floor((z - r + MAP_HALF) / BUCKET));
  const k1 = Math.min(BN - 1, Math.floor((z + r + MAP_HALF) / BUCKET));
  for (let k = k0; k <= k1; k++) {
    for (let b = b0; b <= b1; b++) {
      for (const c of coverBuckets[k * BN + b]!) {
        const p = centreOf(c);
        if (Math.hypot(p.x - x, p.z - z) <= r) out.push(c);
      }
    }
  }
  return out;
}

/** The free cell nearest to a point (spiralling out), or -1. */
export function nearestFree(x: number, z: number, maxR = 12): number {
  const c0 = cellOf(x, z);
  if (free(c0)) return c0;
  const gx = c0 % N;
  const gz = Math.floor(c0 / N);
  for (let r = 1; r <= maxR; r++) {
    let best = -1;
    let bd = Infinity;
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const ax = gx + dx;
        const az = gz + dz;
        if (ax < 0 || az < 0 || ax >= N || az >= N) continue;
        const c = az * N + ax;
        const d = dx * dx + dz * dz;
        if (free(c) && d < bd) {
          bd = d;
          best = c;
        }
      }
    }
    if (best >= 0) return best;
  }
  return -1;
}

/** Can a body walk straight from a to b (every 0.5 m along the line is free)? */
export function walkable(a: Point, b: Point): boolean {
  const d = Math.hypot(b.x - a.x, b.z - a.z);
  const n = Math.max(1, Math.ceil(d / 0.5));
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    if (!freeAt(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t)) return false;
  }
  return true;
}

/** Does the straight line a→b keep out of the cells `avoid` marks? */
function clearOf(a: Point, b: Point, avoid: (x: number, z: number) => boolean): boolean {
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.5));
  for (let i = 1; i < n; i++) if (avoid(a.x + ((b.x - a.x) * i) / n, a.z + ((b.z - a.z) * i) / n)) return false;
  return true;
}

// ---- A* -----------------------------------------------------------------------------------

const gScore = new Float32Array(N * N);
const from = new Int32Array(N * N);
const stamp = new Uint32Array(N * N);
const closed = new Uint32Array(N * N);
let search = 0;
// binary heap of (f, cell) pairs; a cell pushed again with a better f leaves a stale pair behind,
// skipped when popped because the cell is closed by then
const heapF: number[] = [];
const heapC: number[] = [];

function push(f: number, c: number): void {
  let i = heapF.length;
  heapF.push(f);
  heapC.push(c);
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (heapF[p]! <= f) break;
    heapF[i] = heapF[p]!;
    heapC[i] = heapC[p]!;
    i = p;
  }
  heapF[i] = f;
  heapC[i] = c;
}

function pop(): number {
  const top = heapC[0]!;
  const lf = heapF.pop()!;
  const lc = heapC.pop()!;
  const n = heapF.length;
  if (n) {
    let i = 0;
    for (;;) {
      const l = i * 2 + 1;
      const r = l + 1;
      let m = -1;
      let mf = lf;
      if (l < n && heapF[l]! < mf) {
        m = l;
        mf = heapF[l]!;
      }
      if (r < n && heapF[r]! < mf) m = r;
      if (m < 0) break;
      heapF[i] = heapF[m]!;
      heapC[i] = heapC[m]!;
      i = m;
    }
    heapF[i] = lf;
    heapC[i] = lc;
  }
  return top;
}

const SQRT2 = Math.SQRT2;
const NEIGH: [number, number, number][] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, SQRT2],
  [1, -1, SQRT2],
  [-1, 1, SQRT2],
  [-1, -1, SQRT2],
];

/**
 * Shortest walk from a to b on the ground, as straight segments (the first point is the first
 * corner to head for, the last is b's cell). Null when b cannot be reached within `maxNodes`.
 */
export function findPath(a: Point, b: Point, maxNodes = 30000, avoid?: (x: number, z: number) => boolean): Point[] | null {
  const start = nearestFree(a.x, a.z, 3);
  const goal = nearestFree(b.x, b.z, 6);
  if (start < 0 || goal < 0) return null;
  search++;
  heapF.length = 0;
  heapC.length = 0;
  const gx1 = goal % N;
  const gz1 = Math.floor(goal / N);
  const h = (c: number) => {
    const dx = Math.abs((c % N) - gx1);
    const dz = Math.abs(Math.floor(c / N) - gz1);
    return Math.max(dx, dz) + (SQRT2 - 1) * Math.min(dx, dz);
  };
  stamp[start] = search;
  gScore[start] = 0;
  from[start] = -1;
  push(h(start), start);
  let expanded = 0;
  while (heapF.length) {
    const c = pop();
    if (closed[c] === search) continue;
    closed[c] = search;
    if (c === goal) break;
    if (++expanded > maxNodes) return null;
    const cx = c % N;
    const cz = Math.floor(c / N);
    for (const [dx, dz, cost] of NEIGH) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
      const n = nz * N + nx;
      if (BLOCKED[n] || closed[n] === search) continue;
      if (avoid && avoid(-MAP_HALF + (nx + 0.5) * CELL, -MAP_HALF + (nz + 0.5) * CELL)) continue;
      // no cutting corners past a blocked cell
      if (dx && dz && (BLOCKED[cz * N + nx] || BLOCKED[nz * N + cx])) continue;
      const g = gScore[c]! + cost;
      if (stamp[n] === search && g >= gScore[n]!) continue;
      stamp[n] = search;
      gScore[n] = g;
      from[n] = c;
      push(g + h(n), n);
    }
  }
  if (closed[goal] !== search) return null;
  const cells: number[] = [];
  for (let c = goal; c !== -1; c = from[c]!) cells.push(c);
  cells.reverse();
  // pull the string: keep only the corners a straight walk cannot skip
  const pts = cells.map(centreOf);
  const out: Point[] = [];
  let anchor: Point = { x: a.x, z: a.z };
  let i = 0;
  while (i < pts.length - 1) {
    let j = pts.length - 1;
    while (j > i + 1 && !(walkable(anchor, pts[j]!) && (!avoid || clearOf(anchor, pts[j]!, avoid)))) j--;
    out.push(pts[j]!);
    anchor = pts[j]!;
    i = j;
  }
  if (!out.length) out.push(pts.at(-1)!);
  return out;
}
