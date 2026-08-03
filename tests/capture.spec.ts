import { expect, test } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { PNG } from 'pngjs';

type Section = 'plateau' | 'descent' | 'switchbacks' | 'rock-split' | 'river' | 'floodplain' | 'sand-wash' | 'quarry' | 'ridge' | 'outpost';

const scenarios: Array<{ name: string; section: Section; action?: 'bunch' | 'jump' | 'finish'; camera?: 'chase' | 'cinematic' }> = [
  { name: '01-starting-grid-wide', section: 'plateau', camera: 'cinematic' },
  { name: '02-player-three-quarter', section: 'plateau', camera: 'chase' },
  { name: '03-four-vehicles-dust', section: 'descent', action: 'bunch' },
  { name: '04-canyon-switchback', section: 'switchbacks' },
  { name: '05-rock-crawl-shortcut', section: 'rock-split', action: 'bunch' },
  { name: '06-river-crossing', section: 'river', action: 'bunch' },
  { name: '07-muddy-floodplain', section: 'floodplain' },
  { name: '08-tabletop-jump', section: 'sand-wash', action: 'jump' },
  { name: '09-ravine-jump', section: 'sand-wash', action: 'jump', camera: 'cinematic' },
  { name: '10-quarry-hairpin', section: 'quarry', camera: 'cinematic' },
  { name: '11-final-sprint', section: 'ridge', action: 'bunch' },
  { name: '12-finish-line-cinematic', section: 'outpost', action: 'finish', camera: 'cinematic' },
  { name: '13-results-screen', section: 'outpost', action: 'finish' },
];

const requestedScenario = process.env.CAPTURE_SCENARIO;
const requestedOffset = process.env.CAPTURE_OFFSET === undefined
  ? undefined
  : Number(process.env.CAPTURE_OFFSET);
const activeScenarios = requestedScenario
  ? scenarios.filter((scenario) => scenario.name.startsWith(requestedScenario))
  : scenarios;

test('capture deterministic Retina rally scenarios', async ({ page }) => {
  test.setTimeout(600_000);
  await mkdir('artifacts/captures', { recursive: true });
  await mkdir('artifacts/captures/sequences', { recursive: true });
  const consoleErrors: string[] = [];
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  await page.goto('/?capture=1&debug=1&mute=1');
  const video = page.video();
  await page.waitForFunction(() => Boolean(window.__RALLY_DEBUG__));
  await page.evaluate(() => {
    window.__RALLY_DEBUG__?.startRace();
    window.__RALLY_DEBUG__?.setAutopilot(true);
    window.__RALLY_DEBUG__?.setQuality('high');
  });

  const waitForFreshFrames = async (count = 2): Promise<void> => {
    const before = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0);
    await page.waitForFunction(
      ({ startFrame, frameCount }) => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) >= startFrame + frameCount,
      { startFrame: before, frameCount: count },
      { timeout: 60_000 },
    );
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
  };

  const captureWithSettledHud = async (path: string): Promise<void> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const buffer = await page.screenshot({ path });
      const png = PNG.sync.read(buffer);
      const scaleX = png.width / 1728;
      const scaleY = png.height / 1117;
      let inkPixels = 0;
      for (let y = Math.floor(35 * scaleY); y < Math.floor(112 * scaleY); y += 1) {
        for (let x = Math.floor(45 * scaleX); x < Math.floor(148 * scaleX); x += 1) {
          const offset = (y * png.width + x) * 4;
          if (png.data[offset]! < 75 && png.data[offset + 1]! < 85 && png.data[offset + 2]! < 85) inkPixels += 1;
        }
      }
      if (inkPixels > 900) return;
      await waitForFreshFrames(1);
    }
    throw new Error(`HUD position text did not settle in ${path}`);
  };

  const metadata: unknown[] = [];
  expect(activeScenarios.length, `Unknown CAPTURE_SCENARIO=${requestedScenario}`).toBeGreaterThan(0);
  for (const scenario of activeScenarios) {
    await page.evaluate(({ section, action, camera, offset }) => {
      const debug = window.__RALLY_DEBUG__;
      debug?.teleport(section, offset);
      debug?.setCamera(camera ?? 'chase');
      debug?.setSpeed(section === 'plateau' || section === 'quarry' ? 0 : 92);
      if (action === 'bunch') debug?.bunchOpponents();
      if (action === 'jump') debug?.triggerJump();
      if (action === 'finish') debug?.finishRace();
    }, { ...scenario, offset: requestedOffset });
    if (scenario.name === '13-results-screen') {
      await expect(page.locator('#results-screen')).toBeVisible({ timeout: 60_000 });
      await expect(page.locator('#results-list .result-row')).toHaveCount(4, { timeout: 60_000 });
      await waitForFreshFrames(2);
    } else {
      await waitForFreshFrames(scenario.action === 'jump' ? 4 : 2);
    }
    if (scenario.name === '08-tabletop-jump') {
      for (let frame = 0; frame < 6; frame += 1) {
        await page.screenshot({ path: `artifacts/captures/sequences/tabletop-${String(frame).padStart(2, '0')}.png` });
        await waitForFreshFrames(1);
      }
    }
    const path = `artifacts/captures/${scenario.name}.png`;
    if (Number.parseInt(scenario.name.slice(0, 2), 10) <= 11) {
      await page.evaluate((camera) => window.__RALLY_DEBUG__?.setCamera(camera ?? 'chase'), scenario.camera);
    }
    if (Number.parseInt(scenario.name.slice(0, 2), 10) <= 11) await captureWithSettledHud(path);
    else await page.screenshot({ path });
    metadata.push({
      scenario: scenario.name,
      diagnostics: await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__),
      camera: await page.evaluate(() => window.__RALLY_DEBUG__?.inspectCamera()),
    });
    if (scenario.name === '12-finish-line-cinematic') await page.evaluate(() => window.__RALLY_DEBUG__?.startRace());
  }
  const metadataPath = requestedScenario
    ? `artifacts/captures/metadata-${requestedScenario}.json`
    : 'artifacts/captures/metadata.json';
  await writeFile(metadataPath, JSON.stringify(metadata, null, 2), 'utf8');
  expect(consoleErrors).toEqual([]);
  await page.close();
  if (video) {
    const videoPath = requestedScenario
      ? `artifacts/captures/red-mesa-motion-${requestedScenario}.webm`
      : 'artifacts/captures/red-mesa-motion.webm';
    await video.saveAs(videoPath);
  }
});
