// Keyboard and mouse for the first-person view. Keys are read by KeyboardEvent.code, so the layout of
// the keyboard (and an IME) does not matter. M1 bindings are fixed; a key editor can come later.

export const KEYS = {
  forward: 'KeyW',
  back: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  jump: 'Space',
  crouch: 'KeyC',
  sprint: 'ShiftLeft',
  reload: 'KeyR',
  pistol: 'Digit1',
  sniper: 'Digit2',
  rank: 'Tab',
  /** Use the carried health pack. */
  use: 'KeyQ',
  /** Pick up a health pack (held: open its cabinet). */
  interact: 'KeyE',
} as const;

export class Input {
  readonly down = new Set<string>();
  /** Keys pressed since the last `takePressed` (edge-triggered actions). */
  private pressed = new Set<string>();
  mouseLeft = false;
  mouseRight = false;
  private clicks = 0;
  private wheel = 0;
  dx = 0;
  dy = 0;
  locked = false;
  onLockChange: (locked: boolean) => void = () => {};

  /**
   * `free`: controls work without pointer lock and the mouse looks while a button is held. Only for
   * testing in embedded previews that refuse pointer lock (`?free` in the URL).
   */
  constructor(
    private readonly el: HTMLElement,
    readonly free = false,
  ) {
    addEventListener('keydown', this.keyDown);
    addEventListener('keyup', this.keyUp);
    addEventListener('blur', this.blur);
    el.addEventListener('mousedown', this.mouseDown);
    addEventListener('mouseup', this.mouseUp);
    addEventListener('mousemove', this.mouseMove);
    el.addEventListener('wheel', this.onWheel, { passive: true });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', this.lockChange);
  }

  dispose(): void {
    removeEventListener('keydown', this.keyDown);
    removeEventListener('keyup', this.keyUp);
    removeEventListener('blur', this.blur);
    this.el.removeEventListener('mousedown', this.mouseDown);
    removeEventListener('mouseup', this.mouseUp);
    removeEventListener('mousemove', this.mouseMove);
    this.el.removeEventListener('wheel', this.onWheel);
    document.removeEventListener('pointerlockchange', this.lockChange);
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** Controls are live (pointer locked, or the test mode). */
  get active(): boolean {
    return this.locked || this.free;
  }

  lock(): void {
    if (this.free || document.pointerLockElement) return;
    // unadjustedMovement skips the OS mouse acceleration where the browser supports it (企劃 九)
    try {
      const req = this.el.requestPointerLock({ unadjustedMovement: true } as never) as unknown as Promise<void> | undefined;
      req?.catch?.(() => {
        try {
          (this.el.requestPointerLock() as unknown as Promise<void> | undefined)?.catch?.(() => {});
        } catch {
          // the page may not allow pointer lock (an embedded preview)
        }
      });
    } catch {
      // ditto
    }
  }

  is(code: string): boolean {
    return this.down.has(code);
  }

  takePressed(code: string): boolean {
    return this.pressed.delete(code);
  }

  takeClicks(): number {
    const c = this.clicks;
    this.clicks = 0;
    return c;
  }

  takeWheel(): number {
    const w = this.wheel;
    this.wheel = 0;
    return w;
  }

  takeMouse(): [number, number] {
    const d: [number, number] = [this.dx, this.dy];
    this.dx = this.dy = 0;
    return d;
  }

  private keyDown = (e: KeyboardEvent) => {
    if (e.code === 'Tab' || (this.active && e.code !== 'Escape' && !e.metaKey && !(e.target instanceof HTMLInputElement))) e.preventDefault();
    if (!this.down.has(e.code)) this.pressed.add(e.code);
    this.down.add(e.code);
  };

  private keyUp = (e: KeyboardEvent) => {
    this.down.delete(e.code);
    if (e.code === 'MetaLeft' || e.code === 'MetaRight') this.down.clear(); // Cmd+key swallows key-ups on Mac
  };

  private blur = () => {
    this.down.clear();
    this.mouseLeft = this.mouseRight = false;
  };

  private mouseDown = (e: MouseEvent) => {
    if (!this.active) return;
    if (e.button === 0) {
      this.mouseLeft = true;
      this.clicks++;
    }
    if (e.button === 2) this.mouseRight = true;
  };

  private mouseUp = (e: MouseEvent) => {
    if (e.button === 0) this.mouseLeft = false;
    if (e.button === 2) this.mouseRight = false;
  };

  private mouseMove = (e: MouseEvent) => {
    if (!this.locked && !(this.free && (e.buttons & 4))) return; // test mode: look while the middle button is held
    this.dx += e.movementX;
    this.dy += e.movementY;
  };

  private onWheel = (e: WheelEvent) => {
    if (this.active) this.wheel += Math.sign(e.deltaY);
  };

  private lockChange = () => {
    this.locked = document.pointerLockElement === this.el;
    if (!this.locked) this.blur();
    this.onLockChange(this.locked);
  };
}
