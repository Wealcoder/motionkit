# WordPress.org release check

Run this before every release of the free MotionKit plugin. It exists because WordPress.org closed the plugin on 17 December 2026 for a trialware rule break (Guideline 5) and a security bug. WordPress.org said that if a later review finds another problem of the same kind, it will not review the plugin again.

Nothing in this folder ships: `.distignore` leaves out `tests/`.

## The check, in order

Do every step on the release zip, not on the working folder.

| # | Step | Passes when |
|---|---|---|
| 1 | Build the zip: `npm run release -- X.Y.Z --zip-only` | The zip is written and its version is X.Y.Z |
| 2 | Plugin Check on the unpacked zip | 0 errors and 0 warnings |
| 3 | PHPCS with the project ruleset (`phpcs.xml.dist`) | 0 errors and 0 warnings |
| 4 | PHPCS with the WordPress security sniffs (list below) | 0 errors and 0 warnings |
| 5 | `node run.mjs` on a clean site | Every test passes |
| 6 | `node browser.mjs` on the same site | Every test passes |
| 7 | Read the rules below against the diff of this release | No rule is broken |
| 8 | Read `readme.txt` | Every claim is true for the code in the zip |

Security sniffs for step 4:

```text
WordPress.Security.NonceVerification, WordPress.Security.ValidatedSanitizedInput,
WordPress.Security.EscapeOutput, WordPress.DB.PreparedSQL,
WordPress.DB.PreparedSQLPlaceholders, WordPress.Security.SafeRedirect,
WordPress.WP.Capabilities
```

A new `phpcs:ignore` needs a reason on the same line. Do not use one to hide a missing nonce check, a missing sanitize call or a missing capability check.

## Rules to read against every diff (step 7)

**Guideline 5, no trialware.** Nothing the plugin does on the site may wait for a MotionKit account, a connection, a plan or a licence.

- Animations saved on the site play whether or not the site is connected. `Plugin::enqueue_waapi_runtime()` has no account check, and must never get one.
- The Animations tab and the Animated Pages tab work without a connection.
- No plan, licence, premium, upgrade or unlock wording that locks a feature of this plugin.
- Search the diff for `is_connected`, `LicenseStatus`, `motionkit_has_active_license`, `plan`, `limit`. Each new use needs a reason that is not "block a local feature".

**Guideline 6, serviceware.** The hosted editor is a real service, and only the editor needs the account. The readme says so.

**Guideline 7, no contact without consent.**

- A site that never connected sends nothing to MotionKit. `run.mjs` proves it (group E).
- The Connect card names the service and links the Terms of Use and the Privacy Policy before the click.
- Every request the plugin makes to MotionKit is listed under "External services" in `readme.txt`. A new endpoint in the code means a new line there.
- The front-end runtime makes no request, sets no cookie and stores nothing in the browser.
- The editor may reach the site only from the hosts in `EditorEndpoint::allowed_hosts()`. On a live site that is `editor.motionkit.io` and the host of `MOTIONKIT_EDITOR_ORIGIN`; `localhost`, `127.0.0.1` and `dev.motionkit.io` are added only while `WP_DEBUG` is on. The REST CORS check and the editor bridge read that one list, and the bridge never accepts a missing or `null` origin.

**Guideline 8, no code from elsewhere.** The plugin never installs, updates or activates the MotionKit with GSAP add-on, and loads no script, style or font from another host.

**Security.**

- `/save` writes only to `motionkit_pg_animation_<type>` and the draft, settings and share keys the plugin derives from it. The request never names another key. `PageType` refuses any key outside `motionkit_pg_`.
- Every admin request checks the capability, then the nonce, then reads its input, sanitized and unslashed.
- Every direct database query uses `prepare()`.

**Readme and version.**

- `Tested up to` is a WordPress version the zip was tested on in step 5.
- `Stable tag`, the plugin header and `MOTIONKIT_VERSION` are the same. The release script sets them together.
- `readme.txt` and `changelog.txt` have an entry for the version.
- The readme says what the bundled runtime plays, and what needs the add-on.

## Running steps 5 and 6

The tests need a clean WordPress site that only this plugin is installed on:

- `WP_DEBUG`, `WP_DEBUG_LOG` and `WP_HTTP_BLOCK_EXTERNAL` are on.
- One published page with the slug `animated-test-page` and an `h1`.
- An administrator named `mkadmin`.
- `mk-http-log.php` from this folder is copied to `wp-content/mu-plugins/`. It writes down every request WordPress tries to send, which is how the tests prove what the site contacts.
- The site is not connected to a MotionKit account.

`MK_CLEAN_DIR` is the folder that holds that site. The tests expect in it:

```text
wp.sh            runs WP-CLI against the site
admin-pass.txt   the password of mkadmin
site/            the WordPress folder
```

```bash
# Install the release zip on the clean site
bash "$MK_CLEAN_DIR/wp.sh" plugin install /path/to/dist/motionkit-X.Y.Z.zip --force --activate

# Step 5: REST saves, security, admin tabs, deletes, the WP_DEBUG log
MK_CLEAN_DIR=/path/to/cleanwp node run.mjs

# Step 6: the same site in a real browser
MK_CLEAN_DIR=/path/to/cleanwp MK_PLAYWRIGHT_FROM=/path/to/a/project/package.json node browser.mjs
```

`MK_BASE_URL` changes the site address. The default is `http://127.0.0.1:8899`.

What the groups in `run.mjs` cover:

| Group | Covers |
|---|---|
| C | Saves the editor sends must keep working |
| A | Nothing on the site waits for a MotionKit account |
| B | A request with a valid token cannot reach anything but page animation data |
| E | Privacy and consent |
| F | The Account tab of a connected site (the connection is faked on the site) |
| G | The hosts the editor may reach the site from, with `WP_DEBUG` off and on (runs before D, and puts `WP_DEBUG` back on) |
| D | The Animated Pages deletes and the WP_DEBUG log |

After the tests, also run `wp plugin uninstall motionkit --deactivate` once and check that no `motionkit_` option or `motionkit_pg_` row is left.

`browser.mjs` also checks the editor bridge: a fake editor page served at the parent origin frames the site page, as the real editor does. The MotionKit editor gets data and can save; another site, another motionkit.io host and a sandboxed frame inside the editor page get nothing; localhost is refused while `WP_DEBUG` is off. These checks run in a second browser with Chrome's Local Network Access check off, because that check stops a public page from framing 127.0.0.1.

## What these tests do not cover

- A real connection to editor.motionkit.io. That needs a MotionKit account and a site the editor can reach.
- The plugin together with the MotionKit with GSAP add-on. Test that pair by hand when either one changes its admin tabs or its `/save` route.
- Multisite.
