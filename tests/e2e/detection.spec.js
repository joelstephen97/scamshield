const { test, EXTENSION_PATH, BASE_HTTPS, openMore } = require('./fixtures');
const { expect } = require('@playwright/test');
const BASE = 'http://localhost:5599';

test('clean page shows no warning banner', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/clean.html');
  await page.waitForTimeout(800);
  await expect(page.locator('.scamshield-banner')).toHaveCount(0);
});

test('phishing login form triggers banner and submit overlay', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/phishing-login.html');
  await expect(page.locator('.scamshield-banner.danger')).toBeVisible({ timeout: 8000 });
  await page.fill('input[name="pw"]', 'secret');
  // Enter = implicit submission (a trusted click on the default button); the danger banner may cover the button itself on small layouts
  await page.press('input[name="pw"]', 'Enter');
  await expect(page.locator('.scamshield-overlay')).toBeVisible();
  await expect(page.locator('.scamshield-overlay h3')).toContainText('phishing');
});

test('phishing form inside an iframe is guarded in-frame without escalating the tab verdict (all_frames, 0.15.0)', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/iframe-phish.html');
  // The clean top frame shows no banner of its own — sub-frame UI stays in-frame.
  await page.waitForTimeout(1000);
  await expect(page.locator('.scamshield-banner')).toHaveCount(0);
  const frame = page.frameLocator('#fr');
  await frame.locator('input[name="pw"]').fill('secret');
  await frame.locator('button[type="submit"]').click();
  await expect(frame.locator('.scamshield-overlay')).toBeVisible({ timeout: 8000 });
  // 0.15.0 doctrine: a sub-frame only moves the tab verdict/badge when it earns a full stop. This
  // frame is warn-tier, so the tab stays safe (the in-frame submit guard above still fired).
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.bringToFront();
  await popup.reload();
  await expect(popup.locator('#status')).toHaveClass(/safe/, { timeout: 5000 });
});

test('seed-phrase harvesting page gets the blocking interstitial with a delayed escape', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/seed-phrase.html');
  const inter = page.locator('.scamshield-interstitial');
  await expect(inter).toBeVisible({ timeout: 8000 });
  await expect(inter.locator('.ss-card h3')).toContainText(/scam/i);
  // (0.15.0) the lead is the real cause (the seed-phrase request), never the weak no-HTTPS URL reason.
  await expect(inter.locator('.ss-lead')).toContainText(/recovery phrase/i);
  await expect(inter.locator('.ss-lead')).not.toContainText(/HTTPS/i);
  // The risky choice starts disabled (enforced delay), the safe one is focused.
  const cont = inter.locator('.ss-danger-ghost');
  await expect(cont).toBeDisabled();
  // (0.15.0) the countdown starts when Details opens, not at build.
  await inter.locator('.ss-details summary').click();
  await expect(cont).toBeEnabled({ timeout: 6000 });
});

test('interstitial: Leave is the focused primary; Continue lives under Details and pauses the site for an hour', async ({ context }) => {
  const page = await context.newPage(); const sw = context.serviceWorkers()[0];
  await page.goto(BASE + '/seed-phrase.html'); const ov = page.locator('.scamshield-interstitial');
  await expect(ov).toBeVisible({ timeout: 8000 }); await expect(ov.locator('.ss-primary')).toBeFocused();
  await expect(ov.locator('.ss-danger-ghost')).toBeHidden(); await ov.locator('.ss-details summary').click();
  const cont = ov.locator('.ss-danger-ghost'); await expect(cont).toBeVisible(); await expect(cont).toBeDisabled(); await page.waitForTimeout(3300); await expect(cont).toBeEnabled();
  await cont.click(); await expect(ov).toHaveCount(0);
  const s = await sw.evaluate(() => getSettings()); expect(s.pausedSites['localhost']).toBeGreaterThan(Date.now() + 50 * 60e3); expect(s.pausedSites['localhost']).toBeLessThan(Date.now() + 70 * 60e3);
  expect(s.allowlist).not.toContain('localhost'); await page.close();
});

test('scam giveaway content is hidden on a warned page', async ({ context }) => {
  // 0.15.0: content hiding follows the warning tier (stop/warn). This giveaway also posts a
  // password off-site, so the page is warned and the block is hidden.
  const page = await context.newPage();
  await page.goto(BASE + '/scam-giveaway-phish.html');
  await expect(page.locator('#prize.scamshield-hidden-block')).toBeVisible({ timeout: 8000 });
});

test('scam giveaway wording alone (suspicious, quiet tier) is not hidden', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/scam-giveaway.html');
  await page.waitForTimeout(3500);
  await expect(page.locator('#prize')).toBeVisible();
  await expect(page.locator('[class*="scamshield-hidden"]')).toHaveCount(0);
});

test('popup reflects a dangerous verdict', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/phishing-login.html');
  await page.waitForTimeout(800);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  // popup reads the active tab; activate the content tab first
  await page.bringToFront();
  await popup.reload();
  await expect(popup.locator('#status')).toHaveClass(/dangerous|suspicious/, { timeout: 5000 });
});

test('danger banner ✕ says "Hide for an hour" and still pauses for an hour (0.14.1)', async ({ context }) => {
  const page = await context.newPage(); const sw = context.serviceWorkers()[0];
  await page.goto(BASE + '/phishing-login.html');
  const banner = page.locator('.scamshield-banner.danger'); await expect(banner).toBeVisible({ timeout: 8000 });
  const x = banner.locator('.ss-x');
  await expect(x).toContainText('Hide for an hour'); await expect(x).toBeVisible();
  await expect(x).toHaveAttribute('aria-label', 'Hide for an hour'); await expect(x).toHaveAttribute('title', 'Hide for an hour');
  await x.click(); await expect(banner).toHaveCount(0);
  const s = await sw.evaluate(() => getSettings()); const until = s.pausedSites['localhost'];
  expect(until).toBeGreaterThan(Date.now() + 50 * 60e3); expect(until).toBeLessThan(Date.now() + 70 * 60e3);
});

test('programmatic form.submit() on a foreign credential form is intercepted', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/phishing-autosubmit.html');
  await expect(page.locator('.scamshield-banner.danger')).toBeVisible({ timeout: 8000 });
  await page.click('#go');
  await expect(page.locator('.scamshield-overlay')).toBeVisible();
});

test('SPA navigation re-scans and hides newly injected scam content on a warned page', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/spa.html');
  await page.waitForTimeout(500);
  await expect(page.locator('#prize')).toHaveCount(0);
  await page.click('#nav');
  await expect(page.locator('#prize.scamshield-hidden-block')).toBeVisible({ timeout: 8000 });
});

test('brand-visual phishing shows a danger banner', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/brand-visual.html');
  await expect(page.locator('.scamshield-banner')).toBeVisible({ timeout: 8000 });
});

test('clipboard hijack with no user gesture shows a warning toast', async ({ context }) => {
  // (0.15.0) a click-driven copy is never a toast any more; only a background write is.
  const page = await context.newPage();
  await page.goto(BASE + '/clipboard-auto.html');
  // Wait idle: Playwright's own locator polling runs with a user gesture, which would turn the write into a user copy.
  await page.waitForTimeout(4000);
  await expect(page.locator('.scamshield-toast')).toBeVisible({ timeout: 4000 });
});

test('clipboard: a click-driven copy is silent (0.15.0, was a notice toast)', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/clipboard.html');
  await page.bringToFront();
  await page.click('#c');
  await page.waitForTimeout(1200);
  await expect(page.locator('.scamshield-toast')).toHaveCount(0);
  await expect(page.locator('.scamshield-interstitial')).toHaveCount(0);
});

test('clipboard: a user-initiated copy of a shell command shows no toast and is never counted as a threat', async ({ context }) => {
  const page = await context.newPage(); const sw = context.serviceWorkers()[0];
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  await page.goto(BASE + '/clipboard-copy-button.html');
  const before = (await sw.evaluate(() => getSettings())).threatsBlocked || 0;
  // (0.15.0) 'notice' toasts for user-gesture copies are gone: clicking Copy never warns.
  await page.click('#c'); await page.waitForTimeout(1200); await expect(page.locator('.scamshield-toast')).toHaveCount(0);
  await page.click('#c'); await page.waitForTimeout(800); await expect(page.locator('.scamshield-toast')).toHaveCount(0);
  expect((await sw.evaluate(() => getSettings())).threatsBlocked || 0).toBe(before);
  await page.close();
});

test('ClickFix fake-CAPTCHA page is blocked by the interstitial', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/clickfix.html');
  const inter = page.locator('.scamshield-interstitial');
  await expect(inter).toBeVisible({ timeout: 8000 });
  await expect(inter.locator('.ss-card')).toContainText(/CAPTCHA|verification|paste/i);
});

test('fake browser-update overlay page is blocked by the interstitial', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/fake-update.html');
  const inter = page.locator('.scamshield-interstitial');
  await expect(inter).toBeVisible({ timeout: 8000 });
  await expect(inter.locator('.ss-card')).toContainText(/update prompts come from the browser itself/i);
});

test('carrier delivery-fee card page is blocked by the interstitial', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/delivery-fee.html');
  const inter = page.locator('.scamshield-interstitial');
  await expect(inter).toBeVisible({ timeout: 8000 });
  await expect(inter.locator('.ss-card')).toContainText(/DHL/);
  await expect(inter.locator('.ss-card')).toContainText(/card details/i);
});

test('tech-support scare page shows escape overlay', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/techscam.html');
  await expect(page.locator('.scamshield-overlay')).toBeVisible({ timeout: 8000 });
});

// 0.15.0: popular hosts never get the overlay, but user-content hosts of a popular
// registrable (dropbox.com) are not shielded, so a tech-scam page there still does.
test('tech-support scare page on a user-content host of a popular site (dropbox.com) still shows the overlay', async ({ context }) => {
  const sw = context.serviceWorkers()[0];
  // Prove the premise: the registrable IS popular, so only the user-content exemption lets the overlay through.
  expect(await sw.evaluate(() => isPopularHost('scare.dropbox.com'))).toBe(true);
  const page = await context.newPage();
  await page.goto('https://scare.dropbox.com:5600/techscam.html');
  await expect(page.locator('.scamshield-overlay')).toBeVisible({ timeout: 8000 });
});
test('tech-support scare page on a popular host (www.google.com) is shielded: no overlay', async ({ context }) => {
  const page = await context.newPage();
  await page.goto('http://www.google.com:5599/techscam.html');
  await page.waitForTimeout(2500);
  await expect(page.locator('.scamshield-overlay')).toHaveCount(0);
});

// --- techscam.js Permissions-Policy 'unload' guard (v0.11.0, Task P5) ------
// Real, reported bug: on a document whose Permissions-Policy disallows
// 'unload' (e.g. Gmail), content/detectors/techscam.js's beforeunload-
// counting addEventListener override used to forward every registration to
// the real addEventListener, which made the browser raise its policy
// violation *through our frame* — every beforeunload the page's own code
// registered was misattributed to ScamShield in the console.
test('techscam: beforeunload listener still registers normally when Permissions-Policy allows it', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/techscam.html');
  await page.waitForTimeout(300);
  const fired = await page.evaluate(() => new Promise((resolve) => {
    window.addEventListener('beforeunload', () => resolve(true));
    window.dispatchEvent(new Event('beforeunload'));
    setTimeout(() => resolve(false), 500);
  }));
  expect(fired).toBe(true);
});

test('techscam: beforeunload registration does not trigger a Permissions-Policy violation when unload is disallowed', async ({ context }) => {
  const page = await context.newPage();
  const fs = require('fs');
  const path = require('path');
  const body = fs.readFileSync(path.join(__dirname, 'pages', 'techscam.html'), 'utf8');
  await page.route(BASE + '/techscam-nounload.html', (route) => route.fulfill({
    status: 200, contentType: 'text/html', headers: { 'permissions-policy': 'unload=()' }, body
  }));
  const violations = [];
  page.on('console', (msg) => { if (/permissions policy violation/i.test(msg.text())) violations.push(msg.text()); });
  await page.goto(BASE + '/techscam-nounload.html');
  await page.evaluate(() => { try { window.addEventListener('beforeunload', () => {}); } catch (_) {} });
  await page.waitForTimeout(500);
  expect(violations).toEqual([]);
});

test('safe-domain host suppresses warnings even on scammy content', async ({ context }) => {
  const page = await context.newPage();
  // amazon.ae resolves to the local fixtures server (see fixtures.js);
  // lookalike.html carries scam phrases that would otherwise warn.
  await page.goto('https://amazon.ae:5600/lookalike.html');
  await page.waitForTimeout(800);
  await expect(page.locator('.scamshield-banner')).toHaveCount(0);
  await expect(page.locator('.scamshield-overlay')).toHaveCount(0);
});

test('SSO form posting to a known auth provider shows no banner and no submit modal', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/sso-login.html');
  await page.waitForTimeout(800);
  await expect(page.locator('.scamshield-banner.danger')).toHaveCount(0);
  await page.fill('input[name="pw"]', 'secret');
  await page.click('button[type="submit"]');
  await expect(page.locator('.scamshield-overlay')).toHaveCount(0);
  // the form actually submits (navigates to the auth provider)
  await page.waitForURL(/^https:\/\/accounts\.google\.com:5600\/clean\.html/, { timeout: 5000 });
});

// task #16 fix: "Continue with Google" / "Sign in with Facebook" SSO buttons
// carry the brand's name in their own aria-label — that used to feed
// logoAltBrands and get read by scoreDom as the PAGE claiming to *be* Google/
// Facebook, tripping brand-impersonation-content (0.85, danger) purely off a
// third-party SSO affordance on an unrelated site with its own password form.
test('SSO button alt/aria brand text does not trigger brand-impersonation on a non-brand site', async ({ context }) => {
  const page = await context.newPage();
  await page.goto('https://shop.contoso-fixture.com:5600/sso-buttons.html');
  await page.waitForTimeout(1500);
  await expect(page.locator('.scamshield-banner.danger')).toHaveCount(0);
});

test('popup message checker flags a scam text on-device', async ({ context, extensionId }) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.click('#msgcheck summary');
  await popup.fill('#msgtext', 'Your account will be blocked today. Share your OTP to verify: http://verify-bank-login.tk/otp');
  await popup.click('#msgbtn');
  await expect(popup.locator('#msgstatus')).toHaveClass(/dangerous/);
  await popup.fill('#msgtext', 'Team lunch tomorrow at 1pm, bring the slides please.');
  await popup.click('#msgbtn');
  await expect(popup.locator('#msgstatus')).toHaveClass(/safe/);
});

// Served over HTTPS (tests/e2e/server.js :5600, self-signed test-only cert in
// tests/e2e/certs) on a realistic-looking hostname — the URL model is heavily
// weighted on `is_https` (its training negatives are ~all HTTPS, positives ~all
// HTTP), so http://localhost fixtures score ~0.999 "phishing" regardless of
// content, which previously made this un-testable over plain HTTP (see task-12
// fix-round-1 report). Measured for this exact URL: urlRules.score=0.10 (host
// entropy heuristic), URL model prob=0.03, content-model prob=0.38 — all well
// under their thresholds, so the fused verdict stays "safe".
test('ordinary login page stays quiet with page analysis on', async ({ context }) => {
  const page = await context.newPage();
  await page.goto('https://shop.contoso-fixture.com:5600/clean-login.html');
  await page.waitForTimeout(1500);
  await expect(page.locator('.scamshield-banner')).toHaveCount(0);
});
// Same HTTPS fix, on plain https://localhost:5600 this time (no need for a
// realistic hostname here — the point is the content model's own signal, not
// the URL heuristics). Measured: urlRules.score=0, URL model prob=0.20 (well
// under the 0.7 corroboration bar), domRules.score=0 (no scam-phrase/brand/
// foreign-form hits), content-model prob=0.976 (fixture wording tuned per the
// task-12 fix-round-1 report — well above the 0.80 gate). With no corroboration
// available, engine/verdict.js caps the content signal at THRESHOLDS.suspicious,
// so the fused verdict is "suspicious", never "dangerous".
// 0.15.0 doctrine: a flag-less content-model "suspicious" is recorded but never
// interrupts (tier 'quiet'): no banner, verdict + tier still available.
async function extVars(context, page, expressions) {
  const cdp = await context.newCDPSession(page);
  const execContexts = [];
  cdp.on('Runtime.executionContextCreated', (e) => execContexts.push(e.context));
  await cdp.send('Runtime.enable');
  return { cdp, execContexts, read: async () => {
    const extCtx = execContexts.find((c) => c.auxData && c.auxData.type === 'isolated' && /^chrome-extension:\/\//.test(c.origin || ''));
    expect(extCtx).toBeTruthy();
    const out = {};
    for (const [k, expression] of Object.entries(expressions)) {
      out[k] = await cdp.send('Runtime.evaluate', { expression, contextId: extCtx.id, returnByValue: true }).then((r) => r.result.value);
    }
    return out;
  } };
}
test('phishy wording with no URL/rule hits → suspicious verdict, quiet tier (no banner)', async ({ context }) => {
  const page = await context.newPage();
  const ev = await extVars(context, page, { level: 'window.__ssLastVerdict && window.__ssLastVerdict.level', tier: 'window.__ssLastTier' });
  await page.goto(BASE_HTTPS + '/content-suspicious.html');
  await expect.poll(async () => (await ev.read()).tier, { timeout: 8000 }).toBe('quiet');
  expect((await ev.read()).level).toBe('suspicious');
  await expect(page.locator('.scamshield-banner')).toHaveCount(0);
});
test('brand icon + password form on a non-brand host → danger banner with rescue link', async ({ context, extensionId }) => {
  // Inject a test brand table whose only hash is our fixture icon's hash.
  const sw = context.serviceWorkers()[0];
  await sw.evaluate((h) => { globalThis.ScamShield.BRAND_ICONS = { version: 1, brands: [{ key: 'paypal', hashes: [h] }] }; globalThis.__iconCache && globalThis.__iconCache.clear(); }, process.env.SS_TEST_ICON_HASH || '1818181818181818');
  const page = await context.newPage();
  await page.goto(BASE + '/visual-brand.html');
  await expect(page.locator('.scamshield-banner.danger')).toBeVisible({ timeout: 8000 });
  await expect(page.locator('.scamshield-banner .ss-rescue')).toBeVisible();
});
// Regression for a fix-round-2 defect: an on-brand icon match (a site's own
// favicon matching its own brand in the table) must NOT corroborate the
// content model into "dangerous" -- only a genuine visual-impersonation
// mismatch (brand-impersonation-visual, i.e. the icon belongs to a brand
// whose real domain this page is NOT on) may do that. www.aramex.com serving
// its own (test) brand icon is the on-brand case.
//
// Note: the fixture filename is deliberately NOT "content-suspicious-icon.html"
// (as first suggested) -- that exact path text alone drives the URL model to
// ~0.92 regardless of host (a pre-existing, path-length-sensitive quirk of the
// trained model, confirmed on plain https://www.google.com/ too), which would
// corroborate via modelProb >= 0.7 and mask whether the iconMatch fix actually
// works. "same-brand-icon.html" was empirically verified to score ~0.0005 on
// the URL model so this test isolates the icon-corroboration path cleanly.
test('on-brand icon match does not corroborate the content model to dangerous', async ({ context }) => {
  const sw = context.serviceWorkers()[0];
  await sw.evaluate((h) => { globalThis.ScamShield.BRAND_ICONS = { version: 1, brands: [{ key: 'aramex', hashes: [h] }] }; globalThis.__iconCache && globalThis.__iconCache.clear(); }, process.env.SS_TEST_ICON_HASH || '1818181818181818');
  const page = await context.newPage();
  // Attach CDP before navigating so we capture the extension's isolated-world
  // execution context (window.__ssLastVerdict lives there, not in the page's
  // main world that page.evaluate() targets by default).
  const cdp = await context.newCDPSession(page);
  const execContexts = [];
  cdp.on('Runtime.executionContextCreated', (e) => execContexts.push(e.context));
  await cdp.send('Runtime.enable');
  await page.goto('https://www.aramex.com:5600/same-brand-icon.html');
  await expect.poll(() => execContexts.some((c) => c.auxData && c.auxData.type === 'isolated' && /^chrome-extension:\/\//.test(c.origin || '')), { timeout: 8000 }).toBe(true);
  // 0.15.0: still suspicious (never dangerous), but flag-less → quiet tier, no banner.
  await expect.poll(async () => {
    const c = execContexts.find((x) => x.auxData && x.auxData.type === 'isolated' && /^chrome-extension:\/\//.test(x.origin || ''));
    return c ? await cdp.send('Runtime.evaluate', { expression: 'window.__ssLastTier', contextId: c.id, returnByValue: true }).then((r) => r.result.value).catch(() => null) : null;
  }, { timeout: 8000 }).toBe('quiet');
  await expect(page.locator('.scamshield-banner')).toHaveCount(0);
  const extCtx = execContexts.find((c) => c.auxData && c.auxData.type === 'isolated' && /^chrome-extension:\/\//.test(c.origin || ''));
  expect(extCtx).toBeTruthy();
  const level = await cdp.send('Runtime.evaluate', {
    expression: 'window.__ssLastVerdict && window.__ssLastVerdict.level',
    contextId: extCtx.id, returnByValue: true
  }).then((r) => r.result.value);
  expect(level).toBe('suspicious');
});
test('wallet drainer request is intercepted and rejected on cancel', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(BASE + '/drainer.html');
  await page.waitForTimeout(600); // let the MAIN-world hook wrap window.ethereum
  await page.click('#go');
  await expect(page.locator('.scamshield-overlay')).toBeVisible({ timeout: 6000 });
  await expect(page.locator('.scamshield-overlay .ss-actions button').first()).toHaveClass(/ss-primary/);
  await expect(page.locator('.scamshield-overlay .ss-actions button').nth(1)).toHaveClass(/ss-danger-ghost/);
  await page.click('.scamshield-overlay .ss-actions button'); // Cancel (first button)
  await expect.poll(() => page.evaluate(() => window.__rejected), { timeout: 5000 }).toBe(4001);
});

// 0.14.1 (P0-4): the wallet confirmation must not fail open while the user reads.
async function openSlowDrainer(context) {
  const page = await context.newPage();
  await page.goto(BASE + '/drainer-slow.html');
  await page.waitForTimeout(600); // let the MAIN-world hook wrap window.ethereum
  await page.click('#go');
  await expect(page.locator('.scamshield-overlay')).toBeVisible({ timeout: 6000 });
  return page;
}
test('wallet overlay: still pending after 10 s, then Cancel rejects 4001', async ({ context }) => {
  const page = await openSlowDrainer(context);
  await page.waitForTimeout(10000); // past the old 8 s fail-open
  expect(await page.evaluate(() => [window.__settled, window.__reached])).toEqual([null, false]);
  await expect(page.locator('.scamshield-overlay')).toBeVisible();
  await page.click('.scamshield-overlay .ss-actions button'); // Cancel
  await expect.poll(() => page.evaluate(() => window.__settled), { timeout: 5000 }).toBe(4001);
  expect(await page.evaluate(() => window.__reached)).toBe(false);
  await page.close();
});
test('wallet overlay survives an SPA navigation', async ({ context }) => {
  const page = await openSlowDrainer(context);
  await page.evaluate(() => history.pushState({}, '', '#next'));
  await page.waitForTimeout(1200);
  await expect(page.locator('.scamshield-overlay')).toBeVisible();
  expect(await page.evaluate(() => window.__settled)).toBeNull();
  await page.click('.scamshield-overlay .ss-actions button');
  await expect.poll(() => page.evaluate(() => window.__settled), { timeout: 5000 }).toBe(4001);
  await page.close();
});
test('wallet overlay removed by page script denies the request (4001)', async ({ context }) => {
  const page = await openSlowDrainer(context);
  await page.evaluate(() => document.querySelector('scamshield-surface[data-kind=dialog]').remove()); // the overlay lives in a shadow host now (0.15.0)
  await expect.poll(() => page.evaluate(() => window.__settled), { timeout: 5000 }).toBe(4001);
  expect(await page.evaluate(() => window.__reached)).toBe(false);
  await page.close();
});

test('banner has Leave + Report actions and the overlay has evidence rows', async ({ context }) => {
  const page = await context.newPage(); await page.goto(BASE + '/phishing-login.html');
  await expect(page.locator('.scamshield-banner.danger .ss-leave')).toBeVisible({ timeout: 8000 });
  await openMore(page.locator('.scamshield-banner'));
  await expect(page.locator('.scamshield-banner .ss-report')).toBeVisible();
  await page.fill('input[name="pw"]', 'x'); await page.press('input[name="pw"]', 'Enter');
  await expect(page.locator('.scamshield-overlay .ss-evidence li')).not.toHaveCount(0);
  // (0.15.0) the form guard is a modal <dialog> now: the banner behind it is inert until the dialog is dismissed.
  await page.click('.scamshield-overlay .ss-primary'); await expect(page.locator('.scamshield-overlay')).toHaveCount(0);
  await page.click('.scamshield-banner .ss-leave');
  await expect.poll(() => page.url(), { timeout: 5000 }).not.toContain('phishing-login');
});

test('banner: at most three visible controls, the rest in a menu; ✕ pauses the site for an hour', async ({ context }) => {
  const page = await context.newPage(); const sw = context.serviceWorkers()[0];
  // BASE_HTTPS (localhost:5600, TLS), not BASE (localhost:5599, plain http):
  // this fixture's URL model gets a +0.15 noHttps rule hit over plain http
  // (engine/heuristics.js), which corroborates the content-model flag into
  // "dangerous" instead of "suspicious" — the https origin is what keeps this
  // a suspicious-tier verdict, same as the other content-suspicious.html
  // specs in this file. Both origins resolve to hostname 'localhost', so the
  // pausedSites key asserted below is unaffected.
  // 0.15.0: content-suspicious.html is now quiet (doctrine), so the banner UI is exercised on the
  // dangerous phishing-login fixture; the banner chrome is identical, only the role differs (alert).
  await page.goto(BASE + '/phishing-login.html'); const banner = page.locator('.scamshield-banner.danger');
  await expect(banner).toBeVisible({ timeout: 8000 }); await expect(banner).toHaveAttribute('role', 'alert');
  expect(await banner.locator('.ss-acts > button:visible').count()).toBeLessThanOrEqual(3);
  await banner.locator('.ss-more').click(); await expect(banner.locator('.ss-menu .ss-report')).toBeVisible();
  await page.keyboard.press('Escape'); await expect(banner.locator('.ss-menu')).toBeHidden();
  // 0.14.1: the ✕ says what it does (visible text + aria-label + title), not a bare glyph.
  await expect(banner.locator('.ss-x')).toContainText('Hide for an hour');
  await expect(banner.locator('.ss-x')).toHaveAttribute('aria-label', 'Hide for an hour');
  await expect(banner.locator('.ss-x')).toHaveAttribute('title', 'Hide for an hour');
  await banner.locator('.ss-x').click(); await expect(banner).toHaveCount(0);
  const s = await sw.evaluate(() => getSettings()); expect(s.pausedSites['localhost']).toBeGreaterThan(Date.now() + 59 * 60e3);
  await page.reload(); await page.waitForTimeout(1500); await expect(page.locator('.scamshield-banner')).toHaveCount(0); await page.close();
});

// 0.14.1: the labelled ✕ must stay inside a 320px viewport in the longest locales and in RTL.
for (const [lang, dir] of [['de', 'ltr'], ['ta', 'ltr'], ['ar', 'rtl'], ['ur', 'rtl']]) {
  test(`banner ✕ label fits a 320px viewport in ${lang}`, async ({ context }) => {
    const sw = context.serviceWorkers()[0];
    await sw.evaluate((l) => setSettings({ uiLang: l }), lang).catch(async () => { await sw.evaluate((l) => chrome.storage.local.set({ settings: { uiLang: l } }), lang); });
    const page = await context.newPage(); await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(BASE + '/phishing-login.html'); // 0.15.0: dangerous fixture; flag-less suspicious is quiet now
    const banner = page.locator('.scamshield-banner.danger'); await expect(banner).toBeVisible({ timeout: 8000 });
    await expect(banner).toHaveAttribute('dir', dir);
    const x = banner.locator('.ss-x'); await expect(x.locator('.ss-x-label')).not.toHaveText('Hide for an hour');
    const b = await x.boundingBox(); expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + b.width).toBeLessThanOrEqual(320);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.close();
  });
}
