import { expect, test, type Locator, type Page } from '@playwright/test';

async function open(page: Page, query = 'variations=240') {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.goto('/panel/index.html?state=blitframe&tab=blitframe&linked=1&agents=ready&ad=1&' + query);
  await expect(page.locator('[data-version].picked')).toBeVisible();
  return errors;
}
const variations = (page: Page) => page.getByRole('button', { name: /^Variations( |$)/i });
const versions = (page: Page) => page.getByRole('button', { name: /^Versions( |$)/i });
const select = async (page: Page, name: string) => {
  const row = page.locator('[data-variation="' + name + '"] button');
  await row.click();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  await expect(variations(page)).toHaveAttribute('aria-pressed', 'true');
};
const viewVersions = async (page: Page, name: string) => {
  await select(page, name);
  await versions(page).click();
  await expect(page.locator('[data-version].picked')).toBeVisible();
};
const scrollToEnd = (list: Locator) =>
  list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
const send = async (page: Page, text: string) => {
  await page.locator('[data-chat-input]').fill(text);
  await page.locator('[data-chat-send]').click();
};

test('a variation has its own versions, search across all pages, and a way back', async ({ page }) => {
  const errors = await open(page);
  await page.locator('[data-chat-input]').fill('Keep this draft');
  await variations(page).click();
  await viewVersions(page, 'sunset');
  await expect(page.locator('.version-context')).toContainText('sunset');
  await expect(page.locator('[data-version]')).toHaveCount(6);
  await expect(page.locator('[data-version="17"]')).toBeVisible();
  await expect(page.locator('[data-versions] [title^="Search"]')).toHaveCount(0);
  await variations(page).click();
  await expect(page.getByRole('searchbox', { name: 'Search variations' })).toBeVisible();
  const query = page.getByRole('searchbox');
  await query.fill('no-such-name');
  await expect(page.getByText('No matching variations')).toBeVisible();
  await query.fill('sunset');
  const list = page.getByRole('region', { name: 'variations' });
  await expect(list.locator('[data-variation]')).toHaveCount(20);
  await scrollToEnd(list);
  await expect(list.locator('[data-variation]')).toHaveCount(24);
  await scrollToEnd(list);
  await viewVersions(page, 'zest-0234-sunset');
  await expect(page.locator('.version-context')).toContainText('zest-0234-sunset');
  await expect(page.locator('[data-version]')).toHaveCount(4);
  await expect(page.locator('[data-version="17"]')).toHaveCount(0);
  await expect(page.getByRole('searchbox')).toHaveCount(0);
  await expect(page.locator('[data-versions] [title^="Search"]')).toHaveCount(0);
  await variations(page).click();
  await expect(query).toHaveValue('sunset');
  await expect(page.locator('[data-variation].picked')).toBeInViewport();
  await expect(page.locator('[data-variation].picked')).toContainText('zest-0234-sunset');
  await expect(page.locator('[data-chat-input]')).toHaveValue('Keep this draft');
  expect(errors).toEqual([]);
});

test('selecting variations holds the tabs, search, scroll position and chat steady while previews load', async ({ page }) => {
  const errors = await open(page, 'variations=240');
  await variations(page).click();
  const list = page.getByRole('region', { name: 'variations' });
  const input = page.getByRole('searchbox', { name: 'Search variations' });
  await input.fill('sunset');
  await expect(list.locator('[data-variation]')).toHaveCount(20);
  for (const [width, height] of [
    [720, 820],
    [360, 640],
    [240, 320],
    [500, 320],
    [320, 451],
  ]) {
    await page.setViewportSize({ width, height });
    const button = list.locator('[data-variation] button').nth(width === 720 || width === 240 || width === 320 ? 5 : 6);
    await button.scrollIntoViewIfNeeded();
    const frames = await button.evaluate(async (target: HTMLButtonElement) => {
      const panel = target.closest<HTMLElement>('[data-versions]')!;
      const scroll = target.closest<HTMLElement>('.page-scroll')!;
      const nodes = ['.bf-head', '.versions-head', '.v-tab + .v-tab', '.variation-find', '.bf-chat', '[data-splitter]'].map((selector) =>
        document.querySelector<HTMLElement>(selector)!,
      );
      const samples = new Set<string>();
      const measure = () => {
        const rects = [...nodes, target, scroll].map((el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return [x, y, width, height];
        });
        samples.add(JSON.stringify([rects, scroll.scrollTop, target.isConnected]));
      };
      measure();
      target.click();
      do {
        await new Promise(requestAnimationFrame);
        measure();
      } while (panel.getAttribute('aria-busy') === 'true' && samples.size === 1);
      return [...samples];
    });
    expect(frames, width + 'x' + height).toHaveLength(1);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(input).toHaveValue('sunset');
  }
  expect(errors).toEqual([]);
});

test('variation search stays with its list, clears in place and restores the unfiltered scroll position', async ({ page }) => {
  await open(page, 'variations=240');
  await expect(page.getByRole('searchbox')).toHaveCount(0);
  await variations(page).click();
  const list = page.getByRole('region', { name: 'variations' });
  const field = page.getByRole('searchbox', { name: 'Search variations' });
  await expect(field).toHaveAttribute('placeholder', 'Search variations');
  const top = await field.boundingBox();
  await list.evaluate((el) => {
    el.scrollTop = 156;
  });
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(156);
  await field.fill('zest-0234');
  await expect(list.locator('mark')).toHaveText('zest-0234');
  await select(page, 'zest-0234-sunset');
  await expect(field).toHaveValue('zest-0234');
  await versions(page).click();
  await expect(field).toHaveCount(0);
  await expect(page.locator('.versions-head [title^="Search"]')).toHaveCount(0);
  await variations(page).click();
  await expect(field).toHaveValue('zest-0234');
  await page.getByRole('button', { name: 'Clear variation search' }).click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(156);
  expect(await field.boundingBox()).toEqual(top);
  await field.fill('not-found');
  await expect(list.getByText('No matching variations')).toBeVisible();
  await field.fill('Original');
  await expect(list.locator('[data-variation="main"] mark')).toHaveText('Original');
  await field.press('Escape');
  await expect(field).toHaveValue('');
  await expect(list.locator('[data-variation="main"]')).toHaveCount(1);
});

test('a small batch filters instantly and the keyboard can move from search to a match', async ({ page }) => {
  await open(page, 'variations=10');
  await variations(page).click();
  const field = page.getByRole('searchbox', { name: 'Search variations' });
  await field.fill('Ori');
  await expect(page.locator('[data-variation] mark')).toHaveText('Ori');
  await field.fill('SuNsEt');
  const choice = page.locator('[data-variation="sunset"] button');
  await field.press('ArrowDown');
  await expect(choice).toBeFocused();
  await choice.press('Enter');
  await expect(choice).toHaveAttribute('aria-pressed', 'true');
  await expect(field).toHaveValue('SuNsEt');
});

test('scrolling reaches the last variation and returns to Original with bounded rows and no pager', async ({ page }) => {
  const errors = await open(page);
  await variations(page).click();
  const list = page.getByRole('region', { name: 'variations' });
  await expect(page.locator('[data-versions] .pager')).toHaveCount(0);
  await expect(page.getByText(/^Page \d+$/)).toHaveCount(0);
  for (let i = 1; i <= 12; i++) {
    await scrollToEnd(list);
    await expect(list.locator('[data-page-index="' + i + '"]')).toHaveCount(1);
    expect(await list.locator('[data-variation]').count()).toBeLessThanOrEqual(60);
  }
  await scrollToEnd(list);
  await expect(list.locator('[data-variation="zest-0240-night"]')).toBeInViewport();
  for (let i = 9; i >= 0; i--) {
    await list.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(list.locator('[data-page-index="' + i + '"]')).toHaveCount(1);
  }
  await list.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(list.locator('[data-variation="main"]')).toBeInViewport();
  expect(errors).toEqual([]);
});

test('versions also load continuously and retain the selected preview', async ({ page }) => {
  const errors = await open(page, 'large=1');
  await expect(variations(page)).toHaveCount(0);
  const list = page.getByRole('region', { name: 'versions' });
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(list.locator('[data-page-index="1"]')).toHaveCount(1);
  await list.locator('[data-version="55"] [data-version-select]').click();
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '55');
  await expect(page.locator('[data-versions] .pager')).toHaveCount(0);
  await list.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(list.locator('[data-version="120"]')).toBeInViewport();
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '55');
  expect(errors).toEqual([]);
});

test('finished variations without renders are named choices without placeholder thumbnails', async ({ page }) => {
  await open(page, 'batch=10&noVideo=1&pendingBatch=1');
  await page.setViewportSize({ width: 720, height: 820 });
  await send(page, 'Make 10 variations');
  const pending = page.locator('[data-chat-results] [role="status"]');
  await expect(pending).toContainText('3 of 10 ready');
  await expect(pending.locator('.spin')).toBeVisible();
  await page.screenshot({ path: 'test-results/variation-wait.png' });
  const grid = page.locator('.result-grid');
  await expect(grid.locator('button')).toHaveCount(10);
  await expect(grid.locator('.v-thumb, .spin')).toHaveCount(0);
  await expect(grid.locator('[data-no-thumb] svg')).toHaveCount(10);
  await expect(grid.locator('[data-no-thumb]').first()).toHaveText('No thumbnail');
  await expect(page.locator('[data-version].picked [data-no-thumb]')).toHaveText('No thumbnail');
  const choice = grid.getByRole('button', { name: 'Select look-004 in Variations' });
  await choice.click();
  await expect(choice).toHaveAttribute('aria-pressed', 'true');
  await expect(choice.locator('.result-check')).toBeVisible();
  await expect(page.locator('[data-variation].picked [data-no-thumb]')).toHaveText('No thumbnail');
  await page.screenshot({ path: 'test-results/variation-ready.png' });
});

test('one result group for a batch and one-click selection for a follow-up version', async ({ page }) => {
  const errors = await open(page, 'batch=24');
  await page.setViewportSize({ width: 680, height: 560 });
  await expect(variations(page)).toHaveCount(0);
  await send(page, 'Make 24 variations');
  const batch = page.locator('[data-chat-results]');
  await expect(batch).toHaveCount(1);
  await expect(batch).toContainText('24 variations');
  await expect(page.locator('[data-versions] .pager, [data-chat-results] .pager')).toHaveCount(0);
  const grid = batch.getByRole('region', { name: 'chat results' });
  await expect(grid.locator('[aria-posinset="1"]')).toBeInViewport();
  await expect(grid.locator('[aria-posinset="24"]')).toHaveCount(0);
  await scrollToEnd(grid);
  await expect(batch.getByRole('button', { name: 'Select look-023 in Variations' })).toBeInViewport();
  await batch.getByRole('button', { name: 'Select look-023 in Variations' }).click();
  await expect(page.locator('[data-variation="look-023"].picked')).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Search variations' })).toHaveValue('');
  await expect(page.locator('[data-variation="main"]')).toBeVisible();
  await versions(page).click();
  await expect(page.locator('[data-version="36"]')).toHaveCount(1);
  await send(page, 'Change the headline');
  const result = page.locator('[data-chat-version="38"]');
  await expect(result).toContainText('look-023');
  await variations(page).click();
  await expect(page.getByRole('searchbox', { name: 'Search variations' })).toHaveValue('');
  await viewVersions(page, 'main');
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '13');
  await result.locator('.chat-version-pick').click();
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '38');
  await expect(page.locator('[data-version="38"].picked')).toBeVisible();
  await expect(page.locator('.version-context')).toContainText('look-023');
  expect(errors).toEqual([]);
});

test('a thousand chat results have a full scrollbar, bounded cards and independent search', async ({ page }) => {
  const errors = await open(page, 'batch=1000&noVideo=1');
  await send(page, 'Make a thousand variations');
  const batch = page.locator('[data-chat-results]');
  const search = batch.getByRole('searchbox', { name: 'Search this batch' });
  const list = batch.getByRole('region', { name: 'chat results' });
  const last = list.getByRole('button', { name: 'Select look-1000 in Variations' });
  await expect(batch).toContainText('1–12 of 1000 variations');
  await expect(last).toHaveCount(0);
  expect(await list.locator('button').count()).toBeLessThanOrEqual(30);
  await search.fill('look-1000');
  await expect(batch).toContainText('1 match');
  await search.press('ArrowDown');
  await expect(last).toBeFocused();
  await last.press('Enter');
  await expect(page.locator('[data-variation="look-1000"].picked')).toBeInViewport();
  await expect(last).toHaveAttribute('aria-pressed', 'true');
  await expect(search).toHaveValue('look-1000');
  await expect(page.getByRole('searchbox', { name: 'Search variations' })).toHaveValue('');
  await search.press('Escape');
  await expect(list.locator('[aria-posinset="1"]')).toBeInViewport();
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight / 2;
  });
  await expect(list.locator('[aria-posinset="502"]')).toBeInViewport();
  expect(await list.locator('button').count()).toBeLessThanOrEqual(30);
  await search.fill('missing');
  await expect(list).toContainText('No matching results');
  await batch.getByRole('button', { name: 'Clear batch search' }).click();
  await expect(search).toBeFocused();
  await expect(list.locator('[aria-posinset="502"]')).toBeInViewport();
  await scrollToEnd(list);
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(last).toHaveAttribute('aria-pressed', 'true');
  await expect(batch).toContainText('991–1000 of 1000 variations');
  await list.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(list.locator('[aria-posinset="1"]')).toBeInViewport();
  await expect(last).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('chat filters a complete batch by multiple words and keeps a full row visible as the dock shrinks', async ({ page }) => {
  const errors = await open(page, 'batch=240&mix=1');
  await send(page, 'Make all combinations of language, finish, layout and animation');
  const batch = page.locator('[data-chat-results]');
  const field = batch.getByRole('searchbox');
  const list = batch.getByRole('region');
  await expect(batch).toContainText('240 variations');
  await field.fill('COPPER french 9:16');
  await expect(batch).toContainText('4 matches');
  await expect(list.locator('button')).toHaveCount(4);
  await field.fill('zoom japanese verdant 16:9');
  const target = list.getByRole('button', { name: 'Select Japanese Verdant 16:9 · Zoom in Variations' });
  await target.click();
  await expect(page.locator('[data-variation].picked')).toContainText('Japanese Verdant 16:9 · Zoom');
  for (const [width, height] of [
    [360, 581],
    [240, 320],
    [280, 420],
    [320, 451],
    [320, 521],
    [360, 640],
    [420, 760],
    [500, 320],
    [680, 560],
    [1000, 720],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(field).toBeInViewport({ ratio: 1 });
    await expect(target, width + 'x' + height).toBeInViewport({ ratio: 1 });
    await expect(page.locator('[data-chat-input]')).toBeInViewport({ ratio: 1 });
    await expect(target).toHaveAttribute('aria-pressed', 'true');
    await field.press('Escape');
    await expect(list.locator('[aria-posinset="1"] button')).toBeInViewport({ ratio: 1 });
    await scrollToEnd(list);
    await expect(target).toBeInViewport({ ratio: 1 });
    await list.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(list.locator('[aria-posinset="1"] button')).toBeInViewport({ ratio: 1 });
    await field.fill('zoom japanese verdant 16:9');
  }
  expect(errors).toEqual([]);
});

test('AE upload keeps the selected branch separate from Original', async ({ page }) => {
  const errors = await open(page, 'variations=10');
  await variations(page).click();
  await viewVersions(page, 'sunset');
  await page.locator('[data-versions-upload]').click();
  await page.locator('[data-upload-comp="11"]').click();
  await expect(page.getByLabel('Send to')).toHaveValue('p-1/sunset');
  await page.locator('[data-upload-comp="14"]').click();
  await expect(page.getByLabel('Send to')).toHaveValue('p-1/sunset');
  await page.locator('[data-upload-send]').click();
  await expect(page.locator('[data-version="26"]')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('[data-chat-version="26"]')).toContainText('sunset');
  await expect(page.locator('[data-version="17"]')).toBeVisible();
  await variations(page).click();
  await viewVersions(page, 'main');
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '13');
  await expect(page.locator('[data-version="26"]')).toHaveCount(0);
  await page.locator('[data-chat-version="26"] .chat-version-pick').click();
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '26');
  await expect(page.locator('[data-version="17"]')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('opening a variation in After Effects links the next send back to that variation', async ({ page }) => {
  const errors = await open(page, 'variations=10');
  await variations(page).click();
  await viewVersions(page, 'sunset');
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '25');
  await page.locator('[data-player-open]').click();
  await expect(page.locator('[data-player-here]')).toBeVisible({ timeout: 15000 });
  await page.locator('[data-versions-send]').click();
  await expect(page.getByLabel('Send to')).toHaveValue('p-1/sunset');
  await page.getByLabel('Version Name').fill('AE revision');
  await page.locator('[data-upload-send]').click();
  await expect(page.locator('[data-version="26"].picked')).toContainText('AE revision', { timeout: 15000 });
  await expect(page.locator('[data-chat-version="26"]')).toContainText('sunset');
  await variations(page).click();
  await viewVersions(page, 'main');
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '13');
  await expect(page.locator('[data-version="12"]')).toContainText('In After Effects');
  expect(errors).toEqual([]);
});

test('the dock keeps the selected variation, preview and composer usable as it narrows', async ({ page }) => {
  const errors = await open(page, 'variations=10');
  await variations(page).click();
  await select(page, 'bloom');
  const selected = page.locator('[data-variation="bloom"]');
  const movie = page.locator('[data-player-video]');
  await expect(movie).toBeVisible();
  for (const [width, height] of [
    [360, 581],
    [360, 640],
    [240, 320],
    [280, 420],
    [320, 451],
    [320, 520],
    [320, 521],
    [360, 580],
    [360, 720],
    [360, 721],
    [499, 580],
    [500, 320],
    [1000, 720],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(selected).toBeInViewport({ ratio: 0.97 });
    await expect(page.getByRole('searchbox', { name: 'Search variations' })).toBeInViewport({ ratio: 1 });
    await expect(page.locator('[data-chat-send]')).toBeInViewport({ ratio: 1 });
    if (height <= 450 && width < 500) {
      await expect(movie).toBeHidden();
    } else {
      await expect(movie).toBeInViewport({ ratio: 1 });
      expect((await movie.boundingBox())!.height).toBeGreaterThanOrEqual(height === 581 ? 135 : 100);
    }
    if (width === 360 && height === 581) {
      for (const name of ['main', 'bloom', 'cherry', 'citrus']) {
        await expect(page.locator('[data-variation="' + name + '"]')).toBeInViewport({ ratio: 1 });
      }
      await expect(page.locator('[data-player-open]')).toBeInViewport({ ratio: 1 });
    }
  }
  expect(errors).toEqual([]);
});

test('a compact preview shows native controls on hover and plays from the indicated position', async ({ page }) => {
  await open(page, 'variations=10');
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

for (const theme of ['dark', 'light']) {
  test('variations controls fit short, stacked, split and wide panels in ' + theme, async ({ page }) => {
    const errors = await open(page, 'variations=240&theme=' + theme);
    await variations(page).click();
    for (const width of [240, 260, 320, 420, 500, 600, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 560 });
      const header = page.locator('.versions-head');
      await expect(header).toBeVisible();
      const metrics = await header.evaluate((el) => {
        const [first, second] = el.querySelectorAll('.v-tab');
        return {
          gap: second.getBoundingClientRect().left - first.getBoundingClientRect().right,
          overflow: el.scrollWidth - el.clientWidth,
        };
      });
      expect.soft(metrics.gap, String(width)).toBeGreaterThanOrEqual(12);
      expect.soft(metrics.overflow, String(width)).toBeLessThanOrEqual(1);
    }
    await expect(page.getByRole('searchbox', { name: 'Search variations' })).toBeVisible();
    await page.getByRole('searchbox').fill('sunset');
    await expect(page.locator('[data-variation="sunset"]')).toHaveCount(1);
    await expect(page.locator('[data-variation="main"]')).toHaveCount(0);
    for (const [width, height] of [
      [240, 320],
      [260, 366],
      [260, 390],
      [300, 420],
      [320, 451],
      [320, 480],
      [320, 521],
      [360, 581],
      [360, 640],
      [360, 701],
      [360, 980],
      [420, 760],
      [499, 560],
      [500, 320],
      [500, 360],
      [520, 580],
      [600, 700],
      [768, 480],
      [1024, 672],
      [1440, 960],
    ]) {
      await page.setViewportSize({ width, height });
      await expect(page.locator('[data-splitter]')).toHaveAttribute('aria-orientation', width >= 500 ? 'vertical' : 'horizontal');
      await expect(page.locator('[data-chat-send]')).toBeInViewport();
      const stats = await page.evaluate(() => {
        const el = (s: string) => document.querySelector<HTMLElement>(s)!;
        const list = el('.page-scroll'),
          head = el('.versions-head');
        const side = el('[data-side]').getBoundingClientRect();
        return {
          list: list.clientHeight,
          overflow: head.scrollWidth - head.clientWidth,
          bottom: list.getBoundingClientRect().bottom - side.bottom,
          width: document.documentElement.scrollWidth - innerWidth,
          search: el('.variation-find input').getBoundingClientRect().width,
        };
      });
      const info = width + 'x' + height + ': ' + JSON.stringify(stats);
      expect.soft(stats.list, info).toBeGreaterThanOrEqual(36);
      expect.soft(Math.max(stats.width, stats.overflow, stats.bottom), info).toBeLessThanOrEqual(1);
      expect.soft(stats.search, info).toBeGreaterThan(90);
    }
    expect(errors).toEqual([]);
  });
}
