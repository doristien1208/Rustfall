# rustfall

First-person web shooter for colleagues on the office LAN: one drop-in/drop-out room (first player builds the scene, the last one out closes it), up to 4 players plus 10 computer enemies, only a sniper rifle (Battlefield-style ballistics) and a pistol (hitscan), one 240 × 240 m map (abandoned city west, rail yard centre, abandoned factory east, forest strip south), minimap air-drop, four hit zones, live ranking and per-visit records in JSON by name. Planning doc (Claude Doc): https://claude.ai/artifact/THYKbe6cb6xjjgAra5MFka ("rustfall 企劃書") — read it again before each milestone (the user reviews by ticking items and writing under them) and keep it in sync when rules change.

## Status
- M0 (plan, asset list, grey-box map draft) in progress. Next: M1 grey-box battle (server, lobby, room, drop, movement, both guns, hit zones, ranking, records).

## Constraints
- Node.js 24 (`.nvmrc`), like the test machine. The shell's default `node` may be another version: see `CLAUDE.local.md`.
- Client-side rendering: the server simulates and never renders, so the test machine's GPU does not matter. Target: Chrome on Windows and Mac, Intel integrated GPUs at 60 fps (企劃 十一).
- The GitHub repo is private. Test machine details stay in `CLAUDE.local.md` (gitignored) anyway.
- Port 3200 on the test machine; the Game Hub (`../GameHub`) will start and watch the game. Adding it to the hub's live `hub.config.json` changes another project: ask first. First deploy after M2.
- Assets: CC0 (Quaternius under its QAL is also allowed, the repo being private). Ask before every download with file name, source and size, one pack at a time, under 2 GB in total. Every model must have a texture; only base-colour maps are used, the other channels are derived by our build script. No Nexon/EA/Valve/Activision names, art or sounds. The download list with sizes is section 十四 of the doc: download only ticked items, raw files go to `assets-src/` (gitignored), only processed files and `CREDITS.md` are committed. Freesound originals need a login, which Claude must not do: use the public HQ previews unless the user downloads originals.
- UI: no health bar, no text chat, no permanent centre dot (the user sees it as a way to make the game easier); the unscoped sniper has no crosshair.
- Sniping is free (the user's decision, 2026-10-28): no fixed sniper perches; any roof, wagon, container, window or crate a player can reach may be used. Six tall landmarks are climbable lookouts (`LOOKOUTS`, slow and exposed ways up); flat roofs have parapets with openings. The sniper scope is up only while the right mouse button is held. The viewer's click-to-check shows what a spot sees; it is a design aid, not a rule.

## Commands
- `npm run dev` — the grey-box viewer on :5175: click any spot to see the ground it sees (`?view=top|bird`, `?look=<lookout id>`, `?at=x,y,z`, `?eye`, `?clean`)
- `npm test`, `npm run typecheck`, `npm run build`

## Layout
- `assets-src/` (gitignored, raw downloads; see CREDITS.md): `characters/bot-terrorist/` (B, computer enemies: `original/` Sketchfab FBX + textures, `mixamo/` the Mixamo export, `anims/` 12 Mixamo clips on B's own 66-bone skeleton: `hip`, `L_leg`…, rest pose is an A-pose), `characters/player-military1/` (C, players: same layout, standard `mixamorig:` 33-bone skeleton; its clips must be the ones downloaded with C selected), `models/` Poly Haven props, `textures/`, `hdri/`, `weapons/` (`sniper.glb`, `animated_pistol.glb`; `pistol/` is the superseded low-poly OGA pistol), `sounds/`
- `shared/map/geom.ts` shapes (axis-aligned boxes, vertical cylinders) and segment tests; `shared/map/layout.ts` the map (metres, x east, z south, y up, centre at 0, ±120); `shared/map/analysis.ts` sight lines, ground cells, visible share
- `client/main.ts` the M0 viewer (InstancedMesh per geometry, click-to-check sight heat map, standing views)
- `shared/constants.ts` `VERSION`; bump it with `package.json` for each release
