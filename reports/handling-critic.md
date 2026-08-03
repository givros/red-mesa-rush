# Red Mesa Rush — motion and handling critic

Status: **fail for final-release handling QA**. The vehicle model and surface tuning are functional and measurably differentiated, but two P1 defects remain: the chase camera can lose the entire world during a jump, and an AI that misses a gate while still moving forward does not enter recovery. There are no P0 crashes or unusable-control failures in the paths exercised.

## Test scope and evidence

- Browser: current local debug build, Chrome via Playwright CLI, desktop only. Interactive probes used 1280×720; the shipped capture set used 1728×1117 CSS pixels at deviceScaleFactor 2.
- Fixed simulation: custom four-wheel arcade model at 1/60 s, four bodies and normally 16 grounded wheel contacts. A jump changed the aggregate to 12 contacts (the player had all four wheels airborne), then returned to 16.
- Acceleration on forced hard gravel was progressive: 19.1, 42.9, 65.0, 90.2, and 114.1 km/h at roughly 1.27, 2.32, 3.25, 4.30, and 5.35 seconds of full throttle.
- Braking from 60 km/h reached about 1 km/h in 2.67 seconds without a direction snap. Reverse then built progressively, reaching 41.7 km/h after 6.4 seconds of sustained reverse.
- Surface behavior is real, not a HUD-only change. After 4.3 seconds of full throttle from rest: rock 92.6, gravel 91.0, sand 69.2, mud 41.7, water 23.4 km/h. Coasting from 80 km/h for about 3.9 seconds left gravel at 80.2 km/h on the downhill start, while water fell to 53.5 km/h.
- The authored river transition was coherent under autopilot: the player entered at 57.0 km/h on rock, changed to water at 45.5 km/h, and settled to 42.1 km/h after 3.7 seconds. Mud, sand, quarry rock, and ridge probes remained stable and did not report wrong-way state.
- A 30-second bunched-field drive produced monotonic progress for all four vehicles, a player overtake from 3rd to 2nd, and the first checkpoint at 14.1 seconds. No overlap explosion or spontaneous spin was observed.
- Pause froze race time, resume continued it, forced finish produced four ordered rows, restart hid results and reset the player to 0.25% progress at near-zero speed. Best time was written to local storage.
- Visual motion evidence inspected: `artifacts/captures/sequences/tabletop-00.png` through `tabletop-05.png`, `09-ravine-jump.png`, `11-final-sprint.png`, and `output/playwright/handling-collision.png`.

## Prioritized defects

### P1 — chase camera loses the subject and ground during a jump

Reproduction: inspect the latest tabletop sequence. `tabletop-00.png` shows the car and road at race time 16.367; `tabletop-01.png` at 17.900 is entirely pale sky behind the HUD; `tabletop-02.png` shows the world again. The player therefore loses the car, horizon, road, and landing reference during the event that most needs stable framing. `11-final-sprint.png` also collapses into a steep, mostly orange top-down view even though metadata reports lateral offset 0.20 m and heading alignment 0.973, so this is camera behavior rather than the car leaving the route.

Likely owner: `src/camera/ChaseCamera.ts:57-58` springs camera position and look target independently. The airborne target is higher (`:137-148`), but there is no minimum camera height relative to the rapidly rising vehicle and no bound on pitch/subject screen position. Terrain line-of-sight repair (`:155`) cannot detect a clear but useless sky-only frame.

Recommended fix: during airborne frames, clamp the camera to stay above/behind the vehicle, couple vertical look and position damping, and bound pitch so ground remains in the lower frame. Add an automated assertion/capture during the apex that verifies non-sky pixel variance around the player and that the player projects inside a safe screen rectangle. Retest the final ridge separately.

### P1 — advancing AI never recovers after missing an ordered gate

Reproduction: start the race, synchronize the player to the river, then use the existing bunched-opponent hook, which relocates the three AI racers without synchronizing their checkpoint trackers. This is a deterministic proxy for an AI being pushed outside a gate and continuing forward. Over 8.62 seconds, aggressive progressed 46.84%→48.52%, clean 46.74%→48.33%, and erratic 46.51%→48.05% at roughly 39–43 km/h. None returned to the missed gate despite personality recovery delays of 3.4–4.8 seconds.

Root cause: `src/ai/AIController.ts:245-250` handles `meaningfulProgress` before `vehicle.wrongWay`. An invalid AI that keeps advancing continually clears/decreases `stuckTime`, so `recoveryPulse` at `:257` is never reached. `AIRacer` only applies the ordered-gate recovery when that pulse exists.

Recommended fix: give an outstanding `recoveryRouteDistance` or invalid-direction state priority over forward progress. After a short grace period, make the AI turn back or recover directly to eight metres before the missed gate. Add one deterministic test per personality: miss a gate while moving, recover, pass that gate in order, and physically finish.

### P1 — results can conceal unfinished AI with estimated force-finishes

`src/game/Game.ts:158` starts an eight-second timer when the player finishes. `src/race/RaceManager.ts:314-322` then assigns every remaining AI an estimated finish time through `forceFinish`, without a physical gate crossing. This can hide the recovery failure above and does not prove the acceptance requirement that all three AI racers can complete the stage.

Recommended fix: keep trailing AI simulating through the finish, or mark a genuinely unrecoverable car DNF instead of manufacturing a time. If a safety timeout is necessary, make it a long exceptional fallback, expose it in diagnostics/results, and keep it out of normal placement validation.

### P2 — hard-impact feedback obscures the driving decision and the debug hook misrepresents impact response

`output/playwright/handling-collision.png` shows the player and central road covered by a dense stack of large dust puffs. In the same probe the synthetic collision changed speed from 80.0 to 80.8 km/h after 0.18 seconds because the hook adds a lateral impulse but no longitudinal loss. The production effect uses a comparable burst strength (`src/game/Game.ts:351`, `src/fx/VehicleEffects.ts:140-142`), so the readability issue is not limited to the hook.

Recommended fix: reduce hard-impact particle count/size, emit behind and below the car, preserve a clear silhouette corridor, and make the debug hook exercise the same deceleration/audio/flash path as a real collision. A strong impact should read mechanically before it reads cosmetically.

### P2 — bunched-opponent captures do not synchronize AI race progress

The player teleport now calls the race-only synchronization helper, but `bunchOpponents()` resets AI transforms without doing the same. That makes capture HUD gaps/standings and AI recovery behavior differ from the intended scenario. Synchronize each AI record in the capture-only hook after resetting it; do not weaken normal checkpoint validation.

## What passes

- Throttle, braking, reverse, steering, and handbrake inputs are responsive. At 80 km/h, 1.85 seconds of throttle-plus-steer reached 106.6 km/h; adding handbrake scrubbed speed to 65.9 km/h while keeping a controlled lateral path rather than causing an instant spin.
- All five surface presets materially change acceleration/grip/drag. Water produces the strongest drag; mud and sand are clearly slower than gravel/rock.
- Four-wheel contact, airborne state, and landing recovery are simulation-driven. The ravine capture shows a readable airborne silhouette and wheel extension.
- Vehicle tuning and AI targets are distinct. The aggressive vehicle generally led the early descent; clean and erratic cars ran visibly different speed traces without teleport rubber-banding.
- Pause/resume, finish/results, restart, wrong-way clearing on valid debug synchronization, and persistent best time work in the exercised paths.

## Remaining evidence gaps

- The public diagnostic object does not expose yaw, body roll, wheel compression, slip, landing force, damage, or per-vehicle contact counts. That prevents objective automated proof of handbrake rotation, suspension timing, landing compression, and collision damage even though those values exist internally.
- No uninterrupted 4–6 minute physical finish by all four vehicles was observed in this critic pass. The 30-second pack run validates early racing only; the force-finish path prevents it from serving as proof of AI completion.
- Audio was muted for deterministic browser tests, so collision/landing/surface sound timing was not judged here.

## Skill/reference ledger

- Playwright CLI skill: used; `npx` prerequisite passed, browser opened at the running local debug URL, snapshots/console and interaction probes executed.
- Three.js debug profiler: used with `debug-profile-checklists.md` and `scene-debugging.md` for fixed-step, camera, collision, and diagnostics review.
- Three.js QA release: used with `qa-release-checklists.md`, `visual-verification.md`, and `playtest-qa.md`; mobile checks were intentionally skipped because this project is desktop-only.
