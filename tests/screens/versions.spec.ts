import { expect, test, type Locator, type Page } from '@playwright/test';

async function open(page: Page, query = 'variations=10') {
  const errors: string[] = [];
  const renders: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.text().startsWith('mock create render')) renders.push(msg.text());
  });
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.goto('/panel/index.html?state=blitframe&tab=blitframe&linked=1&agents=ready&ad=1&' + query);
  await expect(page.locator('[data-version].picked')).toBeVisible();
  return { errors, renders };
}
const row = (page: Page, number: number) => page.locator('[data-version="' + number + '"]');
const pick = (page: Page, number: number) => row(page, number).locator('[data-version-select]').click();
const scrollToEnd = (list: Locator) =>
  list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
const send = async (page: Page, text: string) => {
  await page.locator('[data-chat-input]').fill(text);
  await page.locator('[data-chat-send]').click();
};

test('four requested sizes add four versions, without the saves the agent corrected, and every save gets its video once', async ({ page }) => {
  const { errors, renders } = await open(page, 'sizes=1x1,9x16,4x5,21x9');
  await send(page, 'Make it in four sizes');
  await expect(page.locator('[data-step="blitframe_edit_project"]')).not.toHaveCount(0);
  await expect(page.locator('[data-version]')).toHaveCount(3);
  await expect(row(page, 16)).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-chat-stop]')).toBeVisible();
  await expect(page.locator('[data-toast]')).toHaveText('4 versions are ready', { timeout: 15_000 });
  await expect(page.locator('[data-version]')).toHaveCount(7);
  for (const hidden of [14, 15]) await expect(row(page, hidden)).toHaveCount(0);
  await expect(row(page, 18)).toContainText('V13-1x1');
  await expect(row(page, 19)).toContainText('V13-9x16');
  await expect(row(page, 19)).toHaveClass(/picked/);
  const cards = page.locator('[data-chat-results] .result-grid button');
  await expect(cards).toHaveCount(4);
  await expect(page.locator('[data-chat-results]')).toContainText('4 versions');
  await cards.first().click();
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '16');
  await expect(page.locator('[data-chat-input]')).toHaveAttribute('placeholder', 'Describe a change to V16');
  await expect(page.getByText('Variations')).toHaveCount(0);
  await expect.poll(() => new Set(renders).size).toBe(6);
  expect(renders.length).toBe(6);
  expect(errors).toEqual([]);
});

test('every version sits in one list, and a change to any of them becomes the next one', async ({ page }) => {
  const { errors, renders } = await open(page);
  await expect(page.locator('[data-version]')).toHaveCount(15);
  await expect(page.locator('[data-version]').first()).toHaveAttribute('data-version', '25');
  await expect(row(page, 25)).toContainText('V13-sunset');
  await pick(page, 16);
  await expect(page.locator('.version-context')).toContainText('V13-bloom');
  await send(page, 'Change the headline');
  await expect(page.locator('[data-chat-version="26"]')).toContainText('V13-bloom', { timeout: 15_000 });
  await expect(row(page, 26)).toContainText('from V16');
  await expect(row(page, 26)).toHaveClass(/picked/);
  await expect(page.locator('[data-version]')).toHaveCount(16);
  await pick(page, 12);
  await send(page, 'Start again from this one');
  await expect(page.locator('[data-chat-version="27"]')).toBeVisible({ timeout: 15_000 });
  await expect(row(page, 27)).toContainText('from V12');
  await expect.poll(() => renders).toEqual(['mock create render v-26', 'mock create render v-27']);
  expect(errors).toEqual([]);
});

test('a long list searches by name or number and scrolls through every version', async ({ page }) => {
  const { errors } = await open(page, 'variations=240');
  await expect(page.locator('.versions-head')).toContainText('245', { timeout: 25_000 });
  await page.getByRole('button', { name: 'Search versions' }).click();
  const field = page.getByRole('searchbox', { name: 'Search versions' });
  await field.fill('zest-0234');
  await expect(page.locator('[data-version]')).toHaveCount(1);
  await field.fill('v12');
  await expect(row(page, 12)).toHaveCount(1);
  await field.fill('no-such-name');
  await expect(page.getByText('No matching versions')).toBeVisible();
  await field.press('Escape');
  const list = page.getByRole('region', { name: 'versions' });
  for (let i = 1; i <= 4; i++) {
    await scrollToEnd(list);
    await expect(list.locator('[data-page-index="' + i + '"]')).toHaveCount(1);
  }
  await scrollToEnd(list);
  await expect(row(page, 11)).toBeInViewport();
  expect(errors).toEqual([]);
});

test('versions load continuously and retain the selected preview', async ({ page }) => {
  const { errors } = await open(page, 'large=1');
  const list = page.getByRole('region', { name: 'versions' });
  await scrollToEnd(list);
  await expect(list.locator('[data-page-index="1"]')).toHaveCount(1);
  await pick(page, 55);
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '55');
  await list.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(row(page, 120)).toBeInViewport();
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '55');
  expect(errors).toEqual([]);
});

test('new variations get their videos, a few or many', async ({ page }) => {
  const few = await open(page, 'batch=3&noVideo=1');
  await send(page, 'Make 3 looks');
  await expect(page.locator('.result-grid button')).toHaveCount(3, { timeout: 15_000 });
  await expect.poll(() => new Set(few.renders).size).toBe(3);
  const many = await open(page, 'batch=24&noVideo=1');
  await send(page, 'Make 24 looks');
  await expect(page.locator('[data-chat-results]')).toContainText('24 versions', { timeout: 15_000 });
  await expect.poll(() => new Set(many.renders).size).toBe(24);
});

test('a big batch waits, then lists its versions and renders them', async ({ page }) => {
  const { errors, renders } = await open(page, 'batch=12&noVideo=1&pendingBatch=1');
  await send(page, 'Make 12 looks');
  const pending = page.locator('[data-chat-results] [role="status"]');
  await expect(pending).toContainText('3 of 12 ready');
  const grid = page.locator('.result-grid');
  await expect(grid.locator('button')).toHaveCount(12);
  const choice = grid.getByRole('button', { name: 'Select V17 · V13-look-004 in Versions' });
  await choice.click();
  await expect(choice).toHaveAttribute('aria-pressed', 'true');
  await expect(row(page, 17)).toHaveClass(/picked/);
  await expect.poll(() => new Set(renders).size).toBe(12);
  expect(errors).toEqual([]);
});

test('chat filters a complete batch by multiple words', async ({ page }) => {
  const { errors } = await open(page, 'batch=240&mix=1');
  await send(page, 'Make all combinations of language, finish, layout and animation');
  const batch = page.locator('[data-chat-results]');
  const field = batch.getByRole('searchbox');
  const list = batch.getByRole('region');
  await expect(batch).toContainText('240 versions', { timeout: 25_000 });
  await field.fill('COPPER french 9:16');
  await expect(batch).toContainText('4 matches');
  await expect(list.locator('button')).toHaveCount(4);
  await field.fill('missing');
  await expect(list).toContainText('No matching results');
  await batch.getByRole('button', { name: 'Clear batch search' }).click();
  await expect(field).toBeFocused();
  expect(errors).toEqual([]);
});

test('an AE upload continues the selected version', async ({ page }) => {
  const { errors, renders } = await open(page);
  await pick(page, 25);
  await page.locator('[data-versions-upload]').click();
  await page.locator('[data-upload-comp="14"]').click();
  await expect(page.getByLabel('Send to')).toHaveValue('p-1/sunset');
  await expect(page.getByLabel('Send to').locator('option').first()).toHaveText('Summer Sale 16x9 · V13-sunset');
  await page.locator('[data-upload-send]').click();
  await expect(row(page, 26)).toContainText('V13-sunset', { timeout: 15_000 });
  await expect(page.locator('[data-chat-version="26"]')).toContainText('V13-sunset');
  await expect(row(page, 13)).toBeVisible();
  await expect.poll(() => renders).toEqual(['mock create render v-26']);
  expect(errors).toEqual([]);
});

test('opening a version in After Effects links the next send back to it', async ({ page }) => {
  const { errors } = await open(page);
  await pick(page, 25);
  await page.locator('[data-player-open]').click();
  await expect(page.locator('[data-player-here]')).toBeVisible({ timeout: 15_000 });
  await page.locator('[data-versions-send]').click();
  await expect(page.getByLabel('Send to')).toHaveValue('p-1/sunset');
  await page.getByLabel('Version Name').fill('AE revision');
  await page.locator('[data-upload-send]').click();
  await expect(row(page, 26)).toContainText('AE revision', { timeout: 15_000 });
  await expect(row(page, 26)).toContainText('from V25');
  await expect(row(page, 12)).toContainText('In After Effects');
  expect(errors).toEqual([]);
});

test('the dock keeps the list, preview and composer usable as it narrows', async ({ page }) => {
  const { errors } = await open(page, 'sizes=1x1,9x16,4x5,21x9');
  await send(page, 'Make it in four sizes');
  await expect(row(page, 19)).toHaveClass(/picked/, { timeout: 15_000 });
  for (const [width, height] of [
    [360, 581],
    [360, 640],
    [240, 320],
    [280, 420],
    [320, 451],
    [420, 760],
    [499, 580],
    [500, 320],
    [768, 480],
    [1000, 720],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(page.locator('[data-chat-send]'), width + 'x' + height).toBeInViewport({ ratio: 1 });
    const stats = await page.evaluate(() => {
      const el = (s: string) => document.querySelector<HTMLElement>(s)!;
      const head = el('.versions-head');
      return {
        list: el('[data-side] .page-scroll').clientHeight,
        overflow: head.scrollWidth - head.clientWidth,
        width: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect.soft(stats.list, width + 'x' + height).toBeGreaterThanOrEqual(36);
    expect.soft(Math.max(stats.overflow, stats.width), width + 'x' + height).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
});

test('a compact preview shows native controls on hover and plays from the indicated position', async ({ page }) => {
  await open(page, 'sizes=');
  await page.setViewportSize({ width: 360, height: 581 });
  const movie = page.locator('[data-player-video]');
  const play = page.locator('.play-hint');
  await expect(play).toBeVisible();
  const rect = (await play.boundingBox())!;
  const x = rect.x + rect.width / 2,
    y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await expect(play).toBeHidden();
  await page.mouse.click(x, y);
  await expect(movie).toHaveJSProperty('paused', false);
  await page.mouse.click(x, y);
  await expect(movie).toHaveJSProperty('paused', true);
  await page.mouse.move(0, 0);
  await page.locator('[data-chat-input]').focus();
  await expect(play).toBeVisible();
  await movie.focus();
  await expect(play).toBeHidden();
});

test('a thousand chat results mount a few cards, search by keyboard and scroll to the end', async ({ page }) => {
  test.setTimeout(150_000);
  const { errors } = await open(page, 'batch=1000&noVideo=1');
  await send(page, 'Make a thousand variations');
  const batch = page.locator('[data-chat-results]');
  const search = batch.getByRole('searchbox');
  const list = batch.getByRole('region');
  await expect(batch).toContainText('of 1000 versions', { timeout: 120_000 });
  expect(await list.locator('button').count()).toBeLessThanOrEqual(30);
  await search.fill('look-1000');
  await expect(batch).toContainText('1 match');
  await expect(list.locator('button')).toHaveCount(1);
  await search.press('ArrowDown');
  await expect(list.locator('button')).toBeFocused();
  await list.locator('button').press('Enter');
  await expect(list.locator('button')).toHaveAttribute('aria-pressed', 'true');
  await search.fill('');
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight / 2;
  });
  await expect(list.locator('[aria-posinset="502"]')).toBeInViewport();
  expect(await list.locator('button').count()).toBeLessThanOrEqual(30);
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(batch).toContainText('1000 of 1000 versions');
  expect(errors).toEqual([]);
});
