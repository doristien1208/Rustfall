// The map from above, drawn once into a canvas: the small minimap in the corner and the big map the
// player clicks to choose a drop point (企劃 三).

import { bottom, type Shape } from '../../shared/map/geom';
import { HOLES, MAP_HALF, SHAPES, TUNNELS, ZONES } from '../../shared/map/layout';

/** Map colours by kind (roofs seen from above). */
const COLORS: Record<Shape['kind'], string> = {
  building: '#8a8a85',
  room: '#8a8a85',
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
  canopy: 'rgba(70, 84, 46, 0.85)',
  slab: '#8f877b',
  stair: '#77746c',
  column: '#5f5b55',
  prop: '#4f4a43',
};

const SIZE = MAP_HALF * 2;

/** Draws the whole map into a square canvas of `px` pixels. */
export function drawMap(px: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = px;
  const g = c.getContext('2d')!;
  const k = px / SIZE;
  const X = (x: number) => (x + MAP_HALF) * k;
  const Z = (z: number) => (z + MAP_HALF) * k;
  const zone = (x0: number, z0: number, x1: number, z1: number, color: string) => {
    g.fillStyle = color;
    g.fillRect(X(x0), Z(z0), (x1 - x0) * k, (z1 - z0) * k);
  };
  zone(-MAP_HALF, -MAP_HALF, ZONES.cityEastX, ZONES.forestNorthZ, '#7c776e');
  zone(ZONES.cityEastX, -MAP_HALF, ZONES.factoryWestX, ZONES.forestNorthZ, '#625a50');
  zone(ZONES.factoryWestX, -MAP_HALF, MAP_HALF, ZONES.forestNorthZ, '#6f6d67');
  zone(-MAP_HALF, ZONES.forestNorthZ, MAP_HALF, MAP_HALF, '#4c5536');
  // the tunnel (dashed) and its stairwells
  g.setLineDash([4, 3]);
  g.strokeStyle = '#c9a227';
  g.lineWidth = Math.max(1, 2 * k);
  for (const t of TUNNELS) {
    g.beginPath();
    t.points.forEach(([x, z], i) => (i ? g.lineTo(X(x), Z(z)) : g.moveTo(X(x), Z(z))));
    g.stroke();
  }
  g.setLineDash([]);
  // low shapes first so tall ones draw on top; underground ones and the hall's roof are left out
  const sorted = [...SHAPES].filter((s) => bottom(s) + s.h > 0.01 && !(s.kind === 'slab' && s.id.startsWith('hall-roof'))).sort((a, b) => bottom(a) + a.h - (bottom(b) + b.h));
  for (const s of sorted) {
    if (s.kind === 'parapet' || s.kind === 'trunk') continue;
    g.fillStyle = COLORS[s.kind];
    if (s.shape === 'box') g.fillRect(X(s.x - s.w / 2), Z(s.z - s.d / 2), Math.max(1, s.w * k), Math.max(1, s.d * k));
    else {
      g.beginPath();
      g.arc(X(s.x), Z(s.z), Math.max(1, s.r * k), 0, Math.PI * 2);
      g.fill();
    }
  }
  g.fillStyle = '#1b1b1b';
  for (const h of HOLES) g.fillRect(X(h.x0), Z(h.z0), (h.x1 - h.x0) * k, (h.z1 - h.z0) * k);
  return c;
}

/** Map pixel (0..px) to world x/z. */
export function mapToWorld(px: number, u: number, v: number): { x: number; z: number } {
  return { x: (u / px) * SIZE - MAP_HALF, z: (v / px) * SIZE - MAP_HALF };
}

export function worldToMap(px: number, x: number, z: number): { u: number; v: number } {
  return { u: ((x + MAP_HALF) / SIZE) * px, v: ((z + MAP_HALF) / SIZE) * px };
}

/** The corner minimap: the map, a supply crate on its way or not yet opened, and an arrow for the player. */
export class Minimap {
  readonly canvas = document.createElement('canvas');
  private readonly base: HTMLCanvasElement;

  constructor(private readonly px: number) {
    this.canvas.width = this.canvas.height = px;
    this.canvas.className = 'minimap';
    this.base = drawMap(px);
  }

  draw(me: { x: number; z: number; yaw: number } | null, crate: { x: number; z: number } | null = null): void {
    const g = this.canvas.getContext('2d')!;
    g.drawImage(this.base, 0, 0);
    if (crate) {
      // a pulsing ring round a small box
      const { u, v } = worldToMap(this.px, crate.x, crate.z);
      const pulse = (performance.now() / 900) % 1;
      g.strokeStyle = `rgba(120, 200, 255, ${1 - pulse})`;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(u, v, 5 + pulse * 9, 0, Math.PI * 2);
      g.stroke();
      g.fillStyle = '#78c8ff';
      g.strokeStyle = '#1b1b1b';
      g.lineWidth = 1;
      g.fillRect(u - 4, v - 4, 8, 8);
      g.strokeRect(u - 4, v - 4, 8, 8);
    }
    if (!me) return;
    const { u, v } = worldToMap(this.px, me.x, me.z);
    g.save();
    g.translate(u, v);
    g.rotate(-me.yaw);
    g.fillStyle = '#ffe27a';
    g.strokeStyle = '#1b1b1b';
    g.beginPath();
    g.moveTo(0, -7);
    g.lineTo(5, 5);
    g.lineTo(0, 2);
    g.lineTo(-5, 5);
    g.closePath();
    g.fill();
    g.stroke();
    g.restore();
  }
}
