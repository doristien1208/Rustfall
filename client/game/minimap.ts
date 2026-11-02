// The map from above, drawn once into a canvas: the small minimap in the corner and the big map the
// player clicks to choose a drop point (企劃 三). In grays, the forest strip one hatched band, and in
// black where a drop pick is refused (the user's requests, 2026-10-31): solids above the ground at
// least DROP_NUDGE m across (roofs, walls, wagons, cars; the hall but its skylights) and the
// stairwells. Trunks and small things are left out (a pick on one is only moved aside): drawn one by
// one, the trees and clutter made a field of dots.

import { bottom, type Shape } from '../../shared/map/geom';
import { HOLES, MAP_HALF, SHAPES, TUNNELS, ZONES } from '../../shared/map/layout';
import { DROP_NUDGE } from '../../shared/sim/game';

const SIZE = MAP_HALF * 2;
const BLOCKED = '#000000';

/** Big enough to stop a drop pick (anything smaller only moves the drop aside). */
const blocksDrop = (s: Shape) => !s.soft && bottom(s) + s.h > 0.001 && (s.shape === 'cyl' ? 2 * s.r : Math.max(s.w, s.d)) >= DROP_NUDGE;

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
  // open ground, a shade for each area
  zone(-MAP_HALF, -MAP_HALF, ZONES.cityEastX, ZONES.forestNorthZ, '#a3a3a3');
  zone(ZONES.cityEastX, -MAP_HALF, ZONES.factoryWestX, ZONES.forestNorthZ, '#8c8c8c');
  zone(ZONES.factoryWestX, -MAP_HALF, MAP_HALF, ZONES.forestNorthZ, '#999999');
  // the forest strip: one darker band with faint diagonal lines
  zone(-MAP_HALF, ZONES.forestNorthZ, MAP_HALF, MAP_HALF, '#7d7d7d');
  const fy0 = Z(ZONES.forestNorthZ);
  const fy1 = Z(MAP_HALF);
  g.save();
  g.beginPath();
  g.rect(0, fy0, px, fy1 - fy0);
  g.clip();
  g.strokeStyle = 'rgba(255, 255, 255, 0.18)';
  g.lineWidth = 1;
  for (let x = -(fy1 - fy0); x < px; x += Math.max(5, px / 80)) {
    g.beginPath();
    g.moveTo(x, fy1);
    g.lineTo(x + (fy1 - fy0), fy0);
    g.stroke();
  }
  g.restore();
  // the culvert under the rail yard (dashed), which can be landed over
  g.setLineDash([4, 3]);
  g.strokeStyle = '#e6e6e6';
  g.lineWidth = Math.max(1, 2 * k);
  for (const t of TUNNELS) {
    g.beginPath();
    t.points.forEach(([x, z], i) => (i ? g.lineTo(X(x), Z(z)) : g.moveTo(X(x), Z(z))));
    g.stroke();
  }
  g.setLineDash([]);
  // no landing: what stops a drop pick, and the stairwells
  g.fillStyle = BLOCKED;
  for (const s of SHAPES) {
    if (!blocksDrop(s)) continue;
    if (s.shape === 'box') g.fillRect(X(s.x - s.w / 2), Z(s.z - s.d / 2), Math.max(1, s.w * k), Math.max(1, s.d * k));
    else {
      g.beginPath();
      g.arc(X(s.x), Z(s.z), Math.max(1, s.r * k), 0, Math.PI * 2);
      g.fill();
    }
  }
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

/**
 * The corner minimap: the map, a supply crate on its way or not yet opened, and an arrow for the player
 * (or the spectator's camera, with every body as a dot in the free camera).
 */
export class Minimap {
  readonly canvas = document.createElement('canvas');
  private readonly base: HTMLCanvasElement;

  constructor(private readonly px: number) {
    this.canvas.width = this.canvas.height = px;
    this.canvas.className = 'minimap';
    this.base = drawMap(px);
  }

  draw(me: { x: number; z: number; yaw: number } | null, crate: { x: number; z: number } | null = null, others: { x: number; z: number; bot: boolean }[] = []): void {
    const g = this.canvas.getContext('2d')!;
    g.drawImage(this.base, 0, 0);
    for (const o of others) {
      const { u, v } = worldToMap(this.px, o.x, o.z);
      g.fillStyle = o.bot ? '#e0533f' : '#f2f2f2';
      g.fillRect(u - 2, v - 2, 4, 4);
    }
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
