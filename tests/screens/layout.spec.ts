import { expect, test, type Page } from '@playwright/test';

// Every screen, with ordinary and with a lot of data (?many=1: 60 compositions, long names, long paths, 30 findings), at the sizes a
// docked After Effects panel takes, checked for what a person would notice: something sticking out, text cut off with no way to read
// it, controls on top of each other, the main action out of reach, or a control a screen reader can't name.

interface Screen {
  name: string;
  state: string;
  reach?: (page: Page) => Promise<void>;
  normalOnly?: boolean;
}

const go = (selector: string) => async (page: Page) => {
  await page.locator(selector).click();
};

// Read a frame of the mock video before taking the screenshot.
const previewFrame = async (page: Page) => {
  await page.locator('[data-player-video]').evaluate(async (video: HTMLVideoElement) => {
    await video.play();
    video.pause();
  });
};

const tickFirst = async (page: Page, n: number) => {
  for (let i = 0; i < n; i++) await page.locator('[data-comp] input[type="checkbox"]').nth(i).check();
};

const ownFolders = async (page: Page) => {
  await page.locator('[data-open-project-settings]').click();
  await page.locator('[data-project-setting="compNameAsFolder"] input').check();
  await page.locator('[data-project-close]').click();
};

async function reachFontPrompt(page: Page) {
  await page.locator('[data-home-upload]').click();
  await page.locator('[data-upload-send]').click();
  await page.locator('[data-font-prompt]').waitFor({ timeout: 20_000 });
}

const SCREENS: Screen[] = [
  { name: 'export-home', state: 'export' },
  { name: 'export-blitframe', state: 'blitframe' },
  { name: 'export-all-ticked', state: 'export', reach: go('[data-select-all]') },
  {
    name: 'export-searching',
    state: 'export',
    reach: async (page) => {
      await page.getByLabel('Search compositions').fill('Summer');
    },
  },
  { name: 'export-show-selected', state: 'export', reach: go('[data-show-selected]') },
  {
    name: 'save-notice',
    state: 'save-notice',
    reach: async (page) => {
      await page.locator('[data-export-folder]').click();
      await page.locator('[data-save-notice]').waitFor();
    },
  },
  {
    name: 'clash-notice',
    state: 'export',
    normalOnly: true,
    reach: async (page) => {
      await page.locator('[data-choose-folder="14"]').click();
      await page.locator('[data-choose-folder="15"]').click();
      await page.locator('[data-comp="14"] input[type="checkbox"]').check();
      await page.locator('[data-comp="15"] input[type="checkbox"]').check();
      await page.locator('[data-export-folder]').click();
      await page.locator('[data-clash-notice]').waitFor();
    },
  },
  { name: 'settings', state: 'export', reach: go('[data-comp-settings="11"]') },
  {
    name: 'settings-all-open',
    state: 'export',
    reach: async (page) => {
      await page.locator('[data-comp-settings="11"]').click();
      const closed = page.locator('details.fold:not([open]) > summary');
      while (await closed.count()) await closed.first().click();
      await page.locator('[data-mode="split"]').click();
      await page.locator('.opt', { hasText: 'Extra comps' }).locator('input').check();
    },
  },
  { name: 'project-settings', state: 'export', reach: go('[data-open-project-settings]') },
  {
    name: 'fonts',
    state: 'fonts',
    reach: async (page) => {
      await tickFirst(page, 1);
      await page.locator('[data-export-folder]').click();
      await page.locator('[data-fonts]').waitFor();
    },
  },
  {
    name: 'exporting',
    state: 'exporting',
    reach: async (page) => {
      await ownFolders(page);
      await tickFirst(page, 2);
      await page.locator('[data-export-folder]').click();
      await page.locator('[data-run="running"]').waitFor();
    },
  },
  {
    name: 'done-folders',
    state: 'export',
    reach: async (page) => {
      await ownFolders(page);
      await tickFirst(page, 2);
      await page.locator('[data-export-folder]').click();
      await page.locator('[data-run="done"]').waitFor({ timeout: 20_000 });
    },
  },
  { name: 'blitframe-signed-out', state: 'export&tab=blitframe' },
  { name: 'blitframe-home', state: 'blitframe&tab=blitframe&linked=1' },
  { name: 'blitframe-upload', state: 'blitframe&tab=blitframe&linked=1', reach: go('[data-home-upload]') },
  { name: 'blitframe-read-failed', state: 'blitframe&tab=blitframe&projectReadError=1', reach: go('[data-home-upload]'), normalOnly: true },
  {
    name: 'blitframe-project-files',
    state: 'blitframe&tab=blitframe&agents=ready&ad=1',
    reach: async (page) => {
      await page.locator('[data-chat-add]').click();
      await page.locator('[data-chat-add-project]').click();
      await page.locator('[data-project-files] input[type="checkbox"]').first().check();
      await expect(page.locator('[data-project-files-add]')).toBeInViewport({ ratio: 1 });
    },
  },
  {
    name: 'blitframe-project-preview',
    state: 'blitframe&tab=blitframe&agents=ready&ad=1',
    reach: async (page) => {
      await page.locator('[data-chat-add]').click();
      await page.locator('[data-chat-add-project]').click();
      await page.locator('[data-preview-file]').first().click();
      await expect(page.locator('[data-file-inspector] img')).toBeVisible();
      await page.locator('[data-file-inspector] input').check();
      await expect(page.locator('[data-project-files-add]')).toBeInViewport({ ratio: 1 });
    },
  },
  {
    name: 'blitframe-new-ad',
    state: 'blitframe&tab=blitframe&agents=ready',
    reach: async (page) => {
      await page.locator('[data-home-new]').click();
      await page.locator('[data-chat-start]').waitFor({ timeout: 20_000 });
    },
  },
  {
    name: 'blitframe-many-versions',
    state: 'blitframe&tab=blitframe&linked=1&agents=ready&ad=1&variations=240',
    normalOnly: true,
    reach: async (page) => {
      await page.locator('[data-version="255"]').waitFor({ timeout: 25000 });
    },
  },
  {
    name: 'blitframe-sizes',
    state: 'blitframe&tab=blitframe&linked=1&agents=ready&ad=1&sizes=1x1,9x16,4x5,21x9',
    normalOnly: true,
    reach: async (page) => {
      await page.locator('[data-chat-input]').fill('Make four sizes.');
      await page.locator('[data-chat-send]').click();
      await page.locator('[data-chat-results]').waitFor({ timeout: 20000 });
      await page.locator('[data-version="19"].picked').waitFor();
    },
  },
  {
    name: 'blitframe-batch',
    state: 'blitframe&tab=blitframe&linked=1&agents=ready&ad=1&batch=24',
    normalOnly: true,
    reach: async (page) => {
      await page.locator('[data-chat-input]').fill('Make 24 versions.');
      await page.locator('[data-chat-send]').click();
      await page.getByRole('button', { name: 'Select V17 · V13-look-004 in Versions' }).click();
      await page.locator('[data-version="17"].picked').waitFor();
      await previewFrame(page);
    },
  },
  { name: 'blitframe-linked', state: 'blitframe&tab=blitframe&linked=1&ad=1' },
  {
    name: 'blitframe-versions-failed',
    state: 'blitframe&tab=blitframe&linked=1&ad=1&versionsFail=1',
    reach: async (page) => {
      await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeInViewport({ ratio: 1 });
    },
  },
  {
    name: 'blitframe-chat',
    state: 'blitframe&tab=blitframe&linked=1&agents=ready&ad=1',
    reach: async (page) => {
      await page.locator('[data-chat-input]').fill('Change the headline to Winter Edition');
      await page.locator('[data-chat-send]').click();
      await page.locator('[data-chat-version]').waitFor({ timeout: 20_000 });
    },
  },
  {
    name: 'blitframe-import-failed',
    state: 'blitframe&tab=blitframe&linked=1&agents=ready&ad=1&importFails=1',
    reach: async (page) => {
      const open = page.locator('[data-player-open]');
      if (await open.isVisible()) await open.click();
      else {
        await page.locator('[data-version]:first-child [data-version-more]').click();
        await page.locator('[data-version-open]').click();
      }
      await page.locator('[data-import-back]').waitFor({ timeout: 20_000 });
    },
  },
  {
    name: 'blitframe-ad-menu',
    state: 'blitframe&tab=blitframe&linked=1&agents=ready&ad=1',
    reach: async (page) => {
      await page.locator('[data-ad-name]').click();
      await page.locator('[data-ad-switch]').first().waitFor();
    },
  },
  {
    name: 'blitframe-home-empty',
    state: 'blitframe&tab=blitframe&ads=none',
    reach: async (page) => {
      await page.locator('[data-home-empty]').waitFor();
    },
  },
  {
    name: 'blitframe-home-no-match',
    state: 'blitframe&tab=blitframe',
    reach: async (page) => {
      await page.locator('[data-ad-card]').first().waitFor();
      await page.getByLabel('Search').fill('winter');
      await page.locator('[data-home-empty]').waitFor();
    },
  },
  {
    name: 'blitframe-home-loading',
    state: 'blitframe&tab=blitframe&ads=loading',
    reach: async (page) => {
      await page.locator('[data-home] .skeleton').first().waitFor();
    },
  },
  {
    name: 'blitframe-delete-dialog',
    state: 'blitframe&tab=blitframe&linked=1&agents=ready&ad=1&rendering=1',
    reach: async (page) => {
      await page.locator('[data-ad-name]').click();
      await page.locator('[data-ad-delete]').click();
      await page.locator('[data-delete-confirm]').click();
      await page.locator('[data-delete-error]').waitFor();
    },
  },
  {
    name: 'blitframe-card-menu',
    state: 'blitframe&tab=blitframe&linked=1&agents=ready',
    reach: async (page) => {
      await page.locator('[data-ad-card-more]').first().click();
      await page.locator('[data-ad-card-menu]').waitFor();
    },
  },
  {
    name: 'projects',
    state: 'blitframe&tab=blitframe&home=projects&loose=1',
    reach: async (page) => {
      await page.locator('[data-project-card="loose"]').waitFor();
    },
  },
  {
    name: 'projects-refused',
    state: 'blitframe&tab=blitframe&home=projects&loose=1&foldersRefused=1',
    reach: async (page) => {
      await page.locator('[data-home-unsorted]').waitFor();
      await page.locator('[data-ad-card]').first().waitFor();
    },
  },
  {
    name: 'projects-menu',
    state: 'blitframe&tab=blitframe&home=projects',
    reach: async (page) => {
      await page.locator('[data-project-more]').first().click();
      await page.locator('[data-project-menu]').waitFor();
    },
  },
  {
    name: 'projects-empty',
    state: 'blitframe&tab=blitframe&home=projects&ads=none',
    reach: async (page) => {
      await page.locator('[data-projects-empty]').waitFor();
    },
  },
  {
    name: 'projects-new',
    state: 'blitframe&tab=blitframe&home=projects',
    reach: async (page) => {
      await page.locator('[data-projects-new]').click();
      await page.locator('[data-new-project-name]').fill('Summer campaign');
    },
  },
  {
    name: 'projects-loose-picked',
    state: 'blitframe&tab=blitframe&home=loose',
    reach: async (page) => {
      await page.locator('[data-ad-check]').first().check();
      await page.locator('[data-home-picked]').waitFor();
    },
  },
  {
    name: 'projects-move',
    state: 'blitframe&tab=blitframe&home=loose',
    reach: async (page) => {
      await page.locator('[data-ad-check]').first().check();
      await page.locator('[data-home-picked]').waitFor();
      await page.locator('[data-picked-move]').click();
      await page.locator('[data-move-to="new"]').click();
      await page.locator('[data-move-new-name]').waitFor();
    },
  },
  {
    name: 'blitframe-ad-suggest',
    state: 'blitframe&tab=blitframe&linked=1&agents=ready&ad=2',
    reach: async (page) => {
      await page.locator('[data-ad-suggest]').waitFor();
    },
  },
  {
    name: 'blitframe-chat-correction',
    state: 'blitframe&tab=blitframe&agents=ready&ad=1&turnMs=60000',
    reach: async (page) => {
      await page.locator('[data-chat-input]').fill('Make it winter');
      await page.locator('[data-chat-send]').click();
      await page.locator('[data-chat-input]').fill('And make the logo bigger');
      await page.locator('[data-chat-send]').click();
      await page.locator('[data-chat-msg="user"]').nth(1).waitFor();
    },
  },
  { name: 'blitframe-chat-picker', state: 'blitframe&tab=blitframe&linked=1&agents=ready&ad=1', reach: go('[data-chat-agent]') },
  {
    name: 'blitframe-open-menu',
    state: 'blitframe&tab=blitframe&linked=1&ad=1',
    reach: async (page) => {
      // A short panel hides the player's caption; the version's own menu offers Replace there.
      const more = page.locator('[data-player-open-more]');
      if (await more.isVisible()) await more.click();
      else await page.locator('[data-version]:first-child [data-version-more]').click();
      await page.locator('[data-open-menu], [data-version-menu]').waitFor();
    },
  },
  {
    name: 'blitframe-version-menu',
    state: 'blitframe&tab=blitframe&linked=1&ad=1',
    reach: async (page) => {
      await page.locator('[data-version="11"] [data-version-more]').click();
      await page.locator('[data-version-menu]').waitFor();
    },
  },
  {
    name: 'blitframe-videos',
    state: 'blitframe&tab=blitframe&linked=1&ad=1',
    reach: async (page) => {
      await page.locator('[data-version]:nth-child(2) [data-version-select]').click();
      await page.locator('[data-player-video], [data-player-download]').waitFor({ state: 'attached', timeout: 20_000 });
    },
  },
  {
    name: 'done-blitframe-validator',
    state: 'blitframe&tab=blitframe',
    reach: async (page) => {
      await page.locator('[data-home-upload]').click();
      await page.locator('[data-upload-send]').click();
      await page.locator('[data-toast]').waitFor({ timeout: 20_000 });
      await page.locator('[data-validator-toggle]').click();
    },
  },
  {
    name: 'font-permission',
    state: 'blitframe&tab=blitframe&check=font',
    reach: async (page) => {
      await reachFontPrompt(page);
      await expect(page.locator('[data-font-prompt] .font-check')).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('button', { name: /Upload fonts?$/ })).toBeDisabled();
      await expect(page.getByRole('button', { name: /Replace fonts?$/ })).toBeInViewport({ ratio: 1 });
    },
  },
  {
    name: 'font-review',
    state: 'blitframe&tab=blitframe&check=font&large=1',
    normalOnly: true,
    reach: async (page) => {
      await reachFontPrompt(page);
      await expect(page.getByRole('searchbox', { name: 'Search missing fonts' })).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('listitem').first()).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('button', { name: 'Upload fonts' })).toBeInViewport({ ratio: 1 });
    },
  },
  {
    name: 'font-replacement',
    state: 'blitframe&tab=blitframe&check=font',
    reach: async (page) => {
      await reachFontPrompt(page);
      await page.getByRole('button', { name: /Replace fonts?$/ }).click();
      await expect(page.getByRole('button', { name: /Use replacements?$/ })).toBeInViewport({ ratio: 1 });
    },
  },
  {
    name: 'font-library',
    state: 'blitframe&tab=blitframe&check=missing&large=1',
    reach: async (page) => {
      await reachFontPrompt(page);
      await page.getByRole('button', { name: /Replacement for Brand/ }).click();
      await page.getByRole('button', { name: 'Inter Regular' }).waitFor();
      await expect(page.getByRole('button', { name: 'Use font' })).toBeInViewport({ ratio: 1 });
    },
  },
  {
    name: 'font-substitution',
    state: 'blitframe&tab=blitframe&check=font',
    reach: async (page) => {
      await reachFontPrompt(page);
      await page.getByRole('button', { name: /Replace fonts?$/ }).click();
      await page.getByRole('button', { name: /Use replacements?$/ }).click();
      await expect(page.locator('[data-version]').first()).toBeVisible();
      await expect(page.getByText('substitute font')).toHaveCount(0);
    },
  },
  {
    name: 'blitframe-waiting',
    state: 'exporting&signedIn=1&tab=blitframe&agents=ready',
    reach: async (page) => {
      await page.locator('[data-home-upload]').click();
      await page.locator('[data-upload-send]').click();
      await page.locator('[data-chat-input]').fill('Make the title appear a second earlier');
      await page.locator('[data-chat-send]').click();
      await page.locator('[data-chat-wait]').waitFor();
    },
  },
  {
    name: 'blitframe-upload-failed',
    state: 'send-fails&tab=blitframe&agents=ready',
    reach: async (page) => {
      await page.locator('[data-home-upload]').click();
      await page.locator('[data-upload-send]').click();
      await page.locator('[data-chat-input]').fill('Make the title appear a second earlier');
      await page.locator('[data-chat-send]').click();
      await expect(page.locator('[data-upload-retry]')).toBeInViewport({ ratio: 1 });
      await expect(page.locator('[data-upload-dismiss]')).toBeInViewport({ ratio: 1 });
      await expect(page.locator('[data-upload-failure] p').first()).toBeInViewport();
      await expect(page.locator('[data-chat-wait]')).toBeInViewport({ ratio: 1 });
    },
  },
  {
    name: 'send-failed',
    state: 'send-fails&tab=blitframe',
    reach: async (page) => {
      await page.locator('[data-home-upload]').click();
      await page.locator('[data-upload-send]').click();
      await page.locator('[data-run-item="failed"]').waitFor({ timeout: 20_000 });
    },
  },
  { name: 'account-menu', state: 'blitframe', reach: go('[data-account-menu]') },
  { name: 'signed-out-menu', state: 'export', reach: go('[data-account-menu]') },
  { name: 'connecting', state: 'connecting' },
  { name: 'connect-error', state: 'connect-error' },
  { name: 'update-notice', state: 'export&update=1.2.13' },
  { name: 'empty', state: 'empty' },
  { name: 'import-home', state: 'import' },
  { name: 'import-signed-out', state: 'import&signedIn=0' },
  { name: 'import-menu', state: 'import', reach: go('[data-import-local]') },
  {
    name: 'import-done',
    state: 'import',
    reach: async (page) => {
      await page.locator('[data-import-local]').click();
      await page.locator('[data-import-folder]').click();
      await page.locator('[data-import-log]', { hasText: 'Imported' }).waitFor({ timeout: 20_000 });
    },
  },
  {
    name: 'reports-open',
    state: 'export',
    normalOnly: true,
    reach: async (page) => {
      await page.locator('[data-open-report="13"]').click();
      await page.locator('#view-report', { hasText: 'Headline' }).waitFor();
    },
  },
];

const SIZES = [
  { name: 'minimum', width: 240, height: 320 },
  { name: 'narrow-short', width: 240, height: 420 },
  { name: 'narrow', width: 280, height: 700 },
  { name: 'docked', width: 360, height: 640 },
  { name: 'half', width: 520, height: 600 },
  { name: 'medium', width: 680, height: 560 },
  { name: 'wide', width: 1000, height: 600 },
];

interface Problem {
  kind: string;
  what: string;
}

// Runs in the page: what a person would see as broken.
function inspect(): Problem[] {
  const problems: Problem[] = [];
  const W = document.documentElement.clientWidth;
  const H = document.documentElement.clientHeight;
  const describe = (el: Element) =>
    el.tagName.toLowerCase() +
    (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '') +
    ' "' +
    ((el as HTMLElement).innerText || el.getAttribute('aria-label') || '').trim().slice(0, 50) +
    '"';
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0;
  };
  const scrollParent = (el: Element): Element | null => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (p.matches('dialog:modal')) break;
      const o = getComputedStyle(p).overflowY;
      if (o === 'auto' || o === 'scroll') return p;
    }
    return null;
  };
  const shownArea = (el: Element) => {
    const r = el.getBoundingClientRect();
    const sp = scrollParent(el);
    const box = sp ? sp.getBoundingClientRect() : { top: 0, bottom: H };
    return r.bottom > box.top && r.top < box.bottom;
  };
  // The part of an element a person can see: its box cut to every ancestor that clips its content.
  const seen = (el: Element) => {
    const r = el.getBoundingClientRect();
    let { left, right, top, bottom } = r;
    for (let p = el.parentElement; p; p = p.parentElement) {
      // A native modal lives in the top layer. Ancestors of the dialog cannot clip it.
      if (p.matches('dialog:modal')) break;
      const s = getComputedStyle(p);
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
      const c = p.getBoundingClientRect();
      left = Math.max(left, c.left);
      right = Math.min(right, c.right);
      top = Math.max(top, c.top);
      bottom = Math.min(bottom, c.bottom);
    }
    return { left, right, top, bottom, empty: right - left < 1 || bottom - top < 1 };
  };

  if (document.documentElement.scrollWidth > W + 1)
    problems.push({ kind: 'page scrolls sideways', what: document.documentElement.scrollWidth + ' > ' + W });

  const all = [...document.querySelectorAll('body *')].filter(visible);
  for (const el of all) {
    const r = seen(el);
    if (r.empty) continue;
    if (r.right > W + 1 || r.left < -1)
      problems.push({ kind: 'sticks out of the panel', what: describe(el) + ' ' + Math.round(r.left) + '..' + Math.round(r.right) });
  }

  const ellipsis = (el: Element) => getComputedStyle(el).textOverflow === 'ellipsis';
  for (const el of all) {
    const h = el as HTMLElement;
    if (!h.innerText || !h.innerText.trim()) continue;
    const cut = h.scrollWidth > h.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible';
    if (!cut) continue;
    if (!ellipsis(el)) {
      if (getComputedStyle(el).overflowX === 'auto') continue;
      problems.push({ kind: 'text cut off', what: describe(el) });
      continue;
    }
    let titled = false;
    for (let p: Element | null = el; p && !titled; p = p.parentElement) titled = !!p.getAttribute('title');
    if (!titled) problems.push({ kind: 'shortened text with no tooltip', what: describe(el) });
  }

  for (const el of all.filter((e) => e.tagName === 'BUTTON')) {
    const b = el as HTMLElement;
    if (b.matches('[data-pick-agent]') && b.scrollWidth > b.clientWidth + 1)
      problems.push({ kind: 'plan text overflows agent button', what: describe(el) });
    if (b.scrollHeight > b.clientHeight + 2 && getComputedStyle(b).height !== 'auto')
      problems.push({ kind: 'button text wraps out', what: describe(el) });
  }

  const controls = all.filter((e) => e.matches('button, a[href], input, select, textarea, summary') && shownArea(e));
  for (const el of controls) {
    const label =
      el.getAttribute('aria-label') ||
      (el as HTMLElement).innerText?.trim() ||
      el.getAttribute('title') ||
      (el.id && document.querySelector('label[for="' + el.id + '"]')?.textContent) ||
      el.closest('label')?.textContent?.trim() ||
      el.getAttribute('placeholder');
    if (!label) problems.push({ kind: 'control has no name', what: describe(el) });
  }

  // Menus and notices float over the screen on purpose: only controls on the same layer may not overlap.
  const floating = (e: Element) => e.closest('.menu, .notice, .dialog-backdrop, dialog:modal');
  const solid = controls.filter((e) => !e.matches('input[type="checkbox"]'));
  for (let i = 0; i < solid.length; i++) {
    for (let j = i + 1; j < solid.length; j++) {
      const a = solid[i];
      const b = solid[j];
      if (a.contains(b) || b.contains(a) || floating(a) !== floating(b)) continue;
      const ra = seen(a);
      const rb = seen(b);
      if (ra.empty || rb.empty) continue;
      const x = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const y = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (x > 2 && y > 2) problems.push({ kind: 'controls overlap', what: describe(a) + ' / ' + describe(b) });
    }
  }

  // One lime button at most on a screen, and the bars that hold a screen's actions stay in view.
  // The chat's Send is lime too, as in the mock: it is the chat's own action, beside the screen's main one.
  // A dialog covers the screen, so only its own main button counts; a split button's arrow is half of the button beside it.
  const modal = document.querySelector('.dialog-backdrop, dialog:modal');
  const primaries = all.filter((e) => e.matches('button.primary:not(.split-more)') && shownArea(e) && (!modal || modal.contains(e)));
  if (primaries.length > 1) problems.push({ kind: 'more than one main button', what: primaries.map(describe).join(' / ') });
  for (const bar of all.filter((e) => e.matches('.toolbar, .footer, .import-foot, .vbar'))) {
    const r = bar.getBoundingClientRect();
    if (r.bottom > H + 1 || r.top < 0)
      problems.push({ kind: 'actions out of view', what: describe(bar) + ' ' + Math.round(r.top) + '..' + Math.round(r.bottom) });
    const buttons = [...bar.querySelectorAll(':scope button:not(.link):not(.icon):not(.toggle)')].filter(visible);
    const heights = new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().height)));
    if (heights.size > 1) problems.push({ kind: 'buttons in one bar differ in height', what: describe(bar) + ' ' + [...heights].join(', ') });
  }
  for (const area of all.filter((e) => e.matches('.comp-list, .scroll, .log, .run-list, .pick-list, .ann-list'))) {
    if (area.getBoundingClientRect().height < 40) problems.push({ kind: 'no room left for content', what: describe(area) });
  }
  return problems;
}

async function check(page: Page, query: string, screen: Screen, shotPath: string) {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
  await page.goto('/panel/index.html?' + query);
  await page.locator('[data-account]').waitFor();
  await page.waitForTimeout(350);
  if (screen.reach) await screen.reach(page);
  await page.waitForTimeout(250);
  await page.screenshot({ path: shotPath });
  const problems = await page.evaluate(inspect);
  expect(errors, 'console errors').toEqual([]);
  expect(problems.map((p) => p.kind + ': ' + p.what)).toEqual([]);
}

for (const data of ['normal', 'many']) {
  for (const size of SIZES) {
    for (const screen of SCREENS.filter((x) => data === 'normal' || !x.normalOnly)) {
      test(`${screen.name} · ${data} data · ${size.name} ${size.width}×${size.height}`, async ({ page }) => {
        test.setTimeout(120_000);
        await page.setViewportSize({ width: size.width, height: size.height });
        const query = 'state=' + screen.state + (data === 'many' ? '&many=1' : '');
        await check(page, query, screen, `test-results/layout/${data}/${size.name}/${screen.name}.png`);
      });
    }
  }
}

for (const screen of SCREENS.filter((x) => !x.normalOnly)) {
  test(`${screen.name} · light theme · many data`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 360, height: 640 });
    await check(page, 'state=' + screen.state + '&many=1&theme=light', screen, `test-results/layout/light/${screen.name}.png`);
  });
}
