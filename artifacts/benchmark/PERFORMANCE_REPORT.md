# Performance Benchmark

- Viewport: 1728 x 1117 CSS pixels
- Browser device scale factor: 2
- Actual canvas: 1728 x 1117 (1x internal DPR)
- Final adaptive preset: low
- NPR target: 1209 x 781, 3 passes
- Audio: active after a user gesture
- WebGL vendor: Google Inc. (Google)
- WebGL renderer: ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)
- Certification: unavailable-software-renderer
- Duration: 60.05 s
- Frames: 370
- Average: 6.16 fps
- Median frame: 150.10 ms
- p95 frame: 200.00 ms
- Maximum frame: 466.60 ms
- Frames above 50 ms after warmup: 370

## Acceptance

- averageFps58: SHORTFALL
- medianBelow16_7: SHORTFALL
- p95Below20: SHORTFALL
- noFrameAbove50: SHORTFALL

## Honest status

Apple M5 Pro acceptance cannot be certified because Chromium used a software WebGL renderer. Measured software-rendering shortfalls: averageFps58, medianBelow16_7, p95Below20, noFrameAbove50.
