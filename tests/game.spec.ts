import { expect, test } from '@playwright/test';
import { PNG } from 'pngjs';

interface MutableTestGamepadButton {
  pressed: boolean;
  touched: boolean;
  value: number;
}

interface MutableTestGamepad {
  axes: number[];
  buttons: MutableTestGamepadButton[];
  timestamp: number;
}

test('complete race shell, controls, progression, finish, and restart work', async ({ page }) => {
  test.setTimeout(60_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/?debug=1&mute=1');
  await expect(page.locator('#game-canvas')).toBeVisible();
  await expect(page.locator('#start-button')).toBeVisible();
  await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 8);

  const canvas = page.locator('#game-canvas');
  const png = PNG.sync.read(await canvas.screenshot());
  const buckets = new Set<string>();
  const stride = Math.max(1, Math.floor((png.width * png.height) / 5000));
  for (let index = 0; index < png.width * png.height; index += stride) {
    const offset = index * 4;
    buckets.add(`${png.data[offset] >> 4},${png.data[offset + 1] >> 4},${png.data[offset + 2] >> 4}`);
  }
  expect(buckets.size).toBeGreaterThan(12);

  await page.click('#start-button');
  await page.evaluate(() => window.__RALLY_DEBUG__?.startRace());
  await page.waitForFunction(() => window.__THREE_GAME_DIAGNOSTICS__?.phase === 'racing');
  const before = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.progress ?? 0);
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(700);
  await page.keyboard.up('KeyW');
  await expect.poll(() => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.speedKph ?? 0)).toBeGreaterThan(1);
  expect(await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.progress ?? 0)).toBeGreaterThanOrEqual(before);

  const steerFromPlateau = async (key: 'KeyA' | 'KeyD' | 'ArrowLeft' | 'ArrowRight'): Promise<number> => {
    await page.evaluate(() => {
      window.__RALLY_DEBUG__?.teleport('plateau');
      window.__RALLY_DEBUG__?.setAutopilot(false);
      window.__RALLY_DEBUG__?.setSpeed(55);
    });
    const startX = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.position.x ?? 0);
    await page.keyboard.down(key);
    await page.waitForTimeout(650);
    await page.keyboard.up(key);
    const endX = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.position.x ?? 0);
    return endX - startX;
  };
  expect(await steerFromPlateau('KeyD')).toBeLessThan(-0.2);
  expect(await steerFromPlateau('ArrowRight')).toBeLessThan(-0.2);
  expect(await steerFromPlateau('KeyA')).toBeGreaterThan(0.2);
  expect(await steerFromPlateau('ArrowLeft')).toBeGreaterThan(0.2);

  // The quarry broadcast camera stays on the route's positive authored lateral side.
  const quarryView = await page.evaluate(() => {
    window.__RALLY_DEBUG__?.teleport('quarry');
    window.__RALLY_DEBUG__?.setAutopilot(false);
    window.__RALLY_DEBUG__?.setSpeed(45);
    window.__RALLY_DEBUG__?.setCamera('cinematic');
    return window.__RALLY_DEBUG__?.inspectCamera();
  });
  expect(quarryView).toBeDefined();
  await page.waitForTimeout(150);
  const quarryNextPosition = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.position);
  expect(quarryNextPosition).toBeDefined();
  if (quarryView && quarryNextPosition) {
    const forwardX = quarryNextPosition.x - quarryView.player.x;
    const forwardZ = quarryNextPosition.z - quarryView.player.z;
    const forwardLength = Math.hypot(forwardX, forwardZ);
    const cameraOffsetX = quarryView.camera.x - quarryView.player.x;
    const cameraOffsetZ = quarryView.camera.z - quarryView.player.z;
    const signedPositiveLateral = (cameraOffsetX * forwardZ - cameraOffsetZ * forwardX) / forwardLength;
    expect(forwardLength).toBeGreaterThan(0.1);
    expect(signedPositiveLateral).toBeGreaterThan(5);
  }

  await page.evaluate(() => window.__RALLY_DEBUG__?.teleport('river'));
  await expect.poll(() => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.section)).toBe('river');
  await page.evaluate(() => window.__RALLY_DEBUG__?.bunchOpponents());
  expect(await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.vehicles.length)).toBe(4);

  await page.keyboard.press('Escape');
  await expect(page.locator('#pause-screen')).toBeVisible();
  await page.click('#resume-button');
  await expect(page.locator('#pause-screen')).toBeHidden();

  await page.evaluate(() => window.__RALLY_DEBUG__?.finishRace());
  await expect(page.locator('#results-screen')).toBeVisible();
  await page.click('#restart-results-button');
  await expect(page.locator('#results-screen')).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.progress ?? 1)).toBeLessThan(0.03);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('standard desktop gamepad mappings are analog, deadzoned, and edge-triggered', async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    const gamepad = {
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
      connected: true,
      id: 'Red Mesa virtual standard gamepad',
      index: 0,
      mapping: 'standard',
      timestamp: 0,
    };
    Object.defineProperty(window, '__RED_MESA_TEST_GAMEPAD__', {
      configurable: true,
      value: gamepad,
    });
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () => [gamepad],
    });
  });

  const setButton = async (index: number, value: number): Promise<void> => {
    await page.evaluate(({ buttonIndex, buttonValue }) => {
      const gamepad = (window as typeof window & { __RED_MESA_TEST_GAMEPAD__: MutableTestGamepad })
        .__RED_MESA_TEST_GAMEPAD__;
      const button = gamepad.buttons[buttonIndex];
      if (!button) throw new Error(`Missing virtual gamepad button ${buttonIndex}`);
      button.value = buttonValue;
      button.pressed = buttonValue >= 0.5;
      button.touched = buttonValue > 0;
      gamepad.timestamp += 1;
    }, { buttonIndex: index, buttonValue: value });
  };
  const setSteeringAxis = async (value: number): Promise<void> => {
    await page.evaluate((axisValue) => {
      const gamepad = (window as typeof window & { __RED_MESA_TEST_GAMEPAD__: MutableTestGamepad })
        .__RED_MESA_TEST_GAMEPAD__;
      gamepad.axes[0] = axisValue;
      gamepad.timestamp += 1;
    }, value);
  };

  await page.goto('/?debug=1&mute=1');
  await page.waitForFunction(() => Boolean(window.__RALLY_DEBUG__));

  // South face button confirms the title and doubles as digital throttle in-race.
  await setButton(0, 1);
  await expect(page.locator('#title-screen')).toBeHidden();
  await setButton(0, 0);
  await page.evaluate(() => {
    window.__RALLY_DEBUG__?.startRace();
    window.__RALLY_DEBUG__?.teleport('plateau');
    window.__RALLY_DEBUG__?.setAutopilot(false);
    window.__RALLY_DEBUG__?.setSpeed(0);
  });

  // Analog right trigger throttle and west face-button braking.
  await setButton(7, 0.8);
  await page.waitForTimeout(750);
  await setButton(7, 0);
  await expect.poll(() => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.speedKph ?? 0))
    .toBeGreaterThan(3);
  await page.evaluate(() => window.__RALLY_DEBUG__?.setSpeed(60));
  await setButton(2, 1);
  await page.waitForTimeout(650);
  await setButton(2, 0);
  await expect.poll(() => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.speedKph ?? 100))
    .toBeLessThan(55);

  // Stick noise inside the deadzone is ignored; positive stick X turns visibly right.
  await page.evaluate(() => {
    window.__RALLY_DEBUG__?.teleport('plateau');
    window.__RALLY_DEBUG__?.setSpeed(55);
  });
  const initialX = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.position.x ?? 0);
  await setSteeringAxis(0.1);
  await page.waitForTimeout(300);
  const deadzoneX = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.position.x ?? 0);
  expect(Math.abs(deadzoneX - initialX)).toBeLessThan(0.2);
  await setSteeringAxis(0.85);
  await page.waitForTimeout(650);
  await setSteeringAxis(0);
  const steeredX = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.position.x ?? 0);
  expect(steeredX - deadzoneX).toBeLessThan(-0.2);

  // North face button changes camera once per press, even while held.
  await setButton(3, 1);
  await expect(page.locator('#event-banner')).toContainText('HOOD CAMERA');
  await page.waitForTimeout(250);
  await expect(page.locator('#event-banner')).toContainText('HOOD CAMERA');
  await setButton(3, 0);

  // Right shoulder is an edge-triggered recovery.
  await page.evaluate(() => window.__RALLY_DEBUG__?.setSpeed(50));
  await setButton(5, 1);
  await expect.poll(() => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.speedKph ?? 100))
    .toBeLessThan(5);
  await setButton(5, 0);

  // Start pauses once while held and resumes only after a release and second press.
  await setButton(9, 1);
  await expect(page.locator('#pause-screen')).toBeVisible();
  await page.waitForTimeout(250);
  await expect(page.locator('#pause-screen')).toBeVisible();
  await setButton(9, 0);
  await page.waitForTimeout(100);
  await setButton(9, 1);
  await expect(page.locator('#pause-screen')).toBeHidden();
  await setButton(9, 0);
});
