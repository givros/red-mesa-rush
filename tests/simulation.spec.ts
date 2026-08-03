import { expect, test } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';

test('all four physical racers clear ordered gates and finish the full stage', async ({ page }) => {
  test.setTimeout(120_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/?debug=1&mute=1');
  await page.waitForFunction(() => Boolean(window.__RALLY_DEBUG__));
  const result = await page.evaluate(() => window.__RALLY_DEBUG__?.simulatePhysicalRace(420));
  await mkdir('artifacts/verification', { recursive: true });
  await writeFile('artifacts/verification/physical-race.json', JSON.stringify(result, null, 2), 'utf8');

  expect(result).toBeDefined();
  expect(result?.completed).toBe(true);
  expect(result?.racers).toHaveLength(4);
  for (const racer of result?.racers ?? []) {
    expect(racer.finished, `${racer.id} did not physically finish`).toBe(true);
    expect(racer.checkpoint, `${racer.id} missed an ordered checkpoint`).toBe(racer.checkpointCount);
    expect(racer.wrongWay, `${racer.id} remained in an invalid direction state`).toBe(false);
    expect(racer.finishTime, `${racer.id} has no physical finish time`).not.toBeNull();
  }
  expect((result?.racers ?? []).map((racer) => racer.placement).sort()).toEqual([1, 2, 3, 4]);
  const orderedByPlacement = [...(result?.racers ?? [])].sort((a, b) => a.placement - b.placement);
  expect(orderedByPlacement.map((racer) => racer.finishTime)).toEqual(
    [...orderedByPlacement].sort((a, b) => (a.finishTime ?? 0) - (b.finishTime ?? 0)).map((racer) => racer.finishTime),
  );
  expect(Math.max(...(result?.racers.map((racer) => racer.finishTime ?? Number.POSITIVE_INFINITY) ?? []))).toBeLessThanOrEqual(420);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
