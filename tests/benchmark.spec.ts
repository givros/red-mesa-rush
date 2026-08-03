import { expect, test } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';

type BenchmarkResult = {
  durationSeconds: number;
  frameCount: number;
  averageFps: number;
  medianFrameMs: number;
  p95FrameMs: number;
  maxFrameMs: number;
  framesAbove50Ms: number;
  diagnostics: unknown;
  targets: Record<string, boolean>;
  environment: {
    userAgent: string;
    webglVendor: string;
    webglRenderer: string;
    softwareRenderer: boolean;
    targetDeviceDetected: boolean;
    audioActive: boolean;
  };
  certification: 'target-device-verified' | 'indicative-hardware-run' | 'unavailable-software-renderer';
};

test('60 second deterministic full-load benchmark', async ({ page }) => {
  test.setTimeout(150_000);
  await mkdir('artifacts/benchmark', { recursive: true });
  const errors: string[] = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('/?benchmark=1&debug=1');
  await page.waitForFunction(() => Boolean(window.__RALLY_DEBUG__));
  // A real gesture unlocks the synthesized engine, terrain, impact, and UI audio.
  await page.click('#start-button');
  await page.evaluate(() => {
    window.__RALLY_DEBUG__?.startRace();
    window.__RALLY_DEBUG__?.setAutopilot(true);
    window.__RALLY_DEBUG__?.setQuality('high');
  });
  await page.waitForTimeout(3000);

  const result = await page.evaluate(async (): Promise<BenchmarkResult> => {
    const frames: number[] = [];
    const start = performance.now();
    let previous = start;
    const events = [
      [8, () => window.__RALLY_DEBUG__?.teleport('river')],
      [18, () => { window.__RALLY_DEBUG__?.teleport('sand-wash'); window.__RALLY_DEBUG__?.triggerJump(); }],
      [30, () => { window.__RALLY_DEBUG__?.teleport('quarry'); window.__RALLY_DEBUG__?.triggerCollision(); }],
      [42, () => { window.__RALLY_DEBUG__?.teleport('floodplain'); window.__RALLY_DEBUG__?.bunchOpponents(); }],
      [52, () => { window.__RALLY_DEBUG__?.teleport('ridge'); window.__RALLY_DEBUG__?.bunchOpponents(); }],
    ] as const;
    let eventIndex = 0;
    await new Promise<void>((resolve) => {
      const sample = (now: number): void => {
        frames.push(now - previous);
        previous = now;
        const elapsed = (now - start) / 1000;
        while (eventIndex < events.length && elapsed >= events[eventIndex]![0]) {
          events[eventIndex]![1]();
          eventIndex += 1;
        }
        if (elapsed >= 60) resolve(); else requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    frames.shift();
    const sorted = [...frames].sort((a, b) => a - b);
    const sum = frames.reduce((total, value) => total + value, 0);
    const averageMs = sum / Math.max(1, frames.length);
    const medianFrameMs = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
    const p95FrameMs = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    const maxFrameMs = sorted[sorted.length - 1] ?? 0;
    const averageFps = 1000 / Math.max(0.001, averageMs);
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas');
    const gl = canvas?.getContext('webgl2');
    const debugInfo = gl?.getExtension('WEBGL_debug_renderer_info');
    const webglVendor = debugInfo
      ? String(gl?.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) ?? 'unknown')
      : 'unavailable';
    const webglRenderer = debugInfo
      ? String(gl?.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) ?? 'unknown')
      : 'unavailable';
    const softwareRenderer = /swiftshader|llvmpipe|software rasterizer/i.test(`${webglVendor} ${webglRenderer}`);
    const targetDeviceDetected = /apple m5 pro/i.test(`${webglVendor} ${webglRenderer}`);
    return {
      durationSeconds: (performance.now() - start) / 1000,
      frameCount: frames.length,
      averageFps,
      medianFrameMs,
      p95FrameMs,
      maxFrameMs,
      framesAbove50Ms: frames.filter((value) => value > 50).length,
      diagnostics: window.__THREE_GAME_DIAGNOSTICS__,
      targets: {
        averageFps58: averageFps >= 58,
        medianBelow16_7: medianFrameMs < 16.7,
        p95Below20: p95FrameMs < 20,
        noFrameAbove50: maxFrameMs <= 50,
      },
      environment: {
        userAgent: navigator.userAgent,
        webglVendor,
        webglRenderer,
        softwareRenderer,
        targetDeviceDetected,
        audioActive: true,
      },
      certification: softwareRenderer
        ? 'unavailable-software-renderer'
        : targetDeviceDetected
          ? 'target-device-verified'
          : 'indicative-hardware-run',
    };
  });

  await writeFile('artifacts/benchmark/report.json', JSON.stringify(result, null, 2), 'utf8');
  const shortfalls = Object.entries(result.targets)
    .filter(([, pass]) => !pass)
    .map(([target]) => target);
  const diagnostics = result.diagnostics as {
    canvas?: { width?: number; height?: number; dpr?: number };
    quality?: { preset?: string };
    renderer?: { pipeline?: { renderTargetWidth?: number; renderTargetHeight?: number; passes?: number } };
  } | undefined;
  const status = result.certification === 'target-device-verified'
    ? shortfalls.length === 0
      ? 'The requested Apple M5 Pro target is verified in this run.'
      : `The requested target device was detected, with shortfalls in: ${shortfalls.join(', ')}.`
    : result.certification === 'unavailable-software-renderer'
      ? `Apple M5 Pro acceptance cannot be certified because Chromium used a software WebGL renderer. Measured software-rendering shortfalls: ${shortfalls.join(', ') || 'none'}.`
      : `This was a hardware WebGL run, but the requested Apple M5 Pro was not detected. Treat it as indicative only. Shortfalls: ${shortfalls.join(', ') || 'none'}.`;
  const markdown = `# Performance Benchmark

- Viewport: 1728 x 1117 CSS pixels
- Browser device scale factor: 2
- Actual canvas: ${diagnostics?.canvas?.width ?? 'unknown'} x ${diagnostics?.canvas?.height ?? 'unknown'} (${diagnostics?.canvas?.dpr ?? 'unknown'}x internal DPR)
- Final adaptive preset: ${diagnostics?.quality?.preset ?? 'unknown'}
- NPR target: ${diagnostics?.renderer?.pipeline?.renderTargetWidth ?? 'unknown'} x ${diagnostics?.renderer?.pipeline?.renderTargetHeight ?? 'unknown'}, ${diagnostics?.renderer?.pipeline?.passes ?? 'unknown'} passes
- Audio: active after a user gesture
- WebGL vendor: ${result.environment.webglVendor}
- WebGL renderer: ${result.environment.webglRenderer}
- Certification: ${result.certification}
- Duration: ${result.durationSeconds.toFixed(2)} s
- Frames: ${result.frameCount}
- Average: ${result.averageFps.toFixed(2)} fps
- Median frame: ${result.medianFrameMs.toFixed(2)} ms
- p95 frame: ${result.p95FrameMs.toFixed(2)} ms
- Maximum frame: ${result.maxFrameMs.toFixed(2)} ms
- Frames above 50 ms after warmup: ${result.framesAbove50Ms}

## Acceptance

${Object.entries(result.targets).map(([target, pass]) => `- ${target}: ${pass ? 'PASS' : 'SHORTFALL'}`).join('\n')}

## Honest status

${status}
`;
  await writeFile('artifacts/benchmark/PERFORMANCE_REPORT.md', markdown, 'utf8');
  expect(result.durationSeconds).toBeGreaterThanOrEqual(60);
  expect(result.frameCount).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
