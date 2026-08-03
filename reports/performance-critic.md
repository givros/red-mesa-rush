# Performance and Release Critic

Date: 2026-08-03

## Verdict

Performance acceptance is **not demonstrated yet**. The recorded 1.54 fps result is a real failure of the current automated environment, but it was produced by headless Chromium using SwiftShader on a development server. It cannot be used to conclude that an M5 Pro will either pass or fail. The strongest game-side risk is the full-Retina three-pass NPR renderer; the four-vehicle simulation is comparatively light in an isolated CPU check.

## Evidence reviewed

- Existing 60.25 s Retina artifact (`1728 x 1117` CSS pixels, DPR 2, high preset): 93 frames, 1.54 average fps, 650.0 ms median, 733.3 ms p95, and every measured frame above 50 ms.
- End-of-run aggregate renderer diagnostics: 564 calls, 133,786 triangles, 130 geometries, and 44 textures. These are accumulated across the beauty/shadow, normal, and final passes; they are not unique scene triangle counts.
- The preset was still `high` after the full benchmark, with a `3456 x 2234` drawing buffer, 2048 shadow map, and full-resolution post-processing.
- A short independent diagnostic identified the renderer as `ANGLE ... SwiftShader Device (Subzero)` and produced the following directional samples. These are useful only for relative cost on this host, not as target-hardware scores.

| Viewport | Preset | Frames sampled | Average fps | Median frame |
| --- | --- | ---: | ---: | ---: |
| 1440 x 900, DPR 1 | High | 21 | 5.04 | 199.9 ms |
| 1440 x 900, DPR 1 | Low | 26 | 6.27 | 150.1 ms |
| 1728 x 1117, DPR 2 | High | 5 | 1.21 | 816.7 ms |
| 1728 x 1117, DPR 2 | Low | 23 | 5.61 | 183.3 ms |

- An isolated browser CPU microbenchmark of 600 fixed ticks with all four physical vehicles, all three AI controllers, pair collisions, and the full 111-obstacle collider list took 621.7 ms total, or about 1.04 ms per 60 Hz tick on this host. This is encouraging and strongly suggests that SwiftShader rasterization, not the base simulation, dominates the recorded full-game result.
- Isolated terrain query timings on the same host were approximately 0.031 ms per centerline height query, 0.117 ms per normal query, 0.014 ms per hinted track projection, and 0.00082 ms per spatial obstacle query. These are microbenchmarks, not end-to-end frame timings.
- Current production bundle: 753,645 bytes raw JavaScript, 196,347 bytes gzip, and 161,779 bytes Brotli. The generated source map is 3,354,780 bytes but is not fetched during normal runtime.

## Prioritized findings

### P0 - The benchmark cannot certify the requested M5 Pro target

`playwright.config.ts` starts `npm run dev`, while the observed browser uses SwiftShader rather than hardware acceleration. The report does not record browser version, GPU adapter, build hash, production/development mode, or whether audio was active. The benchmark opens a muted debug path and starts the race through the debug API, so the Web Audio graph is never unlocked and is excluded from the nominal "full-load" run.

The test computes all four acceptance booleans, but only asserts that frame count is greater than 1200. A 30 fps run could therefore exit successfully while still reporting `averageFps58: SHORTFALL`, `medianBelow16_7: SHORTFALL`, and `p95Below20: SHORTFALL`.

Required release action:

1. Build and serve the production bundle, then run the same 60-second route on a physical M5 Pro with hardware-accelerated Chromium (and Safari too if Safari is a supported target).
2. Record browser/version, unmasked GPU renderer, build hash, actual drawing-buffer size, actual DPR, quality preset, post target size, and whether audio was unlocked.
3. Assert every acceptance boolean, not only a loose minimum frame count.
4. Run at least three repetitions after shader warmup and report the worst p95 and maximum frame, not only one sample.

### P1 - Full-Retina high quality is a substantial fill-rate and bandwidth workload

At DPR 2 the game renders 7,720,704 pixels. The NPR pipeline performs a beauty pass, a packed-normal pass, and a fused full-screen edge/atmosphere/color-grade pass. The final shader makes 15 color/depth/normal texture reads per output pixel, or about 115.8 million texture-fetch instructions per frame at the benchmark resolution. The two off-screen targets require roughly 103-118 MiB just for their color/depth attachments, before the 2048 shadow map and default framebuffer are counted.

Triangles are moderate, and world instancing is good. Draw submission is less comfortable: the measured 564 aggregate calls are driven partly by four vehicles built from many small meshes plus inverted-hull outline shells, then repeated in the normal/shadow paths. The short SwiftShader sample improving from 1.21 to 5.61 fps when switched from high to low at the Retina viewport is strong evidence that pixel ratio/post target size is the principal lever on this host.

Recommended order if the physical M5 Pro misses target:

1. Start at DPR 1.5/medium post scale and promote to full Retina only after sustained headroom, rather than assuming high on first frame.
2. Run normal/edge at half or three-quarter resolution on medium/low, or disable the normal pass on low and retain depth/color edges.
3. Merge static vehicle pieces by material and keep inverted-hull geometry only on silhouette-critical body masses; preserve world instancing.
4. Re-measure the same route after each change. Do not reduce terrain geometry first: current aggregate triangle count is not the leading signal.

### P1 - Adaptive quality reacts too late and its telemetry is misleading under severe slowdown

`QualityManager` waits for 180 slow **rendered frames** before one downgrade. At the recorded 1.5 fps that is roughly two minutes, which is why the 60-second artifact remained on high throughout. A second downgrade would take another 180 slow frames. The `terrainLOD` and `foliageDensity` preset fields are not consumed anywhere outside their declarations, so those advertised quality reductions currently do nothing; every preset also leaves the three-pass edge pipeline enabled.

`GameLoop` clamps frame delta to 100 ms before passing it to both `FrameMonitor` and adaptive quality. As a result, internal diagnostics cannot report less than about 10 fps even when page-level rAF is near 1.5 fps. `canvas.dpr` likewise reports the preset cap, not the actual drawing-buffer/CSS ratio; in a DPR 1 context the high preset reported `dpr: 2` while the buffer correctly remained 1440 x 900.

Recommended action:

- Drive adaptation with raw elapsed wall time and time-based hysteresis, while continuing to clamp only the simulation delta.
- Add an emergency downgrade for repeated frames above 50-100 ms, then allow a slow promotion only after sustained headroom.
- Publish actual DPR, post target dimensions, pass count, adapter name, and unclamped rAF metrics in diagnostics.
- Either wire terrain/foliage settings to real visibility/LOD controls or remove them so the preset report is honest.

### P2 - Simulation cost is controlled, but there are clear scaling hot spots

The 60 Hz fixed step, six-step cap, reusable vectors/typed arrays, pooled particles, and distance-throttled AI decisions are sound. The isolated four-car result of about 1.04 ms per tick leaves reasonable CPU budget on this host. Under a severe render stall, however, the loop discards accumulated time after six steps; the 60-second artifact advanced only 9.85 seconds of race time. This avoids a spiral of death but makes gameplay run in slow motion below roughly 10 fps.

Each vehicle tick still performs several procedural route projections: one terrain normal (implemented through four height projections), four wheel heights, surface checks, chassis/recovery heights, and progress projection. Camera line-of-sight can add up to 15 more height projections per tick. All four vehicles also scan the complete 111-collider adapter array even though the world already exposes a very cheap spatial obstacle query.

These are not the present bottleneck, but they are the first CPU items to revisit if content grows or a target trace shows main-thread pressure: fuse terrain sampling where possible, pass route-distance hints consistently, cache camera visibility samples, and use a collider broadphase compatible with the existing world grid.

### P2 - Allocation and upload pressure is modest but not zero

The physics/AI hot path is largely allocation-free. Remaining recurring work includes a new mapped diagnostics object at about 10 Hz, UI strings plus `slice()` at about 15 Hz, and an `Array.from(...).sort(...)` of up to 600 frame samples every 30 rendered frames. Particle data is pooled, but all four particle attributes for all 420 slots are marked dirty each update even when many entries are inactive and color has not changed. Impact/landing audio creates short-lived nodes and noise buffers, which the muted debug benchmark does not exercise.

None of these should be optimized speculatively ahead of the Retina render path. On target hardware, inspect GC/long-task traces and audio-active p95 before changing them.

### P3 - Bundle, geometry, texture, and cleanup posture are acceptable

- The approximately 196 KiB gzip JavaScript payload is reasonable for a self-contained Three.js game with no external asset downloads. Code splitting is not a release priority here.
- 116-130 live geometries and 41-46 textures in observed scenes are moderate; render-target dimensions matter more than texture count.
- World props are substantially instanced, effects are pooled, and major owned render targets, geometries, materials, UI listeners, audio context, and renderer resources have explicit disposal paths.
- Shipping a 3.35 MiB source map is an operational choice, not a runtime frame-time issue. Exclude it from public output if source disclosure or transfer size matters.

## M5 Pro uncertainty

No M5 Pro result was available. SwiftShader is a CPU software rasterizer and is not a proxy for Apple GPU throughput, so the 1.54 fps number must not be scaled or extrapolated to the target. The isolated simulation result is promising, and the scene's triangle/texture counts are not alarming, but the full-Retina post-processing workload and draw-call count are high enough that a 58 fps claim would be speculation until measured on the named hardware. Current release status should therefore be **performance unverified**, not "failed on M5 Pro" and not "expected to pass."

## Release gate to close

- Production preview, physical M5 Pro, hardware renderer confirmed.
- 1728 x 1117 CSS, actual DPR 2, high preset, audio unlocked, representative four-car route.
- At least 10 s warmup plus three 60 s runs.
- Average at least 58 fps; median below 16.7 ms; p95 below 20 ms; no frame above 50 ms after warmup.
- Same run repeated at medium to demonstrate a reliable fallback.
- Acceptance booleans asserted in the test and environment metadata written into the artifact.

## Profiler reference ledger

| Reference | Used | Notes |
| --- | --- | --- |
| `references/debug-profile-checklists.md` | Yes | Baseline, ownership, build mode, renderer diagnostics, fixed-step, and residual-risk audit. |
| `references/checklists/performance-profile.md` | Yes | FPS/frame time, calls/triangles/resources, shaders/post, allocations, bundle, disposal, and re-measure checklist. |
| Scene-debugging checklist | No | No blank-canvas or runtime scene failure was part of this independent performance task. |
| Mobile-input checklist | No | Desktop-only scope. |
