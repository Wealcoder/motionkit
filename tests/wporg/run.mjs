// End-to-end checks for the MotionKit plugin on a throwaway clean WordPress site. Real HTTP requests; state is read back through WP-CLI. Run: MK_CLEAN_DIR=<folder> node run.mjs [--only=A,B]. See README.md.
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The clean test site's folder: holds wp.sh, admin-pass.txt and site/. See README.md.
if (!process.env.MK_CLEAN_DIR) { console.error('Set MK_CLEAN_DIR to the clean test site folder. See README.md.'); process.exit(2); }
const CLEAN = path.resolve(process.env.MK_CLEAN_DIR);
const BASE = process.env.MK_BASE_URL || 'http://127.0.0.1:8899';
const WP_SH = path.join(CLEAN, 'wp.sh').replace(/\\/g, '/');
const STATE = path.join(HERE, 'state.php').replace(/\\/g, '/');
const DEBUG_LOG = path.join(CLEAN, 'site', 'wp-content', 'debug.log');
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').replace('--only=', '').split(',').filter(Boolean);

const results = [];
function wp(...args) {
  return execFileSync('bash', [WP_SH, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
function state(...args) {
  const out = wp('eval-file', STATE, ...args);
  const at = out.lastIndexOf('MKJSON:');
  if (at < 0) throw new Error('state helper gave no JSON: ' + out.slice(0, 300));
  return JSON.parse(out.slice(at + 7));
}
function assert(cond, message) {
  if (!cond) throw new Error(message);
}
async function test(group, name, fn) {
  if (ONLY.length && !ONLY.includes(group)) return;
  try {
    await fn();
    results.push({ group, name, ok: true });
    console.log(`PASS  [${group}] ${name}`);
  } catch (e) {
    results.push({ group, name, ok: false, error: e.message });
    console.log(`FAIL  [${group}] ${name}\n        ${e.message}`);
  }
}

// /save travels as text/plain with the token in the body, exactly as the editor bridge sends it.
async function save(body) {
  const res = await fetch(`${BASE}/wp-json/motionkit/v1/save`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  return { status: res.status, json };
}

// A tiny cookie jar for the wp-admin checks.
const jar = new Map();
function cookieHeader() {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}
async function adminFetch(url, opts = {}) {
  let target = url.startsWith('http') ? url : BASE + url;
  let options = { ...opts };
  for (let hop = 0; hop < 6; hop++) {
    const res = await fetch(target, { ...options, redirect: 'manual', headers: { ...(options.headers || {}), Cookie: cookieHeader() } });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const eq = pair.indexOf('=');
      jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      target = new URL(res.headers.get('location'), target).toString();
      options = {};
      continue;
    }
    return { status: res.status, url: target, text: await res.text() };
  }
  throw new Error('too many redirects for ' + url);
}
async function login() {
  const pass = readFileSync(path.join(CLEAN, 'admin-pass.txt'), 'utf8').trim();
  jar.set('wordpress_test_cookie', 'WP%20Cookie%20check');
  const form = new URLSearchParams({ log: 'mkadmin', pwd: pass, 'wp-submit': 'Log In', redirect_to: `${BASE}/wp-admin/`, testcookie: '1' });
  const res = await adminFetch('/wp-login.php', { method: 'POST', body: form, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert(res.status === 200 && /wp-admin/.test(res.url) && !/login_error/.test(res.text), 'admin login did not reach wp-admin');
}
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#038;/g, '&');
function tabLink(html, tab) {
  const m = html.match(new RegExp(`href="([^"]*page=motionkit-connect[^"]*tab=${tab}[^"]*)"`));
  return m ? decode(m[1]) : null;
}
function localized(html, name) {
  const m = html.match(new RegExp(`var ${name} = (\\{.*?\\});`, 's'));
  return m ? JSON.parse(m[1]) : null;
}
async function ajax(fields) {
  const res = await adminFetch('/wp-admin/admin-ajax.php', { method: 'POST', body: new URLSearchParams(fields), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  let json = null;
  try { json = JSON.parse(res.text); } catch { /* not JSON */ }
  return { status: res.status, json, text: res.text };
}

const PAGE_ID = state('page-id');
assert(PAGE_ID > 0, 'the test page is missing');
const PAGE_CFG = { store_type: 'post_meta', id: PAGE_ID, option: 'motionkit_pg_animation_page', type: 'page' };
const token = () => state('token');
const published = (id) => ({ id, title: 'Test ' + id, group: 'free_animation', presetKey: 'motionkit-free-fade-in', status: 'published', selector: 'h1' });
const draft = (id) => ({ id, title: 'Draft ' + id, group: 'free_animation', status: 'draft', selector: 'p' });

// ───────── C: saves that must keep working ─────────
await test('C', 'a page animation saves and is split into published and draft meta', async () => {
  const r = await save({ token: token(), action: 'save_current_page_animation', payload: { pageTypeConfigs: PAGE_CFG, animationConfigs: [published('tt-live-1'), draft('tt-draft-1')] } });
  assert(r.status === 200 && r.json?.success === true, `expected 200 success, got ${r.status} ${JSON.stringify(r.json)}`);
  const live = state('get-meta', String(PAGE_ID), 'motionkit_pg_animation_page');
  const drafts = state('get-meta', String(PAGE_ID), 'motionkit_pg_draft_page');
  assert(Array.isArray(live.value) && live.value.length === 1 && live.value[0].id === 'tt-live-1', 'published meta is wrong: ' + JSON.stringify(live.value));
  assert(Array.isArray(drafts.value) && drafts.value.some((d) => d.id === 'tt-draft-1'), 'draft meta is wrong: ' + JSON.stringify(drafts.value));
});

await test('C', 'page settings save under the settings key, and the delete action empties them', async () => {
  let r = await save({ token: token(), action: 'save_current_page_settings', payload: { pageTypeConfigs: PAGE_CFG, animationConfigs: { smooth: true } } });
  assert(r.status === 200 && r.json?.success === true, `save: ${r.status} ${JSON.stringify(r.json)}`);
  assert(state('get-meta', String(PAGE_ID), 'motionkit_pg_settings_page').value?.smooth === true, 'settings were not stored');
  r = await save({ token: token(), action: 'delete_current_page_settings', payload: { pageTypeConfigs: PAGE_CFG } });
  assert(r.status === 200 && r.json?.success === true, `delete: ${r.status} ${JSON.stringify(r.json)}`);
  const after = state('get-meta', String(PAGE_ID), 'motionkit_pg_settings_page').value;
  assert(Array.isArray(after) && after.length === 0, 'settings were not emptied: ' + JSON.stringify(after));
});

await test('C', 'an option-stored page (search results) saves to its own option', async () => {
  const cfg = { store_type: 'option', id: 0, option: 'motionkit_pg_animation_search', type: 'search' };
  const r = await save({ token: token(), action: 'save_current_page_animation', payload: { pageTypeConfigs: cfg, animationConfigs: [published('tt-search-1')] } });
  assert(r.status === 200 && r.json?.success === true, `${r.status} ${JSON.stringify(r.json)}`);
  assert(state('get-option', 'motionkit_pg_animation_search').value?.[0]?.id === 'tt-search-1', 'search option was not stored');
});

await test('C', 'global animation and global settings save, and get_settings returns them', async () => {
  let r = await save({ token: token(), action: 'save_global_animation', payload: { pageTypeConfigs: PAGE_CFG, animationConfigs: [published('tt-global-1')] } });
  assert(r.status === 200 && r.json?.success === true, `global animation: ${r.status}`);
  r = await save({ token: token(), action: 'save_global_settings', payload: { animationConfigs: { tt: 1 } } });
  assert(r.status === 200 && r.json?.success === true, `global settings: ${r.status}`);
  r = await save({ token: token(), action: 'get_settings', payload: {} });
  assert(r.status === 200 && r.json?.data?.global_settings?.tt === 1, 'get_settings did not return the saved settings');
  assert(r.json.data.global_animation.some((a) => a.id === 'tt-global-1'), 'get_settings did not return the global animation');
});

await test('C', 'the old body shape still saves when its page target is valid', async () => {
  const r = await save({ token: token(), pageAnimation: [published('tt-live-1'), published('tt-legacy-1')], currentPageSettings: { legacy: true }, pageTypeConfigs: PAGE_CFG });
  assert(r.status === 200 && r.json?.success === true, `${r.status} ${JSON.stringify(r.json)}`);
  const live = state('get-meta', String(PAGE_ID), 'motionkit_pg_animation_page').value;
  assert(live.some((a) => a.id === 'tt-legacy-1'), 'legacy page animation was not stored');
  assert(state('get-meta', String(PAGE_ID), 'motionkit_pg_settings_page').value?.legacy === true, 'legacy page settings were not stored');
});

await test('C', 'page search answers with a valid token', async () => {
  const res = await fetch(`${BASE}/wp-json/motionkit/v1/pages?s=Animated&token=${encodeURIComponent(token())}`);
  const json = await res.json();
  assert(res.status === 200 && json.success === true && json.data.some((p) => p.id === PAGE_ID), 'page search did not list the test page');
});

// ───────── A: nothing local waits for a MotionKit account ─────────
await test('A', 'the site under test is NOT connected to a MotionKit account', async () => {
  assert(state('connected') === false, 'the test site holds a connection token; these checks need a disconnected site');
});

await test('A', 'a published animation plays on a page of a disconnected site', async () => {
  const html = await (await fetch(`${BASE}/animated-test-page/`)).text();
  assert(/motionkit-waapi\.js/.test(html), 'the animation runtime script is not on the page');
  assert(/motionkitWaapiData/.test(html) && html.includes('tt-live-1'), 'the saved animation is not handed to the runtime');
  assert(!html.includes('tt-draft-1'), 'a draft reached a visitor');
});

await test('A', 'the Animations tab is offered and opens on a disconnected site', async () => {
  await login();
  const home = await adminFetch('/wp-admin/admin.php?page=motionkit-connect');
  assert(home.status === 200, 'MotionKit admin page status ' + home.status);
  const link = tabLink(home.text, 'animations');
  assert(link, 'the sidebar has no Animations tab');
  const tab = await adminFetch(link);
  assert(tab.text.includes('motionkit-animations-wrap'), 'the Animations tab did not render');
  const data = localized(tab.text, 'motionkitAnimationsData');
  assert(data?.nonce, 'the Animations tab script data is missing');
  const list = await ajax({ action: 'motionkit_animations_list', nonce: data.nonce });
  assert(list.json?.success === true, 'animations list failed: ' + list.text.slice(0, 200));
  assert(JSON.stringify(list.json.data).includes('tt-live-1'), 'the saved animation is not in the list');
});

let toolsData = null;
let toolsHtml = '';
await test('A', 'the Animated Pages tab works without the add-on and lists the animated page', async () => {
  const home = await adminFetch('/wp-admin/admin.php?page=motionkit-connect');
  const link = tabLink(home.text, 'tools');
  assert(link, 'the sidebar has no Animated Pages tab');
  const tab = await adminFetch(link);
  toolsHtml = tab.text;
  assert(tab.text.includes('motionkit-tools-table'), 'the Animated Pages tab did not render');
  toolsData = localized(tab.text, 'motionkitToolsData');
  assert(toolsData?.nonce, 'the Animated Pages script data is missing');
  const list = await ajax({ action: 'motionkit_tools_list', nonce: toolsData.nonce, page: '1', search: '' });
  assert(list.json?.success === true, 'pages list failed: ' + list.text.slice(0, 200));
  const row = list.json.data.rows.find((r) => r.store_type === 'post_meta' && Number(r.id) === PAGE_ID);
  assert(row, 'the animated page is not listed: ' + JSON.stringify(list.json.data.rows));
  assert(row.option === 'motionkit_pg_animation_page' && row.title === 'Animated Test Page' && row.permalink, 'the row is incomplete: ' + JSON.stringify(row));
  assert(list.json.data.rows.some((r) => r.store_type === 'option' && r.option === 'motionkit_pg_animation_search'), 'the option-stored page is not listed');
});

await test('A', 'the Animated Pages list refuses a request without its nonce', async () => {
  const list = await ajax({ action: 'motionkit_tools_list', nonce: 'bad', page: '1' });
  assert(list.json?.success !== true, 'the list answered without a valid nonce');
});

// ───────── B: a token holder cannot reach anything but page data ─────────
const SENTINEL = 'motionkit_tt_sentinel';
const resetSentinel = () => state('set-option', SENTINEL, JSON.stringify('keep'));
const sentinelIntact = () => {
  const s = state('get-option', SENTINEL);
  return s.exists && s.value === 'keep';
};

await test('B', 'old body shape cannot overwrite another motionkit_ option', async () => {
  resetSentinel();
  const r = await save({ token: token(), currentPageSettings: 'pwned', pageTypeConfigs: { store_type: 'option', option: SENTINEL } });
  assert(sentinelIntact(), 'the option was overwritten: ' + JSON.stringify(state('get-option', SENTINEL)));
  assert(r.status === 400, 'expected 400, got ' + r.status);
});

await test('B', 'old body shape cannot delete another motionkit_ option', async () => {
  resetSentinel();
  const r = await save({ token: token(), pageAnimation: [], pageTypeConfigs: { store_type: 'option', option: SENTINEL } });
  assert(sentinelIntact(), 'the option was changed or deleted: ' + JSON.stringify(state('get-option', SENTINEL)));
  assert(r.status === 400, 'expected 400, got ' + r.status);
});

await test('B', 'old body shape cannot replace the token signing secret', async () => {
  const t = token();
  const before = state('secret-hash');
  const r = await save({ token: t, currentPageSettings: 'known-secret-known-secret-known-secret', pageTypeConfigs: { store_type: 'option', option: 'motionkit_jwt_secret' } });
  const after = state('secret-hash');
  // Put the real secret out of reach of this test's own damage on an unfixed build: a fresh one is minted on the next token.
  if (after !== before) state('del-option', 'motionkit_jwt_secret');
  assert(after === before, 'the signing secret was replaced');
  assert(r.status === 400, 'expected 400, got ' + r.status);
});

await test('B', 'old body shape with a bad target writes nothing, even when it also carries a global bucket', async () => {
  state('set-option', 'motionkit_global_settings', JSON.stringify({ tt: 1 }));
  const r = await save({ token: token(), globalSettings: { tt: 'changed' }, currentPageSettings: { x: 1 }, pageTypeConfigs: { store_type: 'option', option: SENTINEL } });
  assert(r.status === 400, 'expected 400, got ' + r.status);
  assert(state('get-option', 'motionkit_global_settings').value?.tt === 1, 'the global bucket was written before the request was refused');
});

await test('B', 'old body shape cannot write meta on a post that does not exist', async () => {
  state('del-meta', '987654', 'motionkit_pg_animation_page');
  const r = await save({ token: token(), pageAnimation: [published('tt-ghost')], pageTypeConfigs: { store_type: 'post_meta', id: 987654, option: 'motionkit_pg_animation_page' } });
  assert(!state('get-meta', '987654', 'motionkit_pg_animation_page').exists, 'meta was written for a missing post');
  assert(r.status === 400, 'expected 400, got ' + r.status);
});

await test('B', 'a page animation save cannot name a settings key as its target', async () => {
  state('set-option', 'motionkit_pg_settings_tt', JSON.stringify({ keep: 1 }));
  const r = await save({ token: token(), action: 'save_current_page_animation', payload: { pageTypeConfigs: { store_type: 'option', id: 0, option: 'motionkit_pg_settings_tt' }, animationConfigs: [] } });
  const s = state('get-option', 'motionkit_pg_settings_tt');
  assert(s.exists && s.value?.keep === 1, 'the settings option was changed or deleted: ' + JSON.stringify(s));
  assert(r.status === 400, 'expected 400, got ' + r.status);
});

await test('B', 'a page settings save cannot name a share key as its target', async () => {
  state('set-option', 'motionkit_pg_share_tt', JSON.stringify({ keep: 1 }));
  const r = await save({ token: token(), action: 'save_current_page_settings', payload: { pageTypeConfigs: { store_type: 'option', id: 0, option: 'motionkit_pg_share_tt' }, animationConfigs: { forged: true } } });
  const s = state('get-option', 'motionkit_pg_share_tt');
  assert(s.exists && s.value?.keep === 1, 'the share option was changed: ' + JSON.stringify(s));
  assert(r.status === 400, 'expected 400, got ' + r.status);
});

await test('B', 'the delete-settings action cannot blank a draft key', async () => {
  state('set-option', 'motionkit_pg_draft_tt', JSON.stringify([{ id: 'keep' }]));
  const r = await save({ token: token(), action: 'delete_current_page_settings', payload: { pageTypeConfigs: { store_type: 'option', id: 0, option: 'motionkit_pg_draft_tt' } } });
  const s = state('get-option', 'motionkit_pg_draft_tt');
  assert(s.exists && s.value?.[0]?.id === 'keep', 'the draft option was blanked: ' + JSON.stringify(s));
  assert(r.status === 400, 'expected 400, got ' + r.status);
});

await test('B', 'a save without a token is refused and writes nothing', async () => {
  resetSentinel();
  const r = await save({ action: 'save_global_settings', payload: { animationConfigs: { tt: 'anon' } } });
  assert(r.status === 401 || r.status === 403, 'expected 401/403, got ' + r.status);
  assert(state('get-option', 'motionkit_global_settings').value?.tt !== 'anon', 'an anonymous save was written');
});

await test('B', 'a token signed with another secret is refused', async () => {
  const r = await save({ token: state('forged-token'), action: 'save_global_settings', payload: { animationConfigs: { tt: 'forged' } } });
  assert(r.status === 401 || r.status === 403, 'expected 401/403, got ' + r.status);
  assert(state('get-option', 'motionkit_global_settings').value?.tt !== 'forged', 'a forged-token save was written');
});

// ───────── E: privacy and consent ─────────
const HTTP_LOG = path.join(CLEAN, 'site', 'wp-content', 'mk-http-log.txt');
const contacted = () => (existsSync(HTTP_LOG) ? readFileSync(HTTP_LOG, 'utf8').split(/\r?\n/).filter(Boolean) : []);
// The plugin's own part of an admin page, without WordPress's menus and footer.
const ownMarkup = (html) => {
  const from = html.indexOf('id="wpbody-content"');
  const to = html.indexOf('id="wpfooter"');
  return html.slice(from < 0 ? 0 : from, to < 0 ? undefined : to).replace(/<script[\s\S]*?<\/script>/g, '');
};

await test('E', 'a site that never connected sends nothing to MotionKit', async () => {
  // By now the front end, the admin screens and the REST saves have all run on this disconnected site.
  await fetch(`${BASE}/animated-test-page/`);
  const hits = contacted().filter((u) => /motionkit/i.test(u));
  assert(hits.length === 0, 'requests to MotionKit before any connection: ' + hits.slice(0, 3).join(', '));
});

await test('E', 'the Connect card names the service and links its Terms and Privacy Policy before the click', async () => {
  const page = await adminFetch('/wp-admin/admin.php?page=motionkit-connect');
  const own = ownMarkup(page.text);
  assert(own.includes('motionkit-connect-btn'), 'the Connect card is not the first screen of a disconnected site');
  assert(own.includes('editor.motionkit.io'), 'the card does not say which service the site talks to');
  assert(own.includes('https://motionkit.io/terms-of-use/'), 'no Terms of Use link');
  assert(own.includes('https://motionkit.io/privacy/'), 'no Privacy Policy link');
});

await test('E', 'WordPress\'s privacy policy guide carries suggested text for MotionKit', async () => {
  let page = await adminFetch('/wp-admin/options-privacy.php?tab=policyguide');
  if (page.status !== 200 || !/policy/i.test(page.text)) page = await adminFetch('/wp-admin/privacy-policy-guide.php');
  assert(page.status === 200, 'privacy guide answered ' + page.status);
  assert(/MotionKit/.test(page.text) && page.text.includes('editor.motionkit.io'), 'the privacy guide has no MotionKit section');
});

// ───────── F: a connected site (connection faked locally; the service is never reached) ─────────
await test('F', 'the Account tab of a connected site renders with no plan, licence or upgrade wording', async () => {
  state('set-option', 'motionkit_access_token', JSON.stringify('tt-not-a-real-token'));
  state('set-option', 'motionkit_connected_email', JSON.stringify('tester@example.test'));
  assert(state('connected') === true, 'the fake connection did not register');
  const home = await adminFetch('/wp-admin/admin.php?page=motionkit-connect');
  assert(home.status === 200 && !/Fatal error/.test(home.text), 'the MotionKit page broke on a connected site');
  for (const tab of ['animations', 'tools', 'connect']) assert(tabLink(home.text, tab), `a connected site has no ${tab} tab`);
  const account = await adminFetch(tabLink(home.text, 'connect'));
  const own = ownMarkup(account.text);
  assert(account.status === 200 && !/Fatal error|Warning<\/b>|Notice<\/b>/.test(account.text), 'the Account tab printed a PHP error');
  assert(own.includes('tester@example.test'), 'the Account tab does not show the connected account');
  const word = own.replace(/<[^>]+>/g, ' ').match(/\b(licen[sc]e[sd]?|premium|upgrade|unlock\w*|trial|expired?)\b/i);
  assert(!word, 'the Account tab says "' + (word && word[0]) + '"');
});

await test('F', 'a published animation plays on a connected site too', async () => {
  const html = await (await fetch(`${BASE}/animated-test-page/`)).text();
  assert(/motionkit-waapi\.js/.test(html) && html.includes('tt-live-1'), 'the animation is not on the page of a connected site');
});

await test('F', 'the fake connection is removed again', async () => {
  for (const key of ['motionkit_access_token', 'motionkit_connected_email', 'motionkit_connected_at']) state('del-option', key);
  assert(state('connected') === false, 'the site still reads as connected');
});

// ───────── D: Animated Pages deletes, WP_DEBUG log, uninstall ─────────
// G: the hosts the editor may reach the site from, which the REST CORS check and the editor bridge share. WordPress core echoes any Origin on REST responses by itself, so the list is read directly rather than through a header.
function editorHosts(debug) {
  wp('config', 'set', 'WP_DEBUG', debug ? 'true' : 'false', '--raw');
  return state('editor-hosts');
}

await test('G', 'with WP_DEBUG off the editor is reachable only from editor.motionkit.io', async () => {
  try {
    const hosts = editorHosts(false);
    assert(JSON.stringify(hosts) === JSON.stringify(['editor.motionkit.io']), 'hosts: ' + JSON.stringify(hosts));
  } finally {
    editorHosts(true);
  }
});

await test('G', 'with WP_DEBUG on, localhost and the staging editor are allowed too', async () => {
  const hosts = editorHosts(true);
  for (const h of ['editor.motionkit.io', 'dev.motionkit.io', 'localhost', '127.0.0.1']) assert(hosts.includes(h), h + ' is missing: ' + JSON.stringify(hosts));
  assert(!hosts.includes('motionkit.io'), 'every motionkit.io subdomain is allowed');
});

await test('D', 'Delete data on one Animated Pages row removes that page\'s animation, draft and settings', async () => {
  assert(toolsHtml, 'the Animated Pages tab was not loaded');
  const nonce = (toolsHtml.match(/id="motionkit-tools-delete-form"[\s\S]*?name="_wpnonce" value="([^"]+)"/) || [])[1];
  assert(nonce, 'the delete form has no nonce');
  await adminFetch('/wp-admin/admin.php?page=motionkit-connect&tab=tools', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _wpnonce: nonce, motionkit_tools_action: 'delete_one', store_type: 'post_meta', option_key: 'motionkit_pg_animation_page', object_id: String(PAGE_ID) }),
  });
  for (const key of ['motionkit_pg_animation_page', 'motionkit_pg_draft_page', 'motionkit_pg_settings_page']) {
    assert(!state('get-meta', String(PAGE_ID), key).exists, key + ' is still there');
  }
});

await test('D', 'a delete_one request cannot name a key outside page data', async () => {
  resetSentinel();
  const nonce = (toolsHtml.match(/id="motionkit-tools-delete-form"[\s\S]*?name="_wpnonce" value="([^"]+)"/) || [])[1];
  await adminFetch('/wp-admin/admin.php?page=motionkit-connect&tab=tools', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _wpnonce: nonce || '', motionkit_tools_action: 'delete_one', store_type: 'option', option_key: SENTINEL, object_id: '0' }),
  });
  assert(sentinelIntact(), 'a foreign option was deleted through delete_one');
});

await test('D', 'Delete All Animation Data clears every page row and the global options', async () => {
  // Fresh data so there is something to clear.
  await save({ token: token(), action: 'save_current_page_animation', payload: { pageTypeConfigs: PAGE_CFG, animationConfigs: [published('tt-live-2'), draft('tt-draft-2')] } });
  assert(toolsData?.nonce, 'the Animated Pages script data is missing');
  let first = true;
  let done = false;
  for (let i = 0; i < 20 && !done; i++) {
    const fields = { action: 'motionkit_tools_bulk_delete', nonce: toolsData.nonce };
    if (first) fields.first = '1';
    const r = await ajax(fields);
    assert(r.json?.success === true, 'bulk delete failed: ' + r.text.slice(0, 200));
    for (const k of ['total', 'deleted', 'remaining', 'done']) assert(k in r.json.data, 'answer lacks ' + k);
    done = r.json.data.done;
    first = false;
  }
  assert(done, 'bulk delete never finished');
  assert(state('count-pg-rows') === 0, 'page rows remain: ' + state('count-pg-rows'));
  assert(!state('get-option', 'motionkit_global_animations').exists && !state('get-option', 'motionkit_global_settings').exists, 'global options remain');
  assert(sentinelIntact(), 'Delete All removed an option that is not animation data');
});

await test('D', 'wp-admin screens load: Dashboard, Plugins, MotionKit Account tab', async () => {
  for (const url of ['/wp-admin/index.php', '/wp-admin/plugins.php', '/wp-admin/admin.php?page=motionkit-connect']) {
    const r = await adminFetch(url);
    assert(r.status === 200, url + ' answered ' + r.status);
    assert(!/Fatal error|Warning<\/b>|Notice<\/b>|Deprecated<\/b>/.test(r.text), url + ' printed a PHP error');
  }
});

await test('D', 'WP_DEBUG log has no PHP error from the plugin', async () => {
  if (!existsSync(DEBUG_LOG) || statSync(DEBUG_LOG).size === 0) return;
  // WordPress's own update checks fail on this site because it blocks outside requests (WP_HTTP_BLOCK_EXTERNAL); those three warnings are core's, not the plugin's.
  const lines = readFileSync(DEBUG_LOG, 'utf8').split(/\r?\n/)
    .filter((l) => !/wp_(version_check|update_plugins|update_themes)\(\)/.test(l))
    .filter((l) => /PHP (Fatal|Warning|Notice|Deprecated|Parse)/.test(l) || /motionkit/i.test(l));
  assert(lines.length === 0, `${lines.length} log line(s), first: ${lines[0]?.slice(0, 300)}`);
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed, ${results.length} total`);
process.exit(failed.length ? 1 : 0);
