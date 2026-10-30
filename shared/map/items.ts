// Things on the map that change during a room's life (企劃 七): explosives that blow up after three
// hits and never come back, and the health packs (in cabinets or on the ground), which are gone once
// taken. Both are fixed by the layout; the game keeps their state.

import { RULES } from '../constants';
import { bottom } from './geom';
import { PROPS, SHAPES } from './layout';

export type ExplosiveKind = 'barrel' | 'gas' | 'tank';

export interface Explosive {
  id: number;
  kind: ExplosiveKind;
  /** Centre of the body. */
  x: number;
  y: number;
  z: number;
  /** Top of its collision shape (blasts are measured from just above it). */
  top: number;
  /** Id of the collision shape bullets hit. */
  shape: string;
  /** For props: the model and its index in PROPS (the client chars it). */
  model?: string;
  placement?: number;
}

/** Explosive models: red barrels and gas bottles; the three chemical tanks are the big fuel tanks. */
const KIND_OF: Record<string, ExplosiveKind> = { barrel_03: 'barrel', propane_tank: 'gas', small_lpg_tank: 'gas' };

export const EXPLOSIVES: readonly Explosive[] = (() => {
  const list: Explosive[] = [];
  PROPS.forEach((p, i) => {
    const kind = KIND_OF[p.model];
    const s = p.shape ? SHAPES.find((x) => x.id === p.shape) : undefined;
    if (!kind || !s) return;
    list.push({ id: list.length, kind, x: p.x, y: p.y + s.h / 2, z: p.z, top: bottom(s) + s.h, shape: s.id, model: p.model, placement: i });
  });
  for (const s of SHAPES) {
    if (s.kind !== 'tank') continue;
    list.push({ id: list.length, kind: 'tank', x: s.x, y: bottom(s) + s.h / 2, z: s.z, top: bottom(s) + s.h, shape: s.id });
  }
  return list;
})();

export const EXPLOSIVE_BY_SHAPE = new Map(EXPLOSIVES.map((e) => [e.shape, e]));

export const blastOf = (e: Explosive) => RULES.blast[e.kind];

export interface PackSpot {
  x: number;
  y: number;
  z: number;
  /** In a cabinet: hold the interact key to open it. */
  cabinet: boolean;
}

/** Five in drawer cabinets (two in the hall, three in other buildings), three in corners of the open ground (企劃 七: 8 in all). */
export const PACK_SPOTS: readonly PackSpot[] = [
  ...PROPS.filter((p) => p.model === 'drawer_cabinet').map((p) => ({ x: p.x, y: p.y + 0.9, z: p.z, cabinet: true })),
  { x: -113, y: 0, z: -60, cabinet: false },
  { x: 116, y: 0, z: -105, cabinet: false },
  { x: -20, y: 0, z: 116, cabinet: false },
];

export type GearKind = 'shield' | 'vest';

/** Shields and vests lying in buildings (企劃 七); a spot fills again RULES.gearRespawn s after it is emptied. */
export const GEAR_SPOTS: readonly { kind: GearKind; x: number; y: number; z: number }[] = [
  { kind: 'shield', x: 35, y: 0, z: -60 }, // the warehouse, between the shelf rows
  { kind: 'shield', x: 66, y: 0, z: -13 }, // the hall, under the bridge
  { kind: 'shield', x: -58.5, y: 0, z: 23 }, // the ruin, north-west corner
  { kind: 'vest', x: -46, y: 4.5, z: -47.5 }, // the corner shop, the flat's east room
  { kind: 'vest', x: 78, y: 4, z: 45 }, // the office block, first floor
];

/** Where supply crates come down: fixed points under open sky, one in each zone. */
export const DROP_POINTS: readonly { x: number; z: number }[] = [
  { x: -77, z: 37 }, // city: the park
  { x: 3.5, z: 10 }, // rail yard: between the tracks
  { x: 50, z: 27 }, // factory: the yard between the hall and the office block
  { x: 0, z: 110 }, // forest strip
];

/** A light prop the server's physics moves (企劃 七): pushed by bodies, knocked by bullets and blasts. */
export interface LightProp {
  id: number;
  /** Index in PROPS (the client draws it there until it moves). */
  placement: number;
  model: string;
  x: number;
  y: number;
  z: number;
  rot: number;
  /** Half size of its box (metres, x y z in its own frame; the model's origin is its bottom). */
  half: [number, number, number];
  mass: number;
  /** Stops bullets (wood, rubber); cardboard lets them through. */
  stops: boolean;
}

const LIGHT: Record<string, { half: [number, number, number]; mass: number; stops: boolean }> = {
  cardboard_box_01: { half: [0.194, 0.171, 0.258], mass: 2, stops: false },
  wooden_crate_01: { half: [0.413, 0.175, 0.205], mass: 9, stops: true },
  old_tyre: { half: [0.3, 0.3, 0.083], mass: 9, stops: true },
};

export const LIGHT_PROPS: readonly LightProp[] = PROPS.flatMap((p, placement) => {
  const l = LIGHT[p.model];
  if (!l) return [];
  return [{ id: 0, placement, model: p.model, x: p.x, y: p.y, z: p.z, rot: p.rot, half: l.half.map((v) => v * p.scale) as [number, number, number], mass: l.mass, stops: l.stops }];
}).map((p, id) => ({ ...p, id }));
