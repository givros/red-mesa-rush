# Red Mesa Rush — Architecture

The playable loop is: steer a four-wheel-drive racer down a point-to-point desert stage, beat three terrain-aware opponents through every checkpoint, finish, compare splits, and restart for a cleaner line.

The simulation runs at a deterministic 60 Hz. Input intents feed vehicle physics; vehicle and AI state feed race progression; effects, audio, camera, and UI consume the resulting public state; rendering runs last. The visual mesh never owns physics truth.

## Shared contracts

`src/types/contracts.ts` defines `TerrainSampler`, `VehicleState`, `RaceProgress`, `QualitySettings`, and the deterministic debug API. Subsystems communicate through those contracts and `EventBus` events.

## Ownership

- `core/`: loop, input, events, quality, deterministic random streams.
- `world/`: route, eroded height field, surface data, terrain mesh, water, props.
- `vehicles/`: four-contact arcade physics and four procedural vehicle silhouettes.
- `ai/` and `race/`: racing lines, personalities, checkpoints, position, results.
- `rendering/`: toon ramps, outline helpers, edge/color post-process, sky.
- `camera/`: chase and cinematic framing.
- `fx/` and `audio/`: pooled interaction feedback and synthesized Web Audio.
- `ui/`: title, HUD, pause, settings, results, and route profile.
- `testing/`: deterministic browser controls, telemetry, captures, benchmark.

## Update order

`input → fixed vehicle physics/AI → collisions → race state → VFX/audio → camera → UI → render`

The course, tests, AI, and captures all use seed `0x4D455341` (`MESA`). Debug controls are only available with `?debug=1`, `?capture=1`, or during automated tests.
