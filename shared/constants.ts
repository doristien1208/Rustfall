/** Shown on the entry screen and in /healthz; bump it with package.json for each release. */
export const VERSION = '1.1.2';

/** The test machine runs this game on 3200 (confirmed by the user, 2026-10-28). */
export const DEFAULT_PORT = 3200;

/** Simulation rate: the server steps the world 60 times a second, clients predict at the same rate. */
export const TICK_HZ = 60;
export const TICK_MS = 1000 / TICK_HZ;
export const DT = 1 / TICK_HZ;
/** A snapshot goes out every SNAP_EVERY ticks (30 Hz). */
export const SNAP_EVERY = 2;

export const MAX_PLAYERS = 4;
/** Seconds of warning in the room before a Game Hub maintenance closes it (企劃 三). */
export const MAINT_COUNTDOWN = 60;
/** Spectators (觀戰) at once; they take no player place (企劃 三, 2026-11-02). */
export const MAX_WATCHERS = 8;
export const NAME_MIN = 2;
export const NAME_MAX = 12;

/**
 * Game rules (企劃 三、四、七). Values the plan marks 暫定 live here so play-testing can tune them in one
 * place. Lengths in metres, times in seconds, speeds in m/s, angles in degrees.
 */
export const RULES = {
  /** Players' health (150 since the user's request, 2026-10-31; computer enemies have `bots.hp`). */
  hp: 150,
  respawnDelay: 6,
  disconnectGrace: 10,
  drop: {
    height: 60,
    duration: 3,
    landingShield: 1,
  },
  move: {
    radius: 0.35,
    standHeight: 1.8,
    crouchHeight: 1.2,
    standEye: 1.62,
    crouchEye: 1.05,
    walk: 4.5,
    sprint: 6.5,
    crouch: 2.2,
    scoped: 2.0,
    ladder: 2.5,
    gravity: 20,
    jumpSpeed: 6.3, // apex about 1 m
    groundAccel: 50,
    airAccel: 8,
    step: 0.4,
    /** Highest ledge (above the feet) a jump can pull the player onto. */
    mantleReach: 2.0,
    mantleTime: 0.45,
  },
  /** Score per hit by zone, and for kills (企劃 四). */
  score: {
    hit: { head: 20, torso: 10, arm: 5, leg: 6 },
    killPlayer: 100,
    killBot: 50,
    headshotBonus: 50,
  },
  zoneMultiplier: { head: 2.0, torso: 1.0, arm: 0.65, leg: 0.75 },
  weapons: {
    pistol: {
      name: '手槍',
      // 26 since 2026-11-13 (was 22: five body hits on a computer enemy, seven on a player, felt too weak;
      // now four and six, head shots two and three)
      damage: 26,
      falloffStart: 10,
      falloffEnd: 40,
      falloffMin: 0.6,
      interval: 0.18,
      magazine: 12,
      reload: 1.6,
      /** Spread (half-angle) at rest, and what moving, sprinting, jumping and firing add. */
      spread: 0.6,
      spreadMove: 2.0,
      spreadSprint: 5.4,
      spreadAir: 4.0,
      spreadPerShot: 0.6,
      spreadRecovery: 3.0, // degrees per second
      crouchFactor: 0.6,
      /**
       * Hand drift, degrees: the aim wanders slowly by up to this much standing (×1.6 moving, ×0.6
       * crouched); the crosshair and the gun show it, the view does not move (the user asked for the
       * pistol to be less steady, 2026-10-29).
       */
      sway: 0.8,
      swayMove: 1.6,
    },
    sniper: {
      name: '狙擊槍',
      damage: 85,
      interval: 1.3,
      magazine: 5,
      reload: 3.0,
      muzzleSpeed: 550,
      gravity: 9.8,
      zoom: 4,
      /** Unscoped shots stray up to this many degrees (企劃 四: a sticker on the screen does not help). */
      hipSpread: 8,
      /** Firing while sprinting is allowed (the user's decision, 2026-10-29), but wild. */
      sprintSpread: 12,
      scopedSpread: 0.05,
      /** Scope sway amplitude in degrees; holding breath (Shift) steadies it for a while. */
      sway: 0.35,
      breath: 2,
      maxRange: 600,
    },
  },
  /**
   * Explosives (企劃 七): three hits of any gun set one off; damage falls from `centre` to `edge`
   * across the radius, a wall in between lets 25 % through; the fire left behind burns for 8 s.
   */
  blast: {
    barrel: { radius: 6, centre: 120, edge: 10, fire: 3 },
    gas: { radius: 5, centre: 110, edge: 10, fire: 2 },
    tank: { radius: 10, centre: 150, edge: 15, fire: 6 },
  },
  blastHits: 3,
  blastThroughWall: 0.25,
  /** A chain reaction waits this long, so it reads as one blast after another. */
  chainDelay: 0.15,
  burn: { seconds: 8, perSecond: 10 },
  /** Light props within this distance of a blast are thrown. */
  blastPush: 8,
  /**
   * Carried items (企劃 七): this many slots of health packs and shields. Q uses the selected one;
   * Q held with the mouse wheel turned picks the slot (the user's request, 2026-10-30).
   */
  slots: 2,
  /** Health packs: used in 1 s (slowed, no firing) for 15 HP; picked up within `reach` m. */
  pack: { use: 1, heal: 15, reach: 1.8, openCabinet: 0.6 },
  /** A shield, switched on from a slot: it stops the next `hits` bullets (not blasts or fire). */
  shield: { hits: 5 },
  /**
   * A bulletproof vest: worn when picked up, `hp` more health (healed at once too); it falls where its
   * wearer dies. Only 20, so a sniper head shot (170) still kills a player wearing one (the user's
   * decision, 2026-10-31).
   */
  vest: { hp: 20 },
  /** A shield or vest spot on the map fills again this long after it is emptied. */
  gearRespawn: 90,
  /**
   * Supply drops: a crate falls on one of the fixed drop points `first` s after the room opens, then
   * `every` s after the last one was opened, or sooner when fewer than half the map's health packs are
   * left lying about (one crate at a time). It shows on the minimap for the `fall` s it takes to come
   * down from `height` m, holds `packs` health packs and a shield or a vest, and holding the interact
   * key for `open` s opens it and spills them round it. One nobody opens within `expire` s of landing
   * goes, and a new one falls on another drop point. The times are 暫定 (the user's request, 2026-11-02:
   * the old rule, packs running short only, almost never came true).
   */
  supply: { fall: 10, height: 80, packs: [2, 4], open: 1, first: 120, every: 180, expire: 120 },
  /** Computer enemies (企劃 五). */
  bots: {
    /** Their health (players have RULES.hp). */
    hp: 100,
    count: 10,
    respawn: 10,
    /** Respawn at least this far from every player, out of their sight. */
    spawnAway: 40,
    name: '電腦敵人',
    sight: { fov: 110, range: 120 },
    /** Seconds of looking before a glimpse is confirmed: near and moving fast, far or still slow. */
    confirm: { near: 0.4, far: 1.5, crouch: 1.4, still: 1.2 },
    hearing: { pistol: 80, sniper: 150, sprint: 15, walk: 6 },
    memory: 10,
    searchFor: 8,
    reaction: [0.5, 0.9],
    /** Aim error: normal, sd = base + per (m/s of the target's sideways speed) degrees; shrinks per shot. */
    aim: { base: 2.5, perSpeed: 0.4, shrink: 0.85, min: 1.2, resetMove: 3 },
    /** Through the scope the base error is this fraction of the above (a rested rifle). */
    scopedAim: 0.5,
    /** Use the sniper beyond this distance, the pistol within. */
    sniperFrom: 30,
    scopeBeforeFire: 1.2,
    /** Sniper distance estimate error, a fraction either way. */
    rangeError: 0.15,
    /** Peek from cover for this long, then hide for that long. */
    peek: [1.5, 3],
    hide: [1, 2],
    retreatBelow: 30,
    /** Chance per peek of shooting an explosive within `explosiveNear` m of the player instead. */
    shootExplosive: 0.2,
    explosiveNear: 3,
    /** Seconds between pistol shots (they do not fire at the weapon's full rate). */
    pistolPace: [0.25, 0.45],
    turnRate: 6, // radians per second
    /** How many patrol and respawn in each zone (the zones' shares of the map). */
    home: { city: 4, yard: 2, factory: 4 },
    /**
     * Sharing the players out: at most `max` go after one player (at least `min`, else the bots shared
     * evenly), heard or seen; only one within `contact` m of them, or shot by them, joins in over that.
     * A shot sends the nearest `perNoise` free ones to look; none walks more than `leash` m out of its
     * zone unless it sees whom it fights. Whom to fight: metres away plus `crowd` m for each other bot
     * already on them, less `stick` m for the one it fights; whoever shot it in the last `hitMemory` s
     * comes first, and one shot from elsewhere mid-fight looks that way for `turnFor` s.
     */
    hunt: { min: 3, max: 5, contact: 30, perNoise: 2, leash: 60, crowd: 15, stick: 10, hitMemory: 3, turnFor: 1.5 },
  },
  /** Server rewinds targets by at most this much when checking a shot (企劃 二). */
  maxRewind: 0.2,
} as const;

export type WeaponId = keyof typeof RULES.weapons;
export const WEAPONS: readonly WeaponId[] = ['pistol', 'sniper'];
export type Zone = keyof typeof RULES.zoneMultiplier;
