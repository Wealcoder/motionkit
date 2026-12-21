// Real-browser checks of the MotionKit plugin on a throwaway clean site that is NOT connected to any MotionKit account. Run: MK_CLEAN_DIR=<folder> MK_PLAYWRIGHT_FROM=<package.json> node browser.mjs. See README.md.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright is not a dependency of this plugin: point MK_PLAYWRIGHT_FROM at the package.json of a project that has it installed.
if (!process.env.MK_PLAYWRIGHT_FROM) { console.error('Set MK_PLAYWRIGHT_FROM to a package.json whose project has playwright installed. See README.md.'); process.exit(2); }
const require = createRequire(path.resolve(process.env.MK_PLAYWRIGHT_FROM));
const { chromium } = require('playwright');

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The clean test site's folder: holds wp.sh, admin-pass.txt and site/. See README.md.
if (!process.env.MK_CLEAN_DIR) { console.error('Set MK_CLEAN_DIR to the clean test site folder. See README.md.'); process.exit(2); }
const CLEAN = path.resolve(process.env.MK_CLEAN_DIR);
const BASE = process.env.MK_BASE_URL || 'http://127.0.0.1:8899';
const WP_SH = path.join(CLEAN, 'wp.sh').replace(/\\/g, '/');
const STATE = path.join(HERE, 'state.php').replace(/\\/g, '/');
const SHOTS = path.join(HERE, 'shots');
mkdirSync(SHOTS, { recursive: true });

function state(...args) {
  const out = execFileSync('bash', [WP_SH, 'eval-file', STATE, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out.slice(out.lastIndexOf('MKJSON:') + 7));
}

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push(true);
    console.log('PASS  ' + name);
  } catch (e) {
    results.push(false);
    console.log('FAIL  ' + name + '\n        ' + String(e.message).split('\n')[0]);
  }
}
const expect = (cond, message) => { if (!cond) throw new Error(message); };

const PAGE_ID = state('page-id');
const record = {
  id: 'br-live-1', title: 'Browser test fade', group: 'free_animation', status: 'published',
  trigger: { type: 'page_load', selector: 'h1' },
  timeline: { animations: [{ id: 'br-fx-1', itemClass: 'h1', method: 'from', devices: { desktop: { from: { opacity: 0, y: 60 }, duration: 3 } } }] },
};
state('set-meta', String(PAGE_ID), 'motionkit_pg_animation_page', JSON.stringify([record]));
state('set-option', 'motionkit_pg_animation_search', JSON.stringify([{ id: 'br-search-1', title: 'Search fade', group: 'free_animation', status: 'published' }]));
if (state('connected') !== false) throw new Error('the test site is connected; these checks need a disconnected site');

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const jsErrors = [];
page.on('pageerror', (e) => jsErrors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') jsErrors.push(m.text()); });
const offSite = [];
page.on('request', (r) => { if (!r.url().startsWith(BASE) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) offSite.push(r.url()); });

await check('front end: the runtime loads and animates the heading on a disconnected site', async () => {
  await page.goto(`${BASE}/animated-test-page/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.motionkitWaapiData, null, { timeout: 5000 });
  const running = await page.waitForFunction(() => document.getAnimations().length, null, { timeout: 5000 }).then((h) => h.jsonValue());
  const tagged = await page.evaluate(() => [...document.querySelectorAll('h1')].some((el) => [...el.attributes].some((a) => a.value === 'br-live-1')));
  expect(running > 0, 'no Web Animation is running on the page');
  expect(tagged, 'the heading was not claimed by the saved animation');
  await page.screenshot({ path: path.join(SHOTS, '1-front-end.png') });
});

await check('front end: no JavaScript error and no request leaves the site', async () => {
  await page.waitForTimeout(500);
  expect(jsErrors.length === 0, 'JS errors: ' + jsErrors.slice(0, 2).join(' | '));
  expect(offSite.length === 0, 'requests to other hosts: ' + offSite.slice(0, 3).join(', '));
});

await check('wp-admin: login', async () => {
  await page.goto(`${BASE}/wp-login.php`);
  await page.fill('#user_login', 'mkadmin');
  await page.fill('#user_pass', readFileSync(path.join(CLEAN, 'admin-pass.txt'), 'utf8').trim());
  await page.click('#wp-submit');
  await page.waitForURL(/wp-admin/);
});

await check('Connect card: says what is shared, names the service, links Terms and Privacy', async () => {
  await page.goto(`${BASE}/wp-admin/admin.php?page=motionkit-connect`);
  await page.waitForSelector('#motionkit-connect-btn');
  await page.click('.motionkit-consent-details summary');
  expect(await page.isVisible('text=editor.motionkit.io'), 'the service host is not shown');
  expect(await page.isVisible('a[href="https://motionkit.io/terms-of-use/"]'), 'Terms link not visible');
  expect(await page.isVisible('a[href="https://motionkit.io/privacy/"]'), 'Privacy link not visible');
  const href = await page.getAttribute('#motionkit-connect-btn', 'href');
  expect(/^https:\/\/editor\.motionkit\.io\/connect\/authorize\?/.test(href), 'the Connect button does not go to the authorize page: ' + href);
  await page.screenshot({ path: path.join(SHOTS, '2-connect-card.png'), fullPage: true });
});

await check('Animations tab: lists the saved animation without a connection', async () => {
  await page.click('a[href*="tab=animations"]');
  await page.waitForSelector('#motionkit-animations-tbody tr');
  await page.waitForFunction(() => document.querySelector('#motionkit-animations-tbody')?.textContent.includes('Browser test fade'), null, { timeout: 8000 });
  await page.screenshot({ path: path.join(SHOTS, '3-animations-tab.png'), fullPage: true });
});

await check('Animated Pages tab: lists both pages without the add-on', async () => {
  await page.click('a[href*="tab=tools"]');
  await page.waitForFunction(() => document.querySelectorAll('#motionkit-tools-tbody tr[data-row]').length >= 2, null, { timeout: 8000 });
  const text = await page.textContent('#motionkit-tools-tbody');
  expect(text.includes('Animated Test Page'), 'the animated page is not in the table');
  expect(text.includes('motionkit_pg_animation_search'), 'the search page slot is not in the table');
  await page.screenshot({ path: path.join(SHOTS, '4-animated-pages-tab.png'), fullPage: true });
});

await check('Animated Pages tab: search narrows the list', async () => {
  await page.fill('#motionkit-tools-search', 'Animated Test');
  await page.waitForFunction(() => document.querySelectorAll('#motionkit-tools-tbody tr[data-row]').length === 1, null, { timeout: 8000 });
  await page.fill('#motionkit-tools-search', '');
  await page.waitForFunction(() => document.querySelectorAll('#motionkit-tools-tbody tr[data-row]').length >= 2, null, { timeout: 8000 });
});

await check('Animated Pages tab: Delete data on one row removes that page and shows the notice', async () => {
  page.once('dialog', (d) => d.accept());
  const row = page.locator('#motionkit-tools-tbody tr[data-row]', { hasText: 'Animated Test Page' });
  await row.locator('.motionkit-tools-row-actions').click();
  await page.waitForSelector('#motionkit-tools-modal:not([hidden])');
  await Promise.all([page.waitForURL(/tools_deleted=1/), page.click('#motionkit-tools-modal-delete')]);
  expect(!state('get-meta', String(PAGE_ID), 'motionkit_pg_animation_page').exists, 'the page animation is still stored');
  expect(await page.isVisible('.motionkit-notice, .notice'), 'no notice after the delete');
  await page.screenshot({ path: path.join(SHOTS, '5-after-delete-one.png'), fullPage: true });
});

await check('Animated Pages tab: Delete All clears the rest', async () => {
  await page.click('#motionkit-tools-delete-all');
  await page.waitForSelector('#motionkit-tools-confirm:not([hidden])');
  await page.click('#motionkit-tools-confirm-btn');
  await page.waitForFunction(() => !document.querySelector('#motionkit-tools-tbody tr[data-row]'), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1500);
  expect(state('count-pg-rows') === 0, 'page rows remain: ' + state('count-pg-rows'));
  await page.screenshot({ path: path.join(SHOTS, '6-after-delete-all.png'), fullPage: true });
});

await check('wp-admin: no JavaScript error on the MotionKit screens', async () => {
  expect(jsErrors.length === 0, 'JS errors: ' + jsErrors.slice(0, 3).join(' | '));
});

await browser.close();
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed, ${results.length} total`);
process.exit(failed ? 1 : 0);
