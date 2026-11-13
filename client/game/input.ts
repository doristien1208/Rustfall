// Keyboard and mouse for the first-person view. Keys are read by KeyboardEvent.code (their place on
// the keyboard), so the layout and an IME do not matter. Every action can be rebound in the pause menu;
// bindings are kept in this browser. The mouse buttons are fixed: left fires, right holds the scope
// (watching: left and right step through the players).

export const DEFAULT_KEYS = {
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
  /** Tapped: use the selected item; held with the mouse wheel turned: pick the slot. */
  use: 'KeyQ',
  /** Pick up an item (held: open its cabinet or the supply crate). */
  interact: 'KeyE',
  rank: 'Tab',
  /** Watching (觀戰): a player's view or the free camera, and the whole map. */
  watchView: 'KeyV',
  watchMap: 'KeyM',
  /** Watching: the mouse pointer locked into the game (hidden) or free. */
  watchCursor: 'KeyF',
} as const;

export type Action = keyof typeof DEFAULT_KEYS;

export const ACTION_LABELS: Record<Action, string> = {
  forward: '前進',
  back: '後退',
  left: '左移',
  right: '右移',
  jump: '跳／攀上',
  crouch: '蹲',
  sprint: '衝刺（開鏡時屏息）',
  reload: '換彈',
  pistol: '手槍',
  sniper: '狙擊槍',
  use: '使用道具（按住＋滾輪：換道具）',
  interact: '拿道具／開櫃／開補給箱',
  rank: '排名（按住）',
  watchView: '觀戰：玩家視角／上帝模式',
  watchMap: '觀戰：全圖',
  watchCursor: '觀戰：鎖定／釋放滑鼠',
};

const STORE = 'rustfall.keys';
/** Esc opens the menu; the others are the browser's or the system's. */
export const RESERVED = /^(Escape|F\d{1,2}|Meta(Left|Right)|OS(Left|Right)|ContextMenu|CapsLock)$/;

function loadKeys(): Record<Action, string> {
  const keys: Record<Action, string> = { ...DEFAULT_KEYS };
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Partial<Record<Action, unknown>>;
    const used = new Set<string>();
    for (const a of Object.keys(DEFAULT_KEYS) as Action[]) {
      const k = raw[a];
      // a saved key is taken only if it is a plain string, not reserved and not used twice
      if (typeof k === 'string' && /^[A-Za-z0-9]+$/.test(k) && !RESERVED.test(k) && !used.has(k)) keys[a] = k;
      used.add(keys[a]);
    }
    // a clash left over (a default taken by a saved key): back to the defaults
    if (new Set(Object.values(keys)).size !== Object.keys(keys).length) return { ...DEFAULT_KEYS };
  } catch {
    // nothing saved, or a private window
  }
  return keys;
}

/** The live bindings: everything reads them through here, so a change takes effect at once. */
export const KEYS: Record<Action, string> = loadKeys();

/** Binds an action to a key; the action that had that key takes this action's old one. */
export function bindKey(action: Action, code: string): void {
  const other = (Object.keys(KEYS) as Action[]).find((a) => a !== action && KEYS[a] === code);
  if (other) KEYS[other] = KEYS[action];
  KEYS[action] = code;
  saveKeys();
}

export function resetKeys(): void {
  Object.assign(KEYS, DEFAULT_KEYS);
  saveKeys();
}

function saveKeys(): void {
  try {
    localStorage.setItem(STORE, JSON.stringify(KEYS));
  } catch {
    // private window: for this visit only
  }
}

const NAMES: Record<string, string> = { Space: '空白鍵', ShiftLeft: 'Shift', ShiftRight: '右 Shift', ControlLeft: 'Ctrl', ControlRight: '右 Ctrl', AltLeft: 'Alt', AltRight: '右 Alt', Tab: 'Tab', Enter: 'Enter', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };

export function keyLabel(code: string): string {
  if (NAMES[code]) return NAMES[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (code.startsWith('Numpad')) return `數字鍵 ${code.slice(6)}`;
  return code;
}

export class Input {
  readonly down = new Set<string>();
  /** Keys pressed since the last `takePressed`, and released since the last `takeReleased` (edge-triggered actions). */
  private pressed = new Set<string>();
  private released = new Set<string>();
  mouseLeft = false;
  mouseRight = false;
  private clicks = 0;
  private rightClicks = 0;
  private wheel = 0;
  dx = 0;
  dy = 0;
  locked = false;
  onLockChange: (locked: boolean) => void = () => {};

  /** Mouse buttons (MouseEvent.buttons bits) that turn the view while held in `free` mode: the middle one. */
  lookButtons = 4;

  /**
   * `free`: controls work without pointer lock and the mouse looks while a button is held. For
   * testing in embedded previews that refuse pointer lock (`?free` in the URL), and for spectators
   * who want the pointer free for other windows (they turn it on and off while watching).
   */
  constructor(
    private readonly el: HTMLElement,
    public free = false,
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

  takeReleased(code: string): boolean {
    return this.released.delete(code);
  }

  takeClicks(): number {
    const c = this.clicks;
    this.clicks = 0;
    return c;
  }

  takeRightClicks(): number {
    const c = this.rightClicks;
    this.rightClicks = 0;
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
    if (this.down.has(e.code)) this.released.add(e.code);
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
    if (e.button === 2) {
      this.mouseRight = true;
      this.rightClicks++;
    }
  };

  private mouseUp = (e: MouseEvent) => {
    if (e.button === 0) this.mouseLeft = false;
    if (e.button === 2) this.mouseRight = false;
  };

  private mouseMove = (e: MouseEvent) => {
    // free mode: look while a button is held over the game (not while dragging a slider in the menu)
    if (!this.locked && !(this.free && e.buttons & this.lookButtons && e.target === this.el)) return;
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
