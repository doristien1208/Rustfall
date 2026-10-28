// Graphics quality (企劃 十一): three presets and an automatic mode that starts at 'mid' and lowers the
// render resolution, then drops shadows, while the frame rate stays under 50 fps.

export type Quality = 'auto' | 'low' | 'mid' | 'high';

export interface Preset {
  shadows: boolean;
  shadowSize: number;
  /** Half-size of the shadow box that follows the camera, metres. */
  shadowRange: number;
  /** Device pixel ratio cap. */
  pixelRatio: number;
  antialias: boolean;
  /** Distances where props switch to LOD 1 and LOD 2. */
  lod: [number, number];
}

export const PRESETS: Record<Exclude<Quality, 'auto'>, Preset> = {
  low: { shadows: false, shadowSize: 1024, shadowRange: 50, pixelRatio: 0.85, antialias: false, lod: [15, 45] },
  mid: { shadows: true, shadowSize: 2048, shadowRange: 70, pixelRatio: 1, antialias: true, lod: [25, 70] },
  high: { shadows: true, shadowSize: 4096, shadowRange: 100, pixelRatio: 1.5, antialias: true, lod: [40, 110] },
};

export const presetOf = (q: Quality): Preset => PRESETS[q === 'auto' ? 'mid' : q];

/**
 * Dynamic resolution: watches frame times and returns a render scale 0.6..1. With `auto`, it also
 * says when shadows should go (scale already at the bottom and still slow).
 */
export class FrameGovernor {
  scale = 1;
  dropShadows = false;
  private sum = 0;
  private n = 0;
  private slowAtBottom = 0;

  constructor(private readonly auto: boolean) {}

  /** Feed one frame time (ms); returns true when the scale changed. */
  frame(ms: number): boolean {
    if (ms > 250) return false; // tab was hidden or a load stalled
    this.sum += ms;
    if (++this.n < 60) return false;
    const avg = this.sum / this.n;
    this.sum = this.n = 0;
    const before = this.scale;
    if (avg > 20) this.scale = Math.max(0.6, this.scale - 0.1);
    else if (avg < 13) this.scale = Math.min(1, this.scale + 0.05);
    if (this.auto && avg > 20 && before === 0.6) {
      if (++this.slowAtBottom >= 3) this.dropShadows = true;
    } else this.slowAtBottom = 0;
    return this.scale !== before;
  }
}
