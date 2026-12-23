import { expect, test, type Page } from '@playwright/test';

// The panel's flows in a plain browser against the fakes in src/platform/mock.ts (?state=…). Mock compositions: 11 Summer Sale 16x9,
// 12 Summer Sale 9x16 and 13 Logo sting have destinations (13 also a report); 14 Lower third and 15 Price tag have none.

async function open(page: Page, query: string, size = { width: 880, height: 580 }): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
  await page.setViewportSize(size);
  await page.goto('/panel/index.html?' + query);
  await expect(page.locator('[data-account]')).toBeVisible();
  return errors;
}

const row = (page: Page, id: number) => page.locator(`[data-comp="${id}"]`);
const tick = (page: Page, id: number) => row(page, id).locator('input[type="checkbox"]');
const option = (page: Page, title: string) =>
  page
    .locator('.opt')
    .filter({ has: page.locator('.title', { hasText: new RegExp('^' + title + '$') }) })
    .locator('input');
const ticked = (page: Page) =>
  page.locator('[data-comp] input[type="checkbox"]').evaluateAll((boxes) => boxes.map((b) => (b as HTMLInputElement).checked));

test('exports the ticked composition to its folder and says where it went', async ({ page }) => {
  const errors = await open(page, 'state=export');
  await expect(tick(page, 11)).toBeChecked();
  await page.locator('[data-export-folder]').click();
  await expect(page.locator('[data-run="done"]')).toContainText('Exported locally');
  await expect(page.locator('[data-run="done"]')).toContainText('C:/Work/Summer campaign/Summer Sale 16x9');
  await expect(page.locator('[data-validator]')).toContainText('1 error');
  await page.locator('[data-run-done]').click();
  await expect(row(page, 11)).toContainText('exported just now');
  expect(errors).toEqual([]);
});

test("asks where to save a composition that has none, like Bodymovin's Save dialog", async ({ page }) => {
  await open(page, 'state=export');
  await expect(row(page, 14)).toContainText('Choose a folder');
  await tick(page, 11).uncheck();
  await tick(page, 14).check();
  await page.locator('[data-export-folder]').click();
  await expect(page.locator('[data-run="done"]')).toContainText('C:/Users/You/Desktop');
  await page.locator('[data-run-done]').click();
  await expect(row(page, 14).locator('.comp-dest')).toContainText('C:/Users/You/Desktop');
});

test('lets the fonts be renamed before data.json is written, and keeps the rename for the next composition', async ({ page }) => {
  const errors = await open(page, 'state=fonts');
  const sent: string[] = [];
  page.on('console', (msg) => msg.text().startsWith('mock fonts') && sent.push(msg.text()));
  await tick(page, 12).check();
  await page.locator('[data-export-folder]').click();
  const family = page.locator('[data-font="Recoleta-Black"] [data-font-field="fFamily"]');
  await expect(page.locator('[data-fonts]')).toContainText('Summer Sale 16x9');
  await family.fill('Recoleta Alt');
  await page.locator('[data-fonts-continue]').click();
  await expect(page.locator('[data-fonts]')).toContainText('Summer Sale 9x16');
  await expect(family).toHaveValue('Recoleta Alt');
  await page.locator('[data-fonts-continue]').click();
  await expect(page.locator('[data-run="done"]')).toContainText('Exported locally');
  expect(sent).toHaveLength(2);
  for (const line of sent) expect(line).toContain('"fFamily":"Recoleta Alt"');
  expect(errors).toEqual([]);
});

test('cancelling on the fonts screen stops the export', async ({ page }) => {
  await open(page, 'state=fonts');
  await page.locator('[data-export-folder]').click();
  await page.locator('[data-fonts]').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('[data-run="done"]')).toContainText('stopped');
});

test('stops two compositions from writing over each other', async ({ page }) => {
  await open(page, 'state=export');
  await page.locator('[data-choose-folder="14"]').click();
  await page.locator('[data-choose-folder="15"]').click();
  await tick(page, 11).uncheck();
  await tick(page, 14).check();
  await tick(page, 15).check();
  await page.locator('[data-export-folder]').click();
  await expect(page.locator('[data-clash-notice]')).toBeVisible();
  await expect(page.locator('[data-run]')).toHaveCount(0);
});

test('Include comp name as folder adds a folder named after each composition', async ({ page }) => {
  await open(page, 'state=export');
  const before = await row(page, 12).locator('.tail').getAttribute('title');
  await page.locator('[data-open-project-settings]').click();
  await page.locator('[data-project-setting="compNameAsFolder"] input').check();
  await page.locator('[data-project-close]').click();
  expect(await row(page, 12).locator('.tail').getAttribute('title')).toBe(before + '/Summer Sale 9x16');
});

test('Shift-click ticks and unticks a range', async ({ page }) => {
  await open(page, 'state=export');
  await tick(page, 12).click();
  await tick(page, 15).click({ modifiers: ['Shift'] });
  expect(await ticked(page)).toEqual([true, true, true, true, true]);
  await tick(page, 13).click({ modifiers: ['Shift'] });
  expect(await ticked(page)).toEqual([true, true, false, false, false]);
});

test('shows only the selected compositions, and finds them by name', async ({ page }) => {
  await open(page, 'state=export');
  await page.locator('[data-show-selected]').click();
  await expect(page.locator('[data-comp]')).toHaveCount(1);
  await page.locator('[data-show-selected]').click();
  await expect(page.locator('[data-comp]')).toHaveCount(5);
  await page.getByLabel('Search compositions').fill('logo');
  await expect(page.locator('[data-comp]')).toHaveCount(1);
  await expect(page.locator('[data-comp-list] mark')).toHaveText('Logo');
  await page.getByLabel('Search compositions').press('Escape');
  await expect(page.locator('[data-comp]')).toHaveCount(5);
});

test('asks to save the project before exporting edited gradients', async ({ page }) => {
  await open(page, 'state=save-notice');
  await page.locator('[data-export-folder]').click();
  await expect(page.locator('[data-save-notice]')).toBeVisible();
  await page.getByRole('button', { name: 'Export anyway' }).click();
  await expect(page.locator('[data-run="done"]')).toBeVisible();
});

test('a project that was never saved must be saved before it exports, with no Export anyway', async ({ page }) => {
  await open(page, 'state=never-saved');
  await page.locator('[data-export-folder]').click();
  const notice = page.locator('[data-save-notice]');
  await expect(notice).toContainText('never been saved');
  await expect(notice.getByRole('button', { name: 'Export anyway' })).toHaveCount(0);
  await notice.getByRole('button', { name: 'Save and export' }).click();
  await expect(page.locator('[data-run="done"]')).toContainText('Exported locally');
});

test('cancels an export that is running', async ({ page }) => {
  await open(page, 'state=exporting');
  await page.locator('[data-export-folder]').click();
  await expect(page.locator('[data-run="running"]')).toBeVisible();
  await page.locator('[data-run-cancel]').click();
  await expect(page.locator('[data-run="done"]')).toContainText('Not exported');
});

test('a failed export says what went wrong', async ({ page }) => {
  await open(page, 'state=export-failed');
  await page.locator('[data-export-folder]').click();
  await expect(page.locator('[data-run-item="failed"]')).toContainText('The composition could not be read.');
});

const upload = async (page: Page, comp: number) => {
  await page.locator('[data-home-upload], [data-versions-upload]').first().click();
  await page.locator(`[data-upload-comp="${comp}"]`).click();
  await page.locator('[data-upload-send]').click();
  await expect(page.locator('[data-upload-dialog]')).toHaveCount(0);
};

test('uploads a composition as a new ad, opens it, and the Validator shows what Blitframe found', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe', { width: 1100, height: 700 });
  await upload(page, 15);
  await expect(page.locator('[data-toast]')).toHaveText('Sent Price tag as version 1');
  await expect(page.locator('[data-ad-name]')).toHaveText('Price tag');
  await expect(page.locator('[data-side] [data-version]')).toHaveCount(1);
  await page.locator('[data-validator-toggle]').click();
  await expect(page.locator('[data-validator]')).toContainText('Exported to Blitframe');
  await expect(page.locator('[data-validator]')).toContainText('Recoleta-Black');
});

test('an upload never stops to ask about fonts', async ({ page }) => {
  await open(page, 'state=fonts&tab=blitframe&signedIn=1', { width: 1100, height: 700 });
  await upload(page, 15);
  await expect(page.locator('[data-toast]')).toHaveText('Sent Price tag as version 1');
  await expect(page.locator('[data-fonts]')).toHaveCount(0);
});

test('opens chat immediately, sends the waiting message in the background and keeps the next draft', async ({ page }) => {
  const errors = await open(page, 'state=blitframe&tab=blitframe&agents=ready', { width: 420, height: 640 });
  await upload(page, 15);
  const input = page.locator('[data-chat-input]');
  await expect(page.locator('[data-versions-uploading]')).toBeVisible();
  await input.fill('Change the headline');
  await input.press('Enter');
  await expect(page.locator('[data-chat-wait]')).toBeVisible();
  await expect(input).toHaveValue('');
  await input.fill('Next draft');
  await expect(page.locator('[data-chat-msg="user"]')).toHaveCount(0);
  await page.locator('[data-back]').click();
  await page.locator('[data-ad-uploading]').click();
  await expect(input).toHaveValue('Next draft');
  await expect(page.locator('[data-chat-wait]')).toContainText('Change the headline');
  await page.locator('[data-back]').click();
  await expect(page.locator('[data-toast-action]')).toBeVisible();
  await expect(page.locator('[data-home]')).toBeVisible();
  await expect(page.locator('[data-ad-uploading]')).toHaveCount(0);
  await page.locator('[data-toast-action]').click();
  await expect(input).toHaveValue('Next draft');
  await expect(page.locator('[data-version="1"]')).toBeVisible();
  await expect(page.locator('[data-chat-msg="user"]')).toHaveText('Change the headline');
  expect(errors).toEqual([]);
});

test('cancelling removes a new upload and preserves an existing chat, its attachments and previous version', async ({ page }) => {
  const errors = await open(page, 'state=exporting&signedIn=1&tab=blitframe&agents=ready&linked=1&theme=light', { width: 440, height: 540 });
  await upload(page, 15);
  const cancel = page.locator('[data-versions-upload-cancel]');
  await cancel.click();
  await expect(page.locator('[data-home]')).toBeVisible();
  await expect(page.locator('[data-ad-uploading]')).toHaveCount(0);
  await expect(page.locator('[data-ad-card]')).toHaveCount(4);

  await page.locator('[data-ad-card="p-1"]').click();
  await upload(page, 11);
  const input = page.locator('[data-chat-input]');
  await input.fill('Use the waves behind the headline');
  await page.locator('[data-chat-add]').click();
  await page.locator('[data-chat-add-project]').click();
  await page.getByRole('checkbox', { name: /Waves.mov/ }).check();
  await page.locator('[data-project-files-add]').click();
  await page.locator('[data-back]').click();
  await expect(page.locator('[data-ad-card="p-1"]')).toHaveCount(1);
  await page.locator('[data-ad-uploading]').click();
  await expect(page.locator('[data-chat-file]')).toHaveText('Waves.mov');
  await cancel.click();
  await expect(page.locator('[data-versions-uploading]')).toHaveCount(0);
  await expect(page.locator('[data-version="13"]')).toBeVisible();
  await expect(input).toHaveValue('Use the waves behind the headline');
  await expect(page.locator('[data-chat-file] .spin')).toHaveCount(0);
  await input.press('Enter');
  await expect(page.locator('[data-chat-msg="user"] .pill')).toHaveText('Waves.mov');
  expect(errors).toEqual([]);
});

test('keeps messages on hold after failure, then sends them in order exactly once on retry', async ({ page }) => {
  await open(page, 'state=send-fails&tab=blitframe&agents=ready', { width: 440, height: 720 });
  await upload(page, 15);
  const input = page.locator('[data-chat-input]');
  const side = page.locator('[data-side]');
  const initial = await side.boundingBox();
  await input.fill('Make it blue');
  await input.press('Enter');
  await input.fill('Animate the title');
  await input.press('Enter');
  await page.locator('[data-chat-input]').fill('Keep my draft');
  await page.locator('[data-back]').click();
  const failed = page.locator('[data-ad-uploading]');
  await expect(failed).toContainText('Upload failed');
  await failed.click();
  await expect(page.locator('[data-upload-failure]')).toBeVisible();
  await expect(page.locator('[data-chat-wait]')).toHaveCount(2);
  expect(await side.boundingBox()).toEqual(initial);
  await expect(page.locator('[data-chat-msg="user"]')).toHaveCount(0);
  await page.locator('[data-upload-dismiss]').click();
  await page.getByRole('button', { name: 'Keep chat' }).click();
  await page.locator('[data-upload-retry]').click();
  await expect(page.locator('[data-versions-uploading]')).toBeVisible();
  await expect(page.locator('[data-toast]')).toHaveText('Sent Price tag as version 1');
  await expect(page.locator('[data-ad-name]')).toHaveText('Price tag');
  await expect(page.locator('[data-chat-input]')).toHaveValue('Keep my draft');
  expect(await side.boundingBox()).toEqual(initial);
  await expect(page.locator('[data-chat-msg="user"]')).toHaveText(['Make it blue', 'Animate the title']);
  await expect(page.locator('[data-chat-wait]')).toHaveCount(0);
  await expect(page.locator('[data-run]')).toHaveCount(0);
});

test('discarding a failed new upload explicitly drops its waiting requests without running them', async ({ page }) => {
  await open(page, 'state=send-fails&tab=blitframe&agents=ready');
  await upload(page, 15);
  await page.locator('[data-upload-failure]').waitFor();
  await page.locator('[data-chat-input]').fill('Hold this request');
  await page.locator('[data-chat-send]').click();
  await expect(page.locator('[data-chat-wait]')).toContainText('Hold this request');
  await page.locator('[data-upload-dismiss]').click();
  await page.locator('[data-discard-upload]').click();
  await expect(page.locator('[data-home]')).toBeVisible();
  await expect(page.locator('[data-ad-uploading]')).toHaveCount(0);
  await upload(page, 15);
  await expect(page.locator('[data-chat-wait]')).toHaveCount(0);
  await expect(page.locator('[data-version="1"]')).toBeVisible();
  await expect(page.locator('[data-chat-msg="user"]')).toHaveCount(0);
});

test('a waiting message is removable and a cancelled version restores the others to the draft', async ({ page }) => {
  await open(page, 'state=exporting&signedIn=1&tab=blitframe&agents=ready&linked=1&ad=1');
  await upload(page, 11);
  const input = page.locator('[data-chat-input]');
  await input.fill('Do not send me');
  await input.press('Enter');
  await page.getByRole('button', { name: 'Remove waiting message' }).click();
  await input.fill('Keep this instead');
  await input.press('Enter');
  await page.locator('[data-versions-upload-cancel]').click();
  await expect(input).toHaveValue('Keep this instead');
  await expect(page.locator('[data-chat-msg="user"]')).toHaveCount(0);
  await expect(page.locator('[data-chat-wait]')).toHaveCount(0);
});

test('a composition Blitframe cannot render stops before it is sent, and Send anyway sends it', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&check=problems', { width: 1100, height: 700 });
  await upload(page, 15);
  await expect(page.locator('[data-run-item="failed"]')).toContainText('Exported, not sent');
  await page.locator('[data-validator-toggle]').click();
  await expect(page.locator('[data-validator]')).toContainText('frame rate');
  await page.getByRole('button', { name: 'Send anyway' }).click();
  await expect(page.locator('[data-toast]')).toHaveText('Sent Price tag as version 1');
});

test('after Send anyway, sending again does not stop at the check', async ({ page }) => {
  await open(page, 'state=send-fails&tab=blitframe&check=problems');
  await upload(page, 15);
  await page.getByRole('button', { name: 'Send anyway' }).click();
  await expect(page.locator('[data-run-item="failed"]')).toContainText('could not be reached');
  await page.getByRole('button', { name: 'Send again' }).click();
  await expect(page.locator('[data-toast]')).toHaveText('Sent Price tag as version 1');
});

function publishedFonts(page: Page) {
  const sent: unknown[] = [];
  const prefix = 'mock publish fonts ';
  page.on('console', (msg) => {
    if (msg.text().startsWith(prefix)) sent.push(JSON.parse(msg.text().slice(prefix.length)));
  });
  return sent;
}

test('a font Blitframe lacks is only uploaded with explicit permission', async ({ page }) => {
  const sent = publishedFonts(page);
  await open(page, 'state=blitframe&tab=blitframe&check=font', { width: 680, height: 560 });
  await upload(page, 15);
  const screen = page.locator('[data-font-prompt]');
  await expect(screen.getByRole('listitem')).toHaveText(['Times New Roman Regular']);
  await expect(screen.getByRole('checkbox')).toHaveCount(1);
  await expect(screen.getByText(/workspace default|Suggested|Inter Regular/)).toHaveCount(0);
  const send = screen.getByRole('button', { name: 'Upload font' });
  const consent = screen.getByLabel('I confirm that I have the right to upload and use this font in Blitframe.');
  await expect(consent).not.toBeChecked();
  await expect(send).toBeDisabled();
  await consent.check();
  await expect(send).toBeEnabled();
  await consent.uncheck();
  await expect(send).toBeDisabled();
  await consent.check();
  expect(sent).toEqual([]);
  await send.click();
  await expect(page.locator('[data-toast]')).toHaveText('Sent Price tag as version 1');
  expect(sent).toEqual([{ accepted: true, files: ['TimesNewRomanPSMT'], replacements: {} }]);
});

test('font permission covers the listed files only and resets after cancelling', async ({ page }) => {
  const sent = publishedFonts(page);
  await open(page, 'state=blitframe&tab=blitframe&check=font&many=1', { width: 240, height: 320 });
  await upload(page, 15);
  const screen = page.locator('[data-font-prompt]');
  await expect(screen.getByRole('listitem')).toHaveText(['Times New Roman Regular', 'Gotham Bold', 'Helvetica Light']);
  const consent = screen.getByLabel('I confirm that I have the right to upload and use these fonts in Blitframe.');
  await consent.check();
  await screen.getByRole('button', { name: 'Cancel upload' }).click();
  await upload(page, 15);
  const send = screen.getByRole('button', { name: 'Upload fonts' });
  await expect(send).toBeDisabled();
  await expect(consent).not.toBeChecked();
  await consent.check();
  await send.click();
  await expect(page.locator('[data-toast]')).toContainText('Sent');
  expect(sent).toEqual([{ accepted: true, files: ['TimesNewRomanPSMT', 'Gotham-Bold', 'Helvetica-Light'], replacements: {} }]);
});

test('a changed font file requires fresh permission even with the same name and path', async ({ page }) => {
  const sent = publishedFonts(page);
  await open(page, 'state=blitframe&tab=blitframe&check=changed');
  await upload(page, 15);
  const screen = page.locator('[data-font-prompt]');
  const consent = screen.getByRole('checkbox');
  const send = screen.getByRole('button', { name: 'Upload font' });
  await consent.check();
  await send.click();
  await expect(page.getByText('The available fonts changed. Check them again before uploading.')).toBeVisible();
  await page.getByRole('button', { name: 'Send again' }).click();
  await expect(send).toBeDisabled();
  await expect(consent).not.toBeChecked();
  expect(sent).toEqual([]);
  await consent.check();
  await send.click();
  await expect(page.locator('[data-toast]')).toContainText('Sent');
  expect(sent).toEqual([{ accepted: true, files: ['TimesNewRomanPSMT'], replacements: {} }]);
});

test('a font Blitframe lacks can be replaced without granting upload permission', async ({ page }) => {
  const sent = publishedFonts(page);
  await open(page, 'state=blitframe&tab=blitframe&check=font', { width: 240, height: 320 });
  await upload(page, 15);
  const screen = page.locator('[data-font-prompt]');
  const consent = screen.getByRole('checkbox');
  await consent.check();
  await screen.getByRole('button', { name: 'Replace font' }).click();
  await expect(screen.getByRole('button', { name: /Replacement for Times New Roman Regular/ })).toContainText('Inter Regular');
  await page.keyboard.press('Escape');
  await expect(consent).not.toBeChecked();
  await screen.getByRole('button', { name: 'Replace font' }).click();
  expect(sent).toEqual([]);
  await screen.getByRole('button', { name: 'Use replacement' }).click();
  await expect(page.locator('[data-toast]')).toHaveText('Sent Price tag as version 1');
  expect(sent).toEqual([{ accepted: false, files: [], replacements: { TimesNewRomanPSMT: 'inter-regular' } }]);
});

test('a saved workspace default is ignored in favor of the suggested library face', async ({ page }) => {
  const sent = publishedFonts(page);
  await open(page, 'state=blitframe&tab=blitframe&check=missing&defaultFont=inter-regular');
  await upload(page, 15);
  const pick = page.getByRole('button', { name: /Replacement for Brand/ });
  await expect(pick).toContainText('Montserrat Bold');
  await pick.click();
  await expect(page.getByText('Previously saved face')).toHaveCount(0);
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: 'Use replacement' }).click();
  await expect.poll(() => sent).toEqual([{ accepted: false, files: [], replacements: { 'Brand-Bold': 'montserrat-bold' } }]);
});

test('a missing local font offers a searchable library and records the chosen replacement', async ({ page }) => {
  const sent = publishedFonts(page);
  await open(page, 'state=blitframe&tab=blitframe&check=missing', { width: 360, height: 640 });
  await upload(page, 15);
  const pick = page.getByRole('button', { name: /Replacement for Brand Bold/ });
  await expect(pick).toContainText('Montserrat Bold');
  await expect(page.getByRole('button', { name: 'Upload font' })).toHaveCount(0);
  await pick.click();
  const search = page.getByRole('searchbox', { name: 'Search fonts for Brand Bold' });
  await expect(search).toBeFocused();
  await search.fill('UnknownFace');
  await expect(page.getByText('No matching fonts')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Use font' })).toBeDisabled();
  await search.fill('Inter');
  await page.getByRole('button', { name: 'Inter Bold', exact: true }).click();
  await expect(page.locator('[data-font-prompt]').getByRole('checkbox')).toHaveCount(0);
  await page.getByRole('button', { name: 'Use font' }).click();
  await expect(pick).toContainText('Inter Bold');
  await expect(pick).toBeFocused();
  await page.getByRole('button', { name: 'Use replacement' }).click();
  await expect.poll(() => sent).toEqual([{ accepted: false, files: [], replacements: { 'Brand-Bold': 'inter-bold' } }]);
});

test('mixed fonts send only the approved file and replace the unavailable one', async ({ page }) => {
  const sent = publishedFonts(page);
  await open(page, 'state=blitframe&tab=blitframe&check=mixed');
  await upload(page, 15);
  const screen = page.locator('[data-font-prompt]');
  await expect(screen.getByRole('listitem')).toHaveText(['Times New Roman Regular']);
  const next = screen.getByRole('button', { name: 'Continue' });
  await expect(next).toBeDisabled();
  await screen.getByRole('checkbox').check();
  await next.click();
  await expect(screen.getByRole('button', { name: /Replacement for/ })).toHaveCount(1);
  await expect(screen.getByRole('button', { name: /Replacement for Brand Bold/ })).toContainText('Montserrat Bold');
  expect(sent).toEqual([]);
  await screen.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(page.locator('[data-toast]')).toContainText('Sent');
  expect(sent).toEqual([{ accepted: true, files: ['TimesNewRomanPSMT'], replacements: { 'Brand-Bold': 'montserrat-bold' } }]);
});

test('a check that cannot reach Blitframe lets the upload go ahead', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&check=offline', { width: 1100, height: 700 });
  await upload(page, 15);
  await expect(page.locator('[data-toast]')).toHaveText('Sent Price tag as version 1');
});

test('a closed browser tab can be cancelled or restarted from the narrow panel', async ({ page }) => {
  await open(page, 'state=connecting&tab=blitframe', { width: 240, height: 320 });
  await page.locator('[data-signin-cancel]').click();
  await page.locator('[data-signin-button]').click();
  await page.locator('[data-signin-retry]').click();
  await expect(page.locator('[data-home]')).toBeVisible();
});

test('signed out, the Blitframe tab asks to sign in, then lists the ads', async ({ page }) => {
  await open(page, 'state=export&tab=blitframe');
  await expect(page.locator('[data-home]')).toHaveCount(0);
  await page.locator('[data-signin-button]').click();
  await expect(page.locator('[data-ad-card]')).toHaveCount(4);
});

test('From Composition separates a failed AE read from an empty project and offers recovery', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&projectReadError=1');
  await page.locator('[data-home-upload]').click();
  const dialog = page.locator('[data-upload-dialog]');
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await expect(dialog.locator('[data-upload-send]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await open(page, 'state=empty&tab=blitframe&signedIn=1');
  await page.locator('[data-home-upload]').click();
  await expect(dialog.getByRole('button', { name: 'Refresh' })).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.locator('[data-version-name]')).toHaveCount(0);
});

test('From Composition on home creates a separate project even when the AE composition is linked', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready', { width: 440, height: 540 });
  await page.locator('[data-home-upload]').click();
  const dialog = page.locator('[data-upload-dialog]');
  await expect(page.locator('[data-upload-comp="11"]')).toHaveAttribute('aria-checked', 'true');
  await expect(dialog).toHaveAttribute('data-upload-target', 'new');
  await expect(dialog.getByRole('combobox')).toHaveCount(0);
  const name = dialog.getByLabel('Composition Name');
  await expect(name).toHaveValue('Summer Sale 16x9');
  await name.fill('Summer Sale alternate');
  await name.press('Enter');
  await expect(page.locator('[data-ad-name]')).toHaveText('Summer Sale alternate');
  await expect(page.locator('[data-chat-input]')).toBeVisible();
  await expect(page.locator('[data-version="1"]')).toBeVisible();
  await expect(page.locator('[data-version]')).toHaveCount(1);
  await page.locator('[data-back]').click();
  await expect(page.locator('[data-ad-card]')).toHaveCount(5);
  await page.locator('[data-ad-card="p-1"]').click();
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '13');
});

test('a stale link can be bypassed without changing the local composition', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&ad=1');
  await page.locator('[data-versions-upload]').click();
  const dialog = page.locator('[data-upload-dialog]');
  await expect(dialog).toHaveAttribute('data-upload-target', 'p-1');
  await dialog.getByLabel('Send to').selectOption('new');
  await expect(dialog).toHaveAttribute('data-upload-target', 'new');
  await expect(dialog.locator('[data-upload-send]')).toBeEnabled();
  await dialog.locator('[data-upload-send]').click();
  await expect(page.locator('[data-toast]')).toContainText('version 1');
});

test('From Composition on home starts at version one even with an identical project name', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe', { width: 240, height: 320 });
  await page.locator('[data-home-upload]').click();
  const dialog = page.locator('[data-upload-dialog]');
  const name = dialog.getByLabel('Composition Name');
  await name.fill('Alternate');
  await page.locator('[data-upload-comp="14"]').click();
  await expect(name).toHaveValue('Lower third');
  await page.locator('[data-upload-comp="11"]').click();
  await expect(name).toHaveValue('Summer Sale 16x9');
  await expect(dialog).toHaveAttribute('data-upload-target', 'new');
  await dialog.getByRole('button', { name: 'Create Composition' }).click();
  await expect(page.locator('[data-toast]')).toContainText('as version 1');
  await expect(page.locator('[data-version]')).toHaveCount(1);
  await page.locator('[data-back]').click();
  await expect(page.locator('[data-ad-card]').filter({ hasText: 'Summer Sale 16x9' })).toHaveCount(2);
});

test('failed versions stop loading and retry the current composition', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&ad=1&versionsFail=1', { width: 620, height: 760 });
  const side = page.locator('[data-side]');
  await expect(side.getByRole('alert')).toContainText('Couldn’t load versions');
  await expect(side.locator('[data-versions-loading]')).toHaveCount(0);
  await side.getByRole('button', { name: 'Retry' }).click();
  await expect(side.locator('[data-version="13"]')).toBeVisible();
  await expect(side.getByRole('alert')).toHaveCount(0);
});

test('an upload from an open ad adds its next version', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&ad=1', { width: 1100, height: 700 });
  await page.locator('[data-versions-upload]').click();
  await page.locator('[data-upload-comp="14"]').click();
  await expect(page.locator('[data-upload-dialog]')).toHaveAttribute('data-upload-target', 'p-1');
  await page.getByRole('button', { name: 'Add Version' }).click();
  await expect(page.locator('[data-versions-uploading]')).toBeVisible();
  await expect(page.locator('[data-toast]')).toHaveText('Sent Lower third as version 14');
});

test('the shortcut names and uploads the composition from the open ad as its next version', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&ad=1', { width: 1100, height: 700 });
  await expect(page.locator('[data-versions-send]')).toHaveAttribute('title', 'Add a version from Summer Sale 16x9');
  await page.locator('[data-versions-send]').click();
  const input = page.getByLabel('Version Name');
  await expect(input).toHaveValue('Summer Sale 16x9');
  await input.fill('   ');
  await expect(page.locator('[data-upload-send]')).toBeDisabled();
  await input.fill('Client review');
  await input.press('Enter');
  await expect(page.locator('[data-upload-dialog]')).toHaveCount(0);
  await expect(page.locator('[data-toast]')).toHaveText('Sent Client review as version 14');
});

test('inside one ad, a composition from another ad goes back to its own, and Enter uploads it', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1', { width: 1100, height: 700 });
  await page.locator('[data-ad-card="p-2"]').click();
  await expect(page.locator('[data-versions-send]')).toHaveCount(0);
  await page.locator('[data-versions-upload]').click();
  await expect(page.locator('[data-upload-comp="11"]')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('[data-upload-dialog]')).toHaveAttribute('data-upload-target', 'p-1');
  await page.locator('[data-upload-comp="14"]').click();
  await expect(page.locator('[data-upload-dialog]')).toHaveAttribute('data-upload-target', 'p-2');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-upload-dialog]')).toHaveCount(0);
  await expect(page.locator('[data-toast]')).toContainText('Sent Lower third as version');
});

test('the compositions header shrinks search and keeps readable actions on one line', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&many=1&agents=ready', { width: 880, height: 480 });
  await expect(page.locator('[data-ad-card]').first()).toBeVisible();
  const home = page.locator('[data-home]');
  const from = home.getByRole('button', { name: 'From Composition' });
  const create = home.getByRole('button', { name: 'New Composition' });
  const search = home.getByRole('searchbox');
  const searchWidth = () => search.evaluate((el) => el.getBoundingClientRect().width);
  const wide = await searchWidth();
  for (const width of [628, 580, 579, 440, 420, 419, 390, 360, 359, 320, 300, 240, 236]) {
    await page.setViewportSize({ width, height: width <= 240 ? 320 : 480 });
    const compact = width < 580;
    await expect(home.locator('[data-home-title]')).toBeVisible();
    await expect(from.getByText(compact ? 'From Comp' : 'From Composition', { exact: true })).toBeVisible();
    await expect(create.getByText(compact ? 'New Comp' : 'New Composition', { exact: true })).toBeVisible();
    const sizes = await home.evaluate((el) => ({
      overflow: el.scrollWidth - el.clientWidth,
      tops: Array.from(el.querySelectorAll('.home-head input, .home-head button'), (c) => c.getBoundingClientRect().top),
    }));
    expect(sizes.overflow).toBe(0);
    expect(new Set(sizes.tops).size).toBe(1);
    // At minimum width the magnifier disappears. Measure the room left for text in either layout.
    const textWidth = await search.evaluate((el) => {
      const style = getComputedStyle(el);
      return el.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 2;
    });
    expect(textWidth, 'Search text at ' + width + 'px').toBeGreaterThanOrEqual(44);
    if (width === 628) expect(await searchWidth()).toBeLessThan(wide);
  }
  await from.click();
  const dialog = page.getByRole('dialog', { name: 'From Composition' });
  await expect(dialog.getByRole('button', { name: 'Create Composition' })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await create.click();
  await expect(page.locator('[data-chat-input]')).toBeVisible();
});

test('home lists the ads, marks the one from After Effects, and New Composition opens an empty ad to describe', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready', { width: 1100, height: 700 });
  await expect(page.locator('[data-ad-card="p-1"]')).toContainText('In After Effects');
  await expect(page.locator('[data-ad-card="p-4"]')).toContainText('No versions yet');
  await page.locator('[data-home-new]').click();
  await expect(page.locator('[data-chat-start]')).toContainText('What should Untitled Composition be?');
  await expect(page.locator('[data-chat-input]')).toBeFocused();
  await page.keyboard.type('A 6-second winter promo for boots');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-ad-name]')).toHaveText('A 6-second winter promo for boots');
  await page.locator('[data-back]').click();
  await expect(page.locator('[data-ad-card]').first()).toContainText('A 6-second winter promo for boots');
});

test('the newest version plays on the right and opens in After Effects', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&ad=1', { width: 1100, height: 700 });
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '13');
  await expect(page.locator('[data-version="13"]')).toContainText('New');
  await expect(page.locator('[data-version="12"]')).toContainText('In After Effects');
  await expect(page.locator('[data-version="11"]')).toContainText("Can't render: Image background.jpg is missing");
  await expect(page.locator('[data-player-video], [data-player-download]')).toBeVisible({ timeout: 15_000 });
  await page.locator('[data-player-open]').click();
  await expect(page.locator('[data-toast]')).toHaveText('Version 13 is open in After Effects');
  await expect(page.locator('[data-player-here]')).toBeVisible();
});

test('a version can replace the composition from its ad', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&ad=1', { width: 1100, height: 700 });
  await page.locator('[data-player-open-more]').click();
  await expect(page.locator('[data-open-menu]')).toContainText('Replace Summer Sale 16x9');
  await page.locator('[data-open-replace]').click();
  await expect(page.locator('[data-toast]')).toHaveText('Version 13 replaced Summer Sale 16x9');
  await expect(page.locator('[data-version="13"]')).toContainText('In After Effects');
});

test('a version that cannot render says why instead of offering a video', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&ad=1', { width: 1100, height: 700 });
  await page.locator('[data-version="11"] [data-version-select]').click();
  await expect(page.locator('[data-player]')).toContainText("Can't render: Image background.jpg is missing");
  await expect(page.locator('[data-player-render]')).toHaveCount(0);
});

test('in a narrow panel the versions sit above the chat', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready&ad=1', { width: 440, height: 700 });
  await expect(page.locator('[data-version]')).toHaveCount(3);
  await expect(page.locator('[data-chat-input]')).toBeVisible();
});

for (const [plan, message] of [
  ['Free', "on Free, which doesn't store files"],
  ['Trial', 'more than the'],
]) {
  test(`a ${plan} plan stops an upload before it starts`, async ({ page }) => {
    await open(page, 'state=blitframe&tab=blitframe&plan=' + plan);
    await upload(page, 15);
    await expect(page.locator('[data-run-item="failed"]')).toContainText(message);
  });
}

test('settings belong to each composition, and Cancel throws changes away', async ({ page }) => {
  await open(page, 'state=export');
  await page.locator('[data-comp-settings="11"]').click();
  await option(page, 'Hidden').check();
  await page.locator('[data-settings-save]').click();
  await page.locator('[data-comp-settings="11"]').click();
  await expect(option(page, 'Hidden')).toBeChecked();
  await option(page, 'Guides').check();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.locator('[data-comp-settings="11"]').click();
  await expect(option(page, 'Guides')).not.toBeChecked();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.locator('[data-comp-settings="12"]').click();
  await expect(option(page, 'Hidden')).not.toBeChecked();
});

test('remembered settings apply to the selected compositions', async ({ page }) => {
  await open(page, 'state=export');
  await expect(page.locator('[data-apply-settings]')).toBeDisabled();
  await page.locator('[data-comp-settings="11"]').click();
  await option(page, 'Hidden').check();
  await page.getByRole('button', { name: 'Remember settings' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await tick(page, 11).uncheck();
  await tick(page, 14).check();
  await page.locator('[data-apply-settings]').click();
  await page.locator('[data-comp-settings="14"]').click();
  await expect(option(page, 'Hidden')).toBeChecked();
});

test('images are never compressed and original assets are always copied', async ({ page }) => {
  await open(page, 'state=export');
  await page.locator('[data-comp-settings="11"]').click();
  await expect(option(page, 'Copy original assets')).toBeChecked();
  await expect(option(page, 'Copy original assets')).toBeDisabled();
  await expect(page.getByText('compression', { exact: false })).toHaveCount(0);
});

test('Split asks how many seconds per file', async ({ page }) => {
  await open(page, 'state=export');
  await page.locator('[data-comp-settings="11"]').click();
  await expect(page.getByText('Seconds per file')).toHaveCount(0);
  await page.locator('[data-mode="split"]').click();
  await expect(page.getByText('Seconds per file')).toBeVisible();
});

test('Use AE location and a custom location exclude each other', async ({ page }) => {
  await open(page, 'state=export');
  await page.locator('[data-open-project-settings]').click();
  await page.locator('[data-project-setting="useAeLocation"] input').check();
  await page.locator('[data-project-setting="useCustomLocation"] input').check();
  await expect(page.locator('[data-project-setting="useAeLocation"] input')).not.toBeChecked();
  await expect(page.locator('.folder-line')).toContainText('C:/Projects/summer-sale');
});

test("opens a composition's report from its Report link, and Close goes back to the list", async ({ page }) => {
  await open(page, 'state=export');
  await page.locator('[data-open-report="13"]').click();
  await expect(page.locator('#view-report')).toContainText('Headline');
  await expect(page.locator('#view-report')).toContainText('Bg');
  await page.locator('[data-report-close]').click();
  await expect(page.locator('#view-report')).toHaveCount(0);
  await expect(row(page, 13)).toBeVisible();
});

test('Export saves only to this computer, signed in or not', async ({ page }) => {
  for (const query of ['state=export&signedIn=0', 'state=blitframe']) {
    await open(page, query);
    await expect(page.locator('#view-export [data-export-blitframe]')).toHaveCount(0);
    await expect(page.locator('[data-export-folder]')).toHaveText('Export');
    await expect(page.locator('[data-export-folder]')).toHaveClass(/primary/);
  }
});

test('with nothing ticked, Export keeps its green, only faded', async ({ page }) => {
  await open(page, 'state=export');
  await tick(page, 11).uncheck();
  const css = (selector: string, prop: string) => page.locator(selector).evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);
  await expect(page.locator('[data-export-folder]')).toBeDisabled();
  expect(await css('[data-export-folder]', 'background-color')).not.toBe(await css('[data-refresh]', 'background-color'));
  expect(await css('[data-export-folder]', 'opacity')).toBe('0.45');
});

test('imports a project folder and can take it out again', async ({ page }) => {
  await open(page, 'state=import');
  await page.locator('[data-import-local]').click();
  await page.locator('[data-import-folder]').click();
  await expect(page.locator('[data-import-log]')).toContainText('Imported Summer Sale 16x9');
  await expect(page.locator('[data-import-log]')).toContainText('1 of 2 files missing');
  await expect(page.locator('[data-open-composition]')).toBeEnabled();
  await page.locator('[data-remove-import]').click();
  await expect(page.locator('[data-import-log]')).toContainText('Removed Summer Sale 16x9');
  await expect(page.locator('[data-open-composition]')).toBeDisabled();
});

test('the chat sends a message, folds its steps, and offers the version the agent made', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready&ad=1', { width: 1100, height: 700 });
  await page.locator('[data-chat-input]').fill('Change the headline to Winter Edition');
  await page.locator('[data-chat-input]').press('Enter');
  await expect(page.locator('[data-chat-msg="user"]')).toHaveText('Change the headline to Winter Edition');
  await expect(page.locator('[data-chat-msg="agent"] strong').first()).toHaveText('Version 14');
  await expect(page.locator('[data-chat-msg="agent"] li')).toHaveCount(2);
  await expect(page.locator('[data-chat-steps="folded"]')).toContainText('2 steps · Saved V14');
  await page.locator('[data-chat-steps="folded"]').click();
  await expect(page.locator('[data-step="blitframe_inspect_layers"]')).toHaveText('Read its layers');
  await expect(page.locator('[data-toast]')).toHaveText('Version 14 is ready');
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '14');
  await expect(page.locator('[data-player]')).toContainText('Rendering version 14');
  await expect(page.locator('[data-player-video], [data-player-download]')).toBeVisible({ timeout: 15_000 });
  await page.locator('[data-chat-version="14"] [data-chat-replace-version]').click();
  await expect(page.locator('[data-toast]')).toHaveText('Version 14 replaced Summer Sale 16x9');
  await expect(page.locator('[data-chat-version="14"]')).toContainText('In After Effects');
  await expect(page.locator('[data-chat-msg="user"]')).toHaveText('Change the headline to Winter Edition');
});

test('a version that fails to open goes back to the chat in one click', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready&ad=1&importFails=1', { width: 1100, height: 700 });
  await page.locator('[data-player-open]').click();
  await page.locator('[data-import-back]').click();
  await expect(page.locator('[data-chat-input]')).toBeVisible();
});

test('a chat keeps working after its ad is left, and says on its card and the other ad when its version is ready', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1&turnMs=1500', { width: 1100, height: 700 });
  await page.locator('[data-chat-input]').fill('Make it winter');
  await page.locator('[data-chat-input]').press('Enter');
  await expect(page.locator('[data-chat-stop]')).toBeVisible();
  await page.locator('[data-back]').click();
  await expect(page.locator('[data-ad-card="p-1"]')).toContainText('Working…');
  await page.locator('[data-ad-card="p-2"]').click();
  await expect(page.locator('[data-ad-others]')).toHaveText('1 working');
  await expect(page.locator('[data-ad-others]')).toHaveText('1 ready', { timeout: 10_000 });
  await expect(page.locator('[data-toast]')).toContainText('Version 14 of Summer Sale 16x9 is ready');
  await page.locator('[data-toast-action]').click();
  await expect(page.locator('[data-ad-name]')).toHaveText('Summer Sale 16x9');
  await expect(page.locator('[data-chat-version="14"]')).toBeVisible();
});

test('a message sent while the agent works updates the turn immediately', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1&turnMs=1500', { width: 1100, height: 700 });
  await page.locator('[data-chat-input]').fill('First');
  await page.locator('[data-chat-input]').press('Enter');
  await expect(page.locator('[data-chat-stop]')).toBeVisible();
  await page.locator('[data-chat-input]').fill('Second');
  await page.locator('[data-chat-input]').press('Enter');
  await expect(page.locator('[data-chat-queued]')).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator('[data-chat-msg="user"]')).toHaveText(['First', 'Second']);
});

test('a correction reaches Claude during the current turn', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1&turnMs=60000', { width: 1100, height: 700 });
  await page.locator('[data-chat-input]').fill('First');
  await page.locator('[data-chat-input]').press('Enter');
  await expect(page.locator('[data-chat-steps]')).toBeVisible();
  await page.locator('[data-chat-input]').fill('Make it blue instead');
  await page.locator('[data-chat-input]').press('Enter');
  await expect(page.locator('[data-chat-queued]')).toHaveCount(0);
  await expect(page.locator('[data-chat-msg="user"]')).toHaveText(['First', 'Make it blue instead']);
  await expect(page.locator('[data-chat-msg="agent"]')).toContainText(/Noted: .*Make it blue instead/);
  await expect(page.locator('[data-chat-stop]')).toBeVisible();
});

test('a correction stops ChatGPT and resumes with the new message', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1&turnMs=60000', { width: 1100, height: 700 });
  await page.locator('[data-chat-agent]').click();
  await page.locator('[data-pick-agent="codex"]').click();
  await page.locator('[data-chat-agent]').click();
  await page.locator('[data-chat-input]').fill('First');
  await page.locator('[data-chat-input]').press('Enter');
  await expect(page.locator('[data-chat-steps]')).toBeVisible();
  await page.locator('[data-chat-input]').fill('Make it blue instead');
  await page.locator('[data-chat-input]').press('Enter');
  await expect(page.locator('[data-chat-queued]')).toHaveCount(0);
  await expect(page.locator('[data-chat-msg="user"]')).toHaveText(['First', 'Make it blue instead']);
  await expect(page.locator('[data-chat-stop]')).toBeVisible();
});

test('a file added with + goes to Blitframe and the agent is told where it is', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1', { width: 1100, height: 700 });
  await page.locator('[data-chat-add]').click();
  await page.locator('[data-chat-add-computer]').click();
  await expect(page.locator('[data-chat-file]')).toHaveText('logo.png');
  await expect(page.locator('[data-chat-file] .spin')).toHaveCount(0);
  await page.locator('[data-chat-input]').fill('Use this logo');
  await page.locator('[data-chat-input]').press('Enter');
  await expect(page.locator('[data-chat-msg="user"]')).toContainText('Use this logo');
  await expect(page.locator('[data-chat-msg="user"] .pill')).toHaveText('logo.png');
});

test('chat and versions share a row down to 500px and keep the draft and divider when resized', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&linked=1&ad=1', { width: 590, height: 952 });
  const divider = page.locator('[data-splitter]');
  const input = page.locator('[data-chat-input]');
  const versions = page.locator('[data-side]');
  await input.fill('Keep this draft');
  const start = (await divider.boundingBox())!;
  await page.mouse.move(start.x, start.y + 80);
  await page.mouse.down();
  await page.mouse.move(start.x + 24, start.y + 80);
  await page.mouse.up();
  await expect.poll(async () => (await divider.boundingBox())!.x).toBe(start.x + 24);
  for (const width of [520, 500, 499, 440, 590]) {
    await page.setViewportSize({ width, height: 610 });
    const split = width >= 500;
    await expect(divider).toHaveAttribute('aria-orientation', split ? 'vertical' : 'horizontal');
    const side = (await versions.boundingBox())!;
    const box = (await input.boundingBox())!;
    if (split) {
      expect(side.width).toBeGreaterThanOrEqual(240);
      expect(box.x + box.width).toBeLessThan(side.x);
    } else {
      expect(side.y + side.height).toBeLessThan(box.y);
    }
    await expect(input).toHaveValue('Keep this draft');
    await expect(page.locator('[data-chat-send]')).toBeInViewport({ ratio: 1 });
  }
  expect((await divider.boundingBox())!.x).toBe(start.x + 24);
  await divider.dblclick();
  await expect.poll(async () => (await divider.boundingBox())!.x).toBe(start.x);
  await page.setViewportSize({ width: 500, height: 320 });
  await page.locator('[data-player-open-more]').click();
  await expect(page.locator('[data-open-menu]')).toBeInViewport({ ratio: 1 });
});

test('the render action fits the short docked preview when a version has no video', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1&noVideo=1', { width: 440, height: 480 });
  await expect(page.locator('[data-player-render]')).toBeEnabled();
  for (const height of [380, 420, 480, 521, 560, 640]) {
    await page.setViewportSize({ width: 440, height });
    await expect(page.locator('[data-player-render]')).toBeInViewport({ ratio: 1 });
  }
});

test('a small dock keeps the message tools reachable with corrections, attachments and long text', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1&turnMs=60000', { width: 236, height: 320 });
  const input = page.locator('[data-chat-input]');
  for (const text of ['Make it winter', 'Use more snow', 'Cooler colours']) {
    await input.fill(text);
    await input.press('Enter');
  }
  await expect(page.locator('[data-chat-msg="user"]')).toHaveCount(3);
  await page.locator('[data-chat-add]').click();
  await page.locator('[data-chat-add-computer]').click();
  await input.fill('Long description of this composition. '.repeat(60));
  for (const selector of ['[data-chat-file]', '[data-chat-input]', '[data-chat-send]', '[data-chat-agent]', '[data-chat-add]']) {
    await expect(page.locator(selector)).toBeInViewport({ ratio: 1 });
  }
  await page.locator('[data-chat-agent]').click();
  await expect(page.locator('[data-chat-picker]')).toBeInViewport({ ratio: 1 });
});

test('the project file picker adds only selected source files across searches', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1', { width: 320, height: 540 });
  await page.locator('[data-chat-add]').click();
  await page.locator('[data-chat-add-project]').click();
  const dialog = page.locator('[data-project-files]');
  await expect(dialog.getByRole('checkbox')).toHaveCount(3);
  await dialog.getByRole('searchbox').fill('Unused');
  await dialog.getByRole('checkbox', { name: /Waves.mov/ }).check();
  await dialog.getByRole('searchbox').fill('Audio');
  await dialog.getByRole('checkbox', { name: /Theme.wav/ }).check();
  await expect(page.locator('[data-chat-file]')).toHaveCount(0);
  await dialog.locator('[data-project-files-add]').click();
  await expect(page.locator('[data-chat-file]')).toHaveText(['Waves.mov', 'Theme.wav']);
  await expect(page.locator('[data-chat-file] .spin')).toHaveCount(0);
  await page.locator('[data-chat-input]').fill('Use this clip and audio');
  await page.locator('[data-chat-input]').press('Enter');
  await expect(page.locator('[data-chat-msg="user"] .pill')).toHaveText(['Waves.mov', 'Theme.wav']);
});

test('project footage can be previewed, selected and reviewed before attaching anything', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1', { width: 440, height: 600 });
  await page.locator('[data-chat-add]').click();
  await page.locator('[data-chat-add-project]').click();
  const dialog = page.locator('[data-project-files]');
  const inspector = dialog.locator('[data-file-inspector]');
  await expect(dialog.getByRole('searchbox')).toBeFocused();
  const logo = dialog.getByRole('button', { name: 'Preview logo.png' });
  await expect.poll(() => logo.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await logo.click();
  await expect(inspector).toContainText('PNG · 512×288');
  await expect(inspector).toContainText('C:/Projects/brand/logo.png');
  await inspector.getByRole('checkbox').check();
  await page.keyboard.press('Escape');
  await expect(logo).toBeFocused();
  await expect(dialog.getByRole('checkbox', { name: /logo.png/ })).toBeChecked();
  const clip = dialog.getByRole('button', { name: 'Preview Waves.mov' });
  await expect(clip.locator('video')).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => clip.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);
  await clip.click();
  await expect(inspector.locator('video[controls]')).toHaveJSProperty('paused', true);
  await expect(inspector).toContainText('MOV · 1920×1080 · 0:13');
  await dialog.locator('[data-files-back]').click();
  await dialog.getByRole('button', { name: 'Preview Theme.wav' }).click();
  await expect(inspector).toContainText('Preview unavailable');
  await expect(inspector).toContainText('WAV · 0:35');
  await expect(page.locator('[data-chat-file]')).toHaveCount(0);
  await dialog.locator('[data-project-files-add]').click();
  await expect(page.locator('[data-chat-file]')).toHaveText('logo.png');
  await expect(page.locator('.chat-file-thumb img')).toBeVisible();
});

test('the upload dialog lists every composition, including those used inside others', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready&ad=1', { width: 1100, height: 700 });
  await page.locator('[data-versions-upload]').click();
  await expect(page.locator('[data-upload-comp]')).toHaveCount(5);
});

test('Escape closes the upload dialog without stopping a running chat', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1&turnMs=60000', { width: 1100, height: 700 });
  await page.locator('[data-chat-input]').fill('First');
  await page.locator('[data-chat-input]').press('Enter');
  await expect(page.locator('[data-chat-stop]')).toBeVisible();
  await page.locator('[data-versions-upload]').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-upload-dialog]')).toHaveCount(0);
  await expect(page.locator('[data-chat-stop]')).toBeVisible();
  await page.locator('[data-chat-input]').press('Escape');
  await expect(page.locator('[data-chat-stop]')).toHaveCount(0);
});

test('a chat that After Effects closed on offers to continue', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1&cut=1', { width: 1100, height: 700 });
  await expect(page.locator('[data-chat-cut]')).toBeVisible();
  await page.locator('[data-chat-continue]').click();
  await expect(page.locator('[data-chat-msg="user"]').last()).toHaveText('Continue');
  await expect(page.locator('[data-chat-cut]')).toHaveCount(0);
});

test('one menu chooses the agent, model and effort, and the chip names the agent and model', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready&ad=1');
  await page.locator('[data-chat-agent]').click();
  await page.locator('[data-pick-agent="claude"]').click();
  await page.locator('[data-pick-model="claude-opus-5-5"]').click();
  await page.locator('[data-pick-effort="high"]').click();
  await expect(page.locator('[data-pick-effort="high"]')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('[data-chat-agent]')).toHaveText('Claude · Opus 5.5');
});

test('effort is Medium until another is picked', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready&ad=1');
  await page.locator('[data-chat-agent]').click();
  await expect(page.locator('[data-pick-effort="medium"]')).toHaveAttribute('aria-checked', 'true');
  await page.locator('[data-pick-effort="high"]').click();
  await expect(page.locator('[data-pick-effort="medium"]')).toHaveAttribute('aria-checked', 'false');
});

test("the agent's error shows in the chat", async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready&chat=fails&ad=1');
  await page.locator('[data-chat-input]').fill('Hello');
  await page.locator('[data-chat-send]').click();
  await expect(page.locator('[data-chat-msg="error"]')).toContainText('not supported');
});

test('Import works on this computer only, signed in or not', async ({ page }) => {
  for (const query of ['state=import&signedIn=0', 'state=import']) {
    await open(page, query);
    await expect(page.locator('#view-import [data-import-blitframe]')).toHaveCount(0);
    await expect(page.locator('[data-import-local]')).toBeEnabled();
  }
});

for (const width of [880, 560, 440, 400, 340, 300, 280, 240, 236]) {
  test(`every tab can be reached at ${width}px`, async ({ page }) => {
    await open(page, 'state=blitframe', { width, height: 560 });
    const bar = page.getByRole('banner');
    await expect(bar.getByRole('img', { name: 'Blitframe' })).toBeInViewport({ ratio: 1 });
    await expect(bar.locator('[data-account-menu]')).toBeInViewport({ ratio: 1 });
    for (const id of ['import', 'blitframe', 'export']) {
      await page.locator('#tab-' + id).click();
      await expect(page.locator('#tab-' + id)).toHaveText(/Blitframe|Comps|Export|Import/);
      await expect(page.locator('#view-' + id)).toBeVisible();
      if (width < 520) await expect(page.locator('#tab-' + id)).toHaveAttribute('title', /.+/);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
}

test('the workspace name stays visible in a narrow panel', async ({ page }) => {
  await open(page, 'state=blitframe', { width: 340, height: 560 });
  await expect(page.locator('[data-account-menu] .name')).toBeVisible();
  await open(page, 'state=export', { width: 500, height: 560 });
  await expect(page.locator('[data-account-menu] .name')).toHaveText('Not connected');
});

test('the account menu switches workspace and disconnects, and Escape closes it', async ({ page }) => {
  await open(page, 'state=blitframe');
  await page.locator('[data-account-menu]').click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.locator('[data-account-menu]').click();
  await page.mouse.click(10, 200);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.locator('[data-account-menu]').click();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.locator('[data-account-menu]').click();
  await page.locator('[data-switch-workspace]').click();
  await expect(page.locator('[data-account-menu]')).toContainText('Client work');
  await page.locator('[data-account-menu]').click();
  await page.locator('[data-disconnect]').click();
  await expect(page.locator('[data-account]')).toHaveAttribute('data-status', 'signedOut');
});

test('says when a newer version is out', async ({ page }) => {
  await page.addInitScript(() => {
    window.open = (url) => {
      document.documentElement.dataset.opened = String(url);
      return null;
    };
  });
  await open(page, 'state=export&update=1.0.1');
  await expect(page.locator('[data-update-dot]')).toBeVisible();
  const notice = page.locator('[data-notice]');
  await expect(notice).toContainText('1.0.1');
  await notice.getByRole('button', { name: 'Download' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-opened', /releases\/latest\/download\/Blitframe-AE\.zxp$/);
  await expect(notice).toHaveCount(0);
});

test('a new version pops up until it is dismissed, once for each version', async ({ page }) => {
  await open(page, 'state=export&update=1.0.1');
  const notice = page.locator('[data-notice]');
  await notice.getByRole('button', { name: 'Dismiss' }).click();
  await expect(notice).toHaveCount(0);
  await open(page, 'state=export&update=1.0.1&updateSeen=1.0.1');
  await expect(page.locator('[data-update-dot]')).toBeVisible();
  await expect(notice).toHaveCount(0);
  await open(page, 'state=export&update=1.0.2&updateSeen=1.0.1');
  await expect(notice).toContainText('1.0.2');
});

test('a connection error floats over the screen and can be dismissed', async ({ page }) => {
  await open(page, 'state=connect-error');
  await expect(page.locator('[data-notice="error"]')).toContainText('You declined the connection.');
  await page.locator('[data-notice]').getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.locator('[data-notice]')).toHaveCount(0);
});

test('a project with no compositions says what to do', async ({ page }) => {
  await open(page, 'state=empty');
  await expect(page.locator('[data-export-empty]')).toContainText('No composition to export');
});

test('the panel claims no keyboard shortcuts of its own', async ({ page }) => {
  await open(page, 'state=export');
  await page.locator('body').click();
  const claimed = await page.evaluate(() => {
    const e = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(claimed).toBe(false);
});

test("the composition's name switches to another ad in two clicks, and still renames", async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready&ad=1', { width: 1100, height: 700 });
  await page.locator('[data-ad-name]').click();
  await expect(page.locator('[data-ad-switch][aria-pressed=false]')).toHaveText(['Spring launch', 'Brand sting', 'Empty draft']);
  await page.locator('[data-ad-switch="p-2"]').click();
  await expect(page.locator('[data-ad-name]')).toHaveText('Spring launch');
  await expect(page.locator('[data-ad-menu]')).toHaveCount(0);
  await page.locator('[data-ad-name]').click();
  await expect(page.locator('[data-ad-switch="p-1"]')).toContainText('In After Effects');
  await page.locator('[data-ad-rename]').click();
  await page.locator('[data-ad-name-input]').fill('Spring launch EU');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-ad-name]')).toHaveText('Spring launch EU');
});

test('opening After Effects on another ad’s project offers that ad, once', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready&ad=2', { width: 1100, height: 700 });
  await expect(page.locator('[data-ad-suggest]')).toContainText('This project is from Summer Sale 16x9.');
  await page.locator('[data-ad-suggest-open]').click();
  await expect(page.locator('[data-ad-name]')).toHaveText('Summer Sale 16x9');
  await expect(page.locator('[data-ad-suggest]')).toHaveCount(0);
  await page.locator('[data-ad-name]').click();
  await page.locator('[data-ad-switch="p-2"]').click();
  await expect(page.locator('[data-ad-name]')).toHaveText('Spring launch');
  await expect(page.locator('[data-ad-suggest]')).toHaveCount(0);
});

test('staying on the open ad keeps it', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready&ad=2', { width: 1100, height: 700 });
  await page.locator('[data-ad-suggest-stay]').click();
  await expect(page.locator('[data-ad-suggest]')).toHaveCount(0);
  await expect(page.locator('[data-ad-name]')).toHaveText('Spring launch');
});

test("the project's own ad, or no ad open, asks nothing", async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready&ad=1', { width: 1100, height: 700 });
  await expect(page.locator('[data-versions-send]')).toBeVisible();
  await expect(page.locator('[data-ad-suggest]')).toHaveCount(0);
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready', { width: 1100, height: 700 });
  await page.locator('[data-ad-card="p-2"]').click();
  await expect(page.locator('[data-ad-name]')).toHaveText('Spring launch');
  await expect(page.locator('[data-ad-suggest]')).toHaveCount(0);
});

const BLITFRAME = 'state=blitframe&tab=blitframe&linked=1&agents=ready';

test('deleting the open ad asks first, then goes home without it and unlinks its composition', async ({ page }) => {
  await open(page, BLITFRAME + '&ad=1', { width: 1100, height: 700 });
  await page.locator('[data-ad-name]').click();
  await page.locator('[data-ad-delete]').click();
  await expect(page.locator('[data-delete-dialog]')).toContainText('Delete Summer Sale 16x9?');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-delete-dialog]')).toHaveCount(0);
  await expect(page.locator('[data-ad-name]')).toHaveText('Summer Sale 16x9');

  await page.locator('[data-ad-name]').click();
  await page.locator('[data-ad-delete]').click();
  await page.locator('[data-delete-confirm]').click();
  await expect(page.locator('[data-toast]')).toHaveText('Deleted Summer Sale 16x9');
  await expect(page.locator('[data-ad-card]')).toHaveCount(3);
  await expect(page.locator('[data-ad-card="p-1"]')).toHaveCount(0);
  await page.locator('[data-home-upload]').click();
  await expect(page.locator('[data-upload-comp="11"] .muted')).toHaveAttribute('title', '1920×1080');
});

test('an ad with a video rendering is not deleted, and the dialog says why', async ({ page }) => {
  await open(page, BLITFRAME + '&rendering=1', { width: 1100, height: 700 });
  await page.locator('[data-ad-card="p-2"] [data-ad-card-more]').click();
  await page.locator('[data-ad-card-delete]').click();
  await page.locator('[data-delete-confirm]').click();
  await expect(page.locator('[data-delete-error]')).toHaveText('A video of this composition is still rendering. Wait for it to finish, then delete.');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('[data-ad-card="p-2"]')).toBeVisible();
});

test('a card renames and duplicates an ad without opening it', async ({ page }) => {
  await open(page, BLITFRAME, { width: 1100, height: 700 });
  await page.locator('[data-ad-card="p-2"] [data-ad-card-more]').click();
  await page.locator('[data-ad-card-rename]').click();
  await page.locator('[data-ad-card-input]').fill('Spring launch EU');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-ad-card="p-2"]')).toContainText('Spring launch EU');
  await expect(page.locator('[data-ad-name]')).toHaveCount(0);

  await page.locator('[data-ad-card="p-4"] [data-ad-card-more]').click();
  await expect(page.locator('[data-ad-card-duplicate]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('[data-ad-card="p-2"] [data-ad-card-more]').click();
  await page.locator('[data-ad-card-duplicate]').click();
  await expect(page.locator('[data-ad-name]')).toHaveText('Spring launch EU copy');
  await expect(page.locator('[data-toast]')).toHaveText('Made Spring launch EU copy');
});

test('an old version becomes the newest without losing any, and another starts a new ad', async ({ page }) => {
  await open(page, BLITFRAME + '&ad=1', { width: 1100, height: 700 });
  await page.locator('[data-version="13"] [data-version-more]').click();
  await expect(page.locator('[data-version-restore]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('[data-version="12"] [data-version-more]').click();
  await page.locator('[data-version-restore]').click();
  await expect(page.locator('[data-toast]')).toHaveText('Version 12 is now version 14');
  await expect(page.locator('[data-version]')).toHaveCount(4);
  await expect(page.locator('[data-version]').first()).toContainText('Restored: Exported from After Effects');
  await expect(page.locator('[data-version]').first().locator('.spin')).toBeVisible();
  await expect(page.locator('[data-version]').first().locator('img')).toBeVisible({ timeout: 10_000 });

  await page.locator('[data-version="11"] [data-version-more]').click();
  await page.locator('[data-version-copy]').click();
  await expect(page.locator('[data-ad-name]')).toHaveText('Summer Sale 16x9 copy');
});

test('ads take the shape of their composition, and a story card stands taller than a wide one', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&signedIn=1', { width: 1100, height: 700 });
  const height = async (id: string) => (await page.locator(`[data-ad-card="${id}"] .ad-thumb`).boundingBox())!;
  const wide = await height('p-1');
  const story = await height('p-2');
  const square = await height('p-3');
  expect(wide.width / wide.height).toBeCloseTo(16 / 9, 1);
  expect(story.height / story.width).toBeCloseTo(16 / 9, 1);
  expect(square.width / square.height).toBeCloseTo(1, 1);
  expect(story.y).toBe(wide.y);
});

test('with every agent signed in, the chat starts with Claude', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&linked=1&agents=ready&ad=1', { width: 1100, height: 700 });
  await expect(page.locator('.composer, [data-chat-input]').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /^Claude/ }).first()).toBeVisible();
});

test('an ad list that cannot load says so without loading placeholders', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&ads=offline', { width: 1100, height: 700 });
  await expect(page.locator('[data-home]')).toContainText('Blitframe could not be reached');
  await expect(page.locator('[data-home] .skeleton')).toHaveCount(0);
});

test('with no ads yet, Home offers the two ways to start and nothing to search', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&ads=none', { width: 1100, height: 700 });
  await expect(page.locator('[data-home-empty]')).toContainText('No compositions yet');
  await expect(page.getByLabel('Search')).toHaveCount(0);
  await page.locator('[data-home-empty]').getByRole('button', { name: 'From Composition' }).click();
  await expect(page.getByRole('dialog', { name: 'From Composition' })).toBeVisible();
});

test('a search with no match can be cleared in one click', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe', { width: 1100, height: 700 });
  await page.getByLabel('Search').fill('winter');
  await expect(page.locator('[data-home-empty]')).toContainText('No composition matches "winter"');
  await page.locator('[data-home-clear]').click();
  await expect(page.locator('[data-ad-card]')).toHaveCount(4);
});

test('an ad without a thumbnail says so on its card', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe', { width: 1100, height: 700 });
  await expect(page.locator('[data-ad-card="p-4"] [data-no-thumb]')).toHaveText('No thumbnail');
  await expect(page.locator('[data-ad-card="p-1"] [data-no-thumb]')).toHaveCount(0);
});

test('older compositions load on request', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&many=1', { width: 1100, height: 700 });
  await expect(page.locator('[data-ad-card="p-old"]')).toHaveCount(0);
  await page.locator('[data-home-more]').click();
  await expect(page.locator('[data-ad-card="p-old"]')).toBeVisible();
  await expect(page.locator('[data-home-more]')).toHaveCount(0);
});

test('large project searches reach unloaded pages and discard earlier cards', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&large=1', { width: 360, height: 640 });
  const cards = page.locator('[data-ad-card]');
  await expect(cards).toHaveCount(50);
  const home = page.locator('[data-home]');
  await expect.poll(() => home.evaluate((el) => el.scrollHeight > el.clientHeight && el.getBoundingClientRect().width > el.clientWidth)).toBe(true);
  await expect(page.locator('[data-ad-card="big-2000"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next compositions' }).click();
  await expect(page.locator('[data-ad-card="big-47"]')).toHaveCount(1);
  await expect(page.locator('[data-ad-card="p-1"]')).toHaveCount(0);
  await expect(cards).toHaveCount(50);
  await page.getByRole('button', { name: 'Previous compositions' }).click();
  await expect(page.locator('[data-ad-card="p-1"]')).toHaveCount(1);
  const search = page.locator('[data-home] input[type=search]');
  await search.fill('Library 11');
  await search.fill('Library 2000');
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('Library 2000');
  await cards.click();
  await page.locator('[data-ad-name]').click();
  await page.getByLabel('Search compositions').fill('Library');
  const list = page.locator('[data-ad-menu] .page-scroll');
  await expect(list.locator('[data-ad-switch="big-9"]')).toBeAttached();
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(list.locator('[data-ad-switch="big-40"]')).toBeAttached();
  await page.getByLabel('Search compositions').fill('Library 1999');
  await expect(page.locator('[data-ad-switch]')).toHaveCount(1);
  await expect(page.locator('[data-ad-switch]')).toContainText('Library 1999');
});

test('large font library only mounts a page and searches beyond it', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&check=missing&large=1', { width: 240, height: 320 });
  await upload(page, 15);
  await page.getByRole('button', { name: /Replacement for Brand/ }).click();
  const rows = page.locator('.face-results [aria-pressed]');
  await expect(rows).toHaveCount(50);
  await page.getByRole('button', { name: 'Next fonts' }).click();
  await expect(page.getByRole('button', { name: 'Sample 45 Regular', exact: true })).toHaveCount(1);
  await expect(rows).toHaveCount(50);
  await page.getByRole('searchbox', { name: /Search fonts/ }).fill('Sample 2000');
  await expect(rows).toHaveCount(1);
  await rows.click();
  await page.getByRole('button', { name: 'Use font' }).click();
  await expect(page.getByRole('button', { name: /Replacement for Brand/ })).toContainText('Sample 2000');
});

test('More checks the older MP4 before offering another render and follows a queued preview to completion', async ({ page }) => {
  const renders: string[] = [];
  page.on('console', (msg) => {
    if (msg.text().startsWith('mock create render')) renders.push(msg.text());
  });
  await open(page, 'state=blitframe&tab=blitframe&ad=1&large=1&previewQueued=1', { width: 1100, height: 700 });
  await page.getByRole('button', { name: 'Search versions' }).click();
  await page.getByRole('searchbox', { name: 'Search versions' }).fill('Revision 19');
  await page.locator('[data-version="19"] [data-version-more]').click();
  await expect(page.locator('[data-version-render]')).toBeDisabled();
  await expect(page.getByText('Waiting to render…')).toBeVisible();
  await expect(page.locator('[data-version-download]')).toBeEnabled();
  await expect(page.locator('[data-version-render]')).toHaveText('Render again');
  await expect(page.locator('[data-player-video]')).toHaveJSProperty('autoplay', false);
  expect(renders).toEqual([]);
});

test('retry preview fetches the older video without creating a paid render', async ({ page }) => {
  const renders: string[] = [];
  page.on('console', (msg) => {
    if (msg.text().startsWith('mock create render')) renders.push(msg.text());
  });
  await open(page, 'state=blitframe&tab=blitframe&ad=1&large=1&previewFails=1');
  await page.getByRole('button', { name: 'Search versions' }).click();
  await page.getByRole('searchbox', { name: 'Search versions' }).fill('Revision 19');
  await page.locator('[data-version="19"] [data-version-select]').click();
  await expect(page.getByText('Could not load preview.')).toBeVisible();
  await expect(page.locator('[data-player-render]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Retry preview' }).click();
  await expect(page.locator('[data-player-video]')).toBeVisible();
  expect(renders).toEqual([]);
});

test('large history searches and scrolls without changing the selected preview', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&ad=1&large=1');
  const rows = page.locator('[data-version]');
  await expect(rows).toHaveCount(50);
  await expect(page.locator('[data-versions] .pager')).toHaveCount(0);
  await page.getByRole('region', { name: 'versions' }).evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(page.locator('[data-version="70"]')).toBeVisible();
  await expect(rows).toHaveCount(100);
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '120');
  await page.getByRole('button', { name: 'Search versions' }).click();
  await page.getByRole('searchbox', { name: 'Search versions' }).fill('Revision 19');
  await expect(rows).toHaveCount(1);
  await page.locator('[data-version="19"] [data-version-select]').click();
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '19');
  await expect(page.locator('[data-player-video]')).toBeVisible();
  await page.getByRole('button', { name: 'Close version search' }).click();
  await expect(rows).toHaveCount(50);
  await expect(page.locator('[data-player]')).toHaveAttribute('data-player', '19');
});

test('large font approvals keep the scope explicit while paging and filtering', async ({ page }) => {
  const sent = publishedFonts(page);
  await open(page, 'state=blitframe&tab=blitframe&check=font&large=1', { width: 240, height: 320 });
  await upload(page, 15);
  const screen = page.locator('[data-font-prompt]');
  const rows = screen.getByRole('listitem');
  await expect(rows).toHaveCount(20);
  await screen.getByRole('button', { name: 'Next missing fonts' }).click();
  await expect(rows).toHaveCount(5);
  const search = screen.getByRole('searchbox');
  await search.fill('Review 24');
  await expect(rows).toHaveText(['Review 24']);
  await expect(screen.getByRole('button', { name: 'Upload fonts' })).toBeDisabled();
  const consent = screen.getByRole('checkbox', { name: /all 25 fonts/ });
  await consent.check();
  await screen.getByRole('button', { name: 'Replace fonts' }).click();
  await expect(screen.getByRole('button', { name: /Replacement for/ })).toHaveCount(20);
  await search.fill('Review 24');
  await screen.getByRole('button', { name: /Replacement for Review 24/ }).click();
  await screen.getByRole('button', { name: 'Back' }).click();
  await expect(search).toHaveValue('Review 24');
  await screen.getByRole('button', { name: 'Back' }).click();
  await expect(consent).not.toBeChecked();
  await expect(search).toHaveValue('');
  expect(sent).toEqual([]);
});

test('large lists of extra compositions keep selections after a filtered edit', async ({ page }) => {
  await open(page, 'state=export&many=1');
  await page.locator('[data-comp-settings="11"]').click();
  await option(page, 'Extra comps').check();
  const rows = page.locator('.extra-comps input');
  await expect(rows).toHaveCount(20);
  const search = page.getByRole('searchbox', { name: 'Search extra compositions' });
  await search.fill('v60');
  await expect(rows).toHaveCount(1);
  await rows.check();
  await search.clear();
  await page.getByRole('button', { name: 'Next extra compositions' }).click();
  await page.getByRole('button', { name: 'Next extra compositions' }).click();
  await expect(rows).toHaveCount(19);
  await expect(rows.last()).toBeChecked();
});

test('large validator reports search beyond the visible findings', async ({ page }) => {
  const errors = await open(page, 'state=export&many=1');
  await page.locator('[data-export-folder]').click();
  await expect(page.locator('[data-run="done"]')).toBeVisible();
  await page.locator('[data-validator-toggle]').click();
  const rows = page.locator('.vrow:not(.head)');
  await expect(rows).toHaveCount(20);
  await page.getByRole('button', { name: 'Next findings' }).click();
  await expect(rows).toHaveCount(10);
  await page.getByRole('searchbox', { name: 'Search findings' }).fill('Layer 13');
  await expect(rows).toHaveCount(1);
  expect(errors).toEqual([]);
  await expect(rows).toContainText('Layer 13');
});

test('large export lists keep selections and search across pages', async ({ page }) => {
  await open(page, 'state=export&many=1');
  await expect(page.locator('[data-comp]')).toHaveCount(50);
  await page.getByRole('button', { name: 'Next export compositions' }).click();
  await expect(page.locator('[data-comp]')).toHaveCount(10);
  await tick(page, 70).check();
  const search = page.getByLabel('Search compositions');
  await search.fill('v60');
  await expect(page.locator('[data-comp]')).toHaveCount(1);
  await expect(tick(page, 70)).toBeChecked();
  await search.clear();
  await expect(page.locator('[data-comp]')).toHaveCount(50);
});

test('large local composition picker lists everything and never sends a selection the search hides', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&many=1', { width: 360, height: 640 });
  await page.locator('[data-home-upload]').click();
  const dialog = page.locator('[data-upload-dialog]');
  await expect(dialog.locator('[data-upload-comp]')).toHaveCount(60);
  await expect(dialog.locator('.pager')).toHaveCount(0);
  await expect(dialog.locator('[data-upload-send]')).toBeEnabled();
  const search = dialog.getByRole('searchbox');
  await search.fill('v60');
  await expect(dialog.locator('[data-upload-comp]')).toHaveCount(1);
  await expect(dialog.locator('[data-upload-send]')).toBeDisabled();
  await search.press('Enter');
  await dialog.locator('[data-upload-comp="70"]').click();
  await expect(dialog.locator('[data-upload-send]')).toBeEnabled();
  await expect(dialog.locator('[data-version-name]')).toHaveValue(/v60$/);
});
test('first use starts on Opus and Astra at medium effort, and keeps a model the person picks', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1&firstModel=1', { width: 360, height: 580 });
  await page.locator('[data-chat-input]').fill('Keep this request');
  await expect(page.locator('[data-chat-agent]')).toHaveText('Claude · Opus 5.5');
  await expect(page.locator('[data-chat-send]')).toBeEnabled();
  await page.locator('[data-chat-agent]').click();
  await expect(page.locator('[data-pick-model]')).toHaveText(['Opus 5.5', 'Fable 5.2', 'Sonnet 5.5']);
  await expect(page.locator('[data-pick-effort=medium]')).toHaveAttribute('aria-checked', 'true');
  await page.locator('[data-pick-agent=codex]').click();
  await expect(page.locator('[data-chat-agent]')).toHaveText('ChatGPT · GPT-6.3 Astra');
  await page.locator('[data-pick-agent=claude]').click();
  await page.locator('[data-pick-model="claude-fable-5-2"]').click();
  await expect(page.locator('[data-chat-agent]')).toHaveText('Claude · Fable 5.2');
});
test('model discovery failure stays retryable and cannot send with a default', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1&noModels=1');
  await page.locator('[data-chat-input]').fill('Test');
  await page.locator('[data-chat-agent]').click();
  await page.locator('[data-retry-models]').click();
  await expect(page.locator('[data-retry-models]')).toBeVisible();
  await expect(page.locator('[data-chat-send]')).toBeDisabled();
});
test('an outdated Claude says to update and cannot send', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1&oldClaude=1');
  await expect(page.locator('[data-chat-agent]')).toHaveText('Update Claude');
  await page.locator('[data-chat-input]').fill('Test');
  await page.locator('[data-chat-agent]').click();
  await expect(page.locator('[data-chat-picker] [role="alert"]')).toContainText('claude update');
  await expect(page.locator('[data-retry-models]')).toBeVisible();
  await expect(page.locator('[data-chat-send]')).toBeDisabled();
});
test('an outdated ChatGPT says to update and cannot send', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1&oldCodex=1');
  await page.locator('[data-chat-input]').fill('Test');
  await page.locator('[data-chat-agent]').click();
  await page.locator('[data-pick-agent=codex]').click();
  await expect(page.locator('[data-chat-agent]')).toHaveText('Update ChatGPT');
  await expect(page.locator('[data-retry-models]')).toBeVisible();
  await expect(page.locator('[data-chat-send]')).toBeDisabled();
});
test('review and save a redacted support transcript from the composition menu', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1', { width: 360, height: 580 });
  await page.locator('[data-chat-input]').fill('Make it blue https://test/file?secret=sensitive');
  await page.locator('[data-chat-send]').click();
  await expect(page.locator('[data-chat-msg="agent"]').first()).toBeVisible();
  await page.locator('[data-ad-name]').click();
  await page.locator('[data-export-chat]').click();
  const preview = page.getByRole('textbox', { name: 'Chat transcript' });
  await expect(preview).toHaveValue(/Requested claude-opus-5-5/);
  await expect(preview).not.toHaveValue(/sensitive/);
  await preview.fill('Reviewed');
  await page.getByRole('button', { name: 'Save file' }).click();
  await expect(preview).toHaveCount(0);
});
test('the switcher scrolls past recent compositions without search or page controls', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&large=1&ad=1', { width: 360, height: 580 });
  await page.locator('[data-ad-name]').click();
  const menu = page.locator('[data-ad-menu]');
  const box = menu.locator('.page-scroll');
  await expect(menu.locator('[aria-pressed=true]')).toHaveCount(1);
  const search = menu.getByRole('searchbox');
  const y = (await search.boundingBox())?.y;
  for (const n of [40, 70, 100, 130]) {
    await box.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(menu.locator('[data-ad-switch="big-' + n + '"]')).toBeAttached();
  }
  expect((await search.boundingBox())?.y).toBe(y);
  await expect(menu.locator('.pager')).toHaveCount(0);
  await search.fill('Library 1999');
  await expect(menu.locator('[data-ad-switch]')).toHaveCount(1);
  await menu.locator('[data-ad-switch="big-1999"]').click();
  await expect(page.locator('[data-ad-name]')).toHaveText('Library 1999');
});
test('a failed model request restores the prompt and reuploads the attachment for review', async ({ page }) => {
  await open(page, 'state=blitframe&tab=blitframe&agents=ready&ad=1&chat=fails');
  await page.locator('[data-chat-add]').click();
  await page.locator('[data-chat-add-computer]').click();
  await page.locator('[data-chat-input]').fill('Use my logo');
  await page.locator('[data-chat-send]').click();
  await expect(page.locator('[data-chat-msg="error"]')).toHaveCount(1);
  await page.locator('[data-chat-retry]').click();
  await expect(page.locator('[data-chat-input]')).toHaveValue('Use my logo');
  await expect(page.locator('[data-chat-file]')).toHaveText('logo.png');
  await expect(page.locator('[data-chat-send]')).toBeEnabled();
  await expect(page.locator('[data-chat-msg="user"]')).toHaveCount(1);
});

const PROJECTS = 'state=blitframe&tab=blitframe&agents=ready';

test('a project is created, opens empty, and takes the compositions made in it', async ({ page }) => {
  const errors = await open(page, PROJECTS + '&home=projects', { width: 1100, height: 700 });
  await expect(page.locator('[data-project-card]')).toHaveCount(2);
  await expect(page.locator('[data-project-card="f-1"]')).toContainText('4 compositions');
  await expect(page.locator('[data-project-card="f-2"]')).toContainText('0 compositions');
  await page.locator('[data-projects-new]').click();
  await page.locator('[data-new-project-name]').fill('summer campaign');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-new-project-error]')).toHaveText('A project named "summer campaign" already exists.');
  await page.locator('[data-new-project-name]').fill('Juno launch');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-home-title]')).toHaveText('Juno launch');
  await expect(page.locator('[data-home-empty]')).toContainText('No compositions yet');

  await page.locator('[data-home-new]').click();
  await expect(page.locator('[data-chat-input]')).toBeVisible();
  await page.locator('[data-ad-name]').click();
  await expect(page.locator('[data-ad-switch]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.locator('[data-back]').click();
  await upload(page, 15);
  await expect(page.locator('[data-version="1"]')).toBeVisible();
  await page.locator('[data-back]').click();
  await expect(page.locator('[data-ad-card]')).toHaveCount(2);
  await page.locator('[data-home-back]').click();
  await expect(page.locator('[data-project-card]').filter({ hasText: 'Juno launch' })).toContainText('2 compositions');
  await expect(page.locator('[data-project-card="f-1"]')).toContainText('4 compositions');
  expect(errors).toEqual([]);
});

test('a project is renamed, and deleting it keeps its compositions', async ({ page }) => {
  await open(page, PROJECTS + '&home=projects', { width: 1100, height: 700 });
  await expect(page.locator('[data-project-card="loose"]')).toHaveCount(0);
  await page.locator('[data-project-card="f-1"] [data-project-more]').click();
  await page.locator('[data-project-rename]').click();
  await page.locator('[data-project-input]').fill('Winter campaign');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-toast]')).toHaveText('A project named "Winter campaign" already exists.');
  await page.locator('[data-project-card="f-1"] [data-project-more]').click();
  await page.locator('[data-project-rename]').click();
  await page.locator('[data-project-input]').fill('Summer 2026');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-project-card="f-1"]')).toContainText('Summer 2026');

  await page.locator('[data-project-card="f-1"] [data-project-more]').click();
  await page.locator('[data-project-delete]').click();
  await expect(page.locator('[data-delete-dialog]')).toContainText('Its compositions are kept');
  await page.locator('[data-delete-confirm]').click();
  await expect(page.locator('[data-project-card="f-1"]')).toHaveCount(0);
  await page.locator('[data-project-card="loose"]').click();
  await expect(page.locator('[data-ad-card]')).toHaveCount(4);
});

test('loose compositions are selected together, moved to a project, or deleted', async ({ page }) => {
  await open(page, PROJECTS + '&home=projects&loose=1', { width: 1100, height: 700 });
  await page.locator('[data-project-card="loose"]').click();
  await expect(page.locator('[data-home-title]')).toHaveText('Other Compositions');
  await expect(page.locator('[data-ad-card]')).toHaveCount(3);
  await page.locator('[data-ad-card="p-5"] [data-ad-check]').check();
  await page.locator('[data-ad-card="p-6"]').click();
  await expect(page.locator('[data-home-picked]')).toContainText('2 selected');
  await page.locator('[data-picked-move]').click();
  await page.locator('[data-move-to="f-2"]').click();
  await page.locator('[data-move-confirm]').click();
  await expect(page.locator('[data-toast]')).toContainText('Moved 2 compositions to Winter campaign');
  await expect(page.locator('[data-ad-card]')).toHaveCount(1);
  await expect(page.locator('[data-home-picked]')).toHaveCount(0);

  await page.locator('[data-toast-action]').click();
  await expect(page.locator('[data-home-title]')).toHaveText('Winter campaign');
  await expect(page.locator('[data-ad-card]')).toHaveCount(2);
  await page.locator('[data-ad-card="p-5"] [data-ad-check]').check();
  await page.locator('[data-picked-all]').click();
  await page.locator('[data-picked-delete]').click();
  await expect(page.locator('[data-delete-dialog]')).toContainText('Delete 2 compositions?');
  await page.locator('[data-delete-confirm]').click();
  await expect(page.locator('[data-toast]')).toHaveText('Deleted 2 compositions');
  await expect(page.locator('[data-home-empty]')).toBeVisible();
});

test('a card moves its composition to a project named in the dialog', async ({ page }) => {
  await open(page, PROJECTS + '&home=loose', { width: 1100, height: 700 });
  await page.locator('[data-ad-card="p-7"] [data-ad-card-more]').click();
  await page.locator('[data-ad-card-move]').click();
  await expect(page.locator('[data-move-to="loose"]')).toHaveCount(0);
  await page.locator('[data-move-to="new"]').click();
  await page.locator('[data-move-new-name]').fill('Openings');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-toast]')).toContainText('Moved Store opening to Openings');
  await page.locator('[data-home-back]').click();
  await expect(page.locator('[data-project-card]').filter({ hasText: 'Openings' })).toContainText('1 composition');
});

test('a selection that cannot be deleted stays in the dialog with the reason', async ({ page }) => {
  await open(page, PROJECTS + '&home=loose&rendering=1', { width: 1100, height: 700 });
  await page.locator('[data-ad-card="p-5"] [data-ad-check]').check();
  await page.locator('[data-ad-card="p-6"] [data-ad-check]').check();
  await page.locator('[data-picked-delete]').click();
  await page.locator('[data-delete-confirm]').click();
  await expect(page.locator('[data-delete-error]')).toContainText('is still rendering');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('[data-home-picked]')).toContainText('2 selected');
});

test('a composition open without a project finds its own', async ({ page }) => {
  await open(page, PROJECTS + '&home=projects&ad=1', { width: 1100, height: 700 });
  await expect(page.locator('[data-ad-name]')).toHaveText('Summer Sale 16x9');
  await page.locator('[data-ad-name]').click();
  await expect(page.locator('[data-ad-switch]')).toHaveCount(4);
  await page.keyboard.press('Escape');
  await page.locator('[data-back]').click();
  await expect(page.locator('[data-home-title]')).toHaveText('Summer campaign');
});

test('with no projects, the projects screen offers to create one', async ({ page }) => {
  await open(page, PROJECTS + '&home=projects&ads=none', { width: 1100, height: 700 });
  await expect(page.locator('[data-projects-empty]')).toContainText('No projects yet');
  await page.locator('[data-projects-new]').click();
  await expect(page.locator('[data-new-project-name]')).toBeFocused();
});
