import { expect, test } from '@playwright/test';

test('a project is created, filled, emptied and deleted, and its compositions survive', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto('/panel/index.html?state=blitframe&tab=blitframe&agents=ready&home=projects&loose=1');
  const cards = page.locator('[data-ad-card]');
  const project = page.locator('[data-project-card]').filter({ hasText: 'Juno launch' });
  const loose = page.locator('[data-project-card="loose"]');
  await expect(loose).toContainText('3 compositions');

  await page.locator('[data-projects-new]').click();
  await page.locator('[data-new-project-name]').fill('Juno launch');
  await page.locator('[data-new-project-create]').click();
  await expect(page.locator('[data-home-title]')).toHaveText('Juno launch');
  await expect(page.locator('[data-home-empty]')).toContainText('No compositions yet');

  await page.locator('[data-home-new]').click();
  await expect(page.locator('[data-ad-name]')).toHaveText('Untitled Composition');
  await page.locator('[data-back]').click();
  await expect(cards).toHaveCount(1);

  await page.locator('[data-home-back]').click();
  await loose.click();
  await page.locator('[data-ad-card="p-5"] [data-ad-check]').check();
  await page.locator('[data-ad-card="p-6"] [data-ad-check]').check();
  await page.locator('[data-picked-move]').click();
  await page.locator('[data-move-dialog]').getByRole('radio', { name: 'Juno launch' }).click();
  await page.locator('[data-move-confirm]').click();
  await expect(page.locator('[data-toast]')).toContainText('Moved 2 compositions to Juno launch');
  await expect(cards).toHaveCount(1);
  await page.locator('[data-home-back]').click();
  await expect(project).toContainText('3 compositions');
  await expect(loose).toContainText('1 composition');

  await project.click();
  await expect(cards).toHaveCount(3);
  await cards.first().locator('[data-ad-check]').check();
  await page.locator('[data-picked-all]').click();
  await expect(page.locator('[data-home-picked]')).toContainText('3 selected');
  await page.locator('[data-picked-move]').click();
  await page.locator('[data-move-to="loose"]').click();
  await page.locator('[data-move-confirm]').click();
  await expect(page.locator('[data-toast]')).toContainText('Moved 3 compositions to Other Compositions');
  await expect(page.locator('[data-home-empty]')).toContainText('No compositions yet');

  await page.locator('[data-home-back]').click();
  await expect(project).toContainText('0 compositions');
  await project.locator('[data-project-more]').click();
  await page.locator('[data-project-delete]').click();
  await page.locator('[data-delete-confirm]').click();
  await expect(page.locator('[data-toast]')).toHaveText('Deleted Juno launch');
  await expect(project).toHaveCount(0);
  await expect(loose).toContainText('4 compositions');
  expect(errors).toEqual([]);
});

test('when Blitframe refuses projects, every composition is listed and still works', async ({ page }) => {
  const url = '/panel/index.html?state=blitframe&tab=blitframe&agents=ready&loose=1&foldersRefused=1';
  for (const start of ['&home=projects', '&home=loose', '&home=projects&ad=1', '']) {
    await page.goto(url + start);
    if (start.includes('ad=1')) {
      await expect(page.locator('[data-ad-name]')).toHaveText('Summer Sale 16x9');
      await page.locator('[data-back]').click();
    }
    await expect(page.locator('[data-home-title]')).toHaveText('My Compositions');
    await expect(page.locator('[data-ad-card]')).toHaveCount(7);
    await expect(page.locator('[data-home-unsorted]')).toContainText('Projects aren’t available in After Effects yet.');
    await expect(page.getByText('API key')).toHaveCount(0);
  }
  await page.locator('[data-ad-card="p-5"] [data-ad-card-more]').click();
  await expect(page.locator('[data-ad-card-move]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('[data-home-new]').click();
  await expect(page.locator('[data-chat-input]')).toBeVisible();
  await page.locator('[data-back]').click();
  await expect(page.locator('[data-ad-card]')).toHaveCount(8);
});
