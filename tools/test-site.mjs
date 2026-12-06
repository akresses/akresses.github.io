// End-to-end front-end checks against the mock backend, plus screenshots.
// Expects: site test copy served at SITE (default http://127.0.0.1:8000) whose form action points at
// the mock (default http://127.0.0.1:8001/exec). Run via tools/run-local-tests.sh.
import { createRequire } from 'module';
import path from 'path'; import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '/opt/npm-tools/node_modules/playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'docs/screens');
const SITE = process.env.SITE || 'http://127.0.0.1:8000';
const MOCK = process.env.MOCK || 'http://127.0.0.1:8001';

let passed = 0, failed = 0;
function check(cond, msg) { if (cond) { passed++; console.log('  ok  ' + msg); } else { failed++; console.log('  FAIL ' + msg); } }
const mode = (m) => fetch(`${MOCK}/__mode?set=${m}`);
const log = async () => (await fetch(`${MOCK}/__log`)).json();
const reset = () => fetch(`${MOCK}/__reset`);

const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome' });
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

async function fill(page, email = 'dana@example.com') {
  await page.fill('#f-name', 'Dana Whitfield');
  await page.fill('#f-email', email);
  await page.fill('#f-met', 'Coffee line, talked about grid storage');
  await page.fill('#f-next', 'Pilot plan for the 2027 demo site');
}

// ---------- Screenshots: phone + desktop, default state ----------
{
  await mode('ok'); await reset();
  const ctx = await browser.newContext(phone);
  const page = await ctx.newPage();
  const errors = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${SITE}/?src=qr`, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(1800);
  await page.screenshot({ path: `${SHOTS}/mobile-390-fold.png` });
  await page.screenshot({ path: `${SHOTS}/mobile-390-full.png`, fullPage: true });
  check(new URL(page.url()).search === '', '?src=qr removed from the address bar after load');
  await page.waitForTimeout(500);
  const pings = (await log()).filter((r) => r.method === 'GET' && r.query && r.query.v === '1');
  check(pings.length === 1 && pings[0].query.src === 'qr', `exactly one visit ping, src=qr (got ${JSON.stringify(pings.map((p) => p.query))})`);
  check(pings.every((p) => !p.cookie), 'visit ping carries no cookies');
  check((await page.inputValue('input[name=src]')) === 'qr', 'form src field = qr');
  const box = await page.locator('#f-email').boundingBox();
  check(box && box.y + box.height < 660, `email input ends above 660px on a 390x844 phone (y=${Math.round(box.y + box.height)})`);
  const skipBox = await page.locator('#skiplink').boundingBox();
  check(skipBox && skipBox.height >= 44, 'skip link target >= 44px');
  check(errors.length === 0, 'no console errors / CSP violations' + (errors.length ? ': ' + errors.join(' | ') : ''));
  // Skip link moves focus to contact actions
  await page.click('#skiplink'); await page.waitForTimeout(800);
  check(await page.evaluate(() => document.activeElement && document.activeElement.id === 'connect-h'), 'skip link moves focus to "Stay in touch"');
  await ctx.close();

  const dctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const d = await dctx.newPage();
  await d.goto(SITE + '/', { waitUntil: 'load' }); await d.evaluate(() => document.fonts.ready); await d.waitForTimeout(1800);
  await d.screenshot({ path: `${SHOTS}/desktop-1440.png` });
  await d.screenshot({ path: `${SHOTS}/desktop-1440-full.png`, fullPage: true });
  const pos = await d.evaluate(() => getComputedStyle(document.getElementById('connect')).position);
  check(pos === 'sticky', 'desktop: contact panel is sticky');
  const fb = await d.locator('.note').boundingBox(), cb = await d.locator('#connect').boundingBox();
  check(cb.x > fb.x + fb.width - 1, 'desktop: two columns (form left, panel right)');
  await dctx.close();
}

// ---------- Reflow (QA-001): narrow phones, and text enlarged to 200% ----------
{
  const overflow = () => {
    const iw = document.documentElement.clientWidth;
    const clipped = [...document.querySelectorAll('.btn, .input, h1, h2, p')].filter((e) => e.getBoundingClientRect().right > iw + 0.5 || e.scrollWidth > e.clientWidth + 1);
    return { sw: document.documentElement.scrollWidth, iw, clipped: clipped.map((e) => e.className || e.tagName).slice(0, 5) };
  };
  // Approximates Android/iOS font scaling, which also scales px-sized text: every font-size x2.
  const scaleText = () => {
    const els = [...document.querySelectorAll('body, body *')];
    const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
    els.forEach((e, i) => { e.style.fontSize = (sizes[i] * 2) + 'px'; });
  };
  for (const w of [320, 360, 375, 390]) {
    for (const zoom of [1, 2]) {
      const c = await browser.newContext({ viewport: { width: w, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
      const p = await c.newPage();
      await p.goto(SITE + '/', { waitUntil: 'load' });
      if (zoom === 2) await p.evaluate(scaleText);
      await p.waitForTimeout(150);
      const r = await p.evaluate(overflow);
      check(r.sw <= r.iw && r.clipped.length === 0, `${w}px, text ${zoom * 100}%: no horizontal overflow (scrollWidth ${r.sw}, viewport ${r.iw}${r.clipped.length ? ', clipped: ' + r.clipped.join(' ') : ''})`);
      if ((w === 320 || w === 360) && zoom === 1) await p.screenshot({ path: `${SHOTS}/mobile-${w}-full.png`, fullPage: true });
      if (w === 360 && zoom === 2) { await p.locator('#connect').scrollIntoViewIfNeeded(); await p.screenshot({ path: `${SHOTS}/mobile-360-text200-actions.png` }); }
      await c.close();
    }
  }
}

// ---------- Form states (phone) ----------
const ctx = await browser.newContext(phone);
const page = await ctx.newPage();

// 1. Client-side validation
await page.goto(SITE + '/', { waitUntil: 'load' });
await page.click('#f-submit');
check(await page.getAttribute('#f-name', 'aria-invalid') === 'true', 'empty submit: name aria-invalid');
check(await page.isVisible('#f-name-err') && await page.isVisible('#f-email-err'), 'empty submit: both error messages visible');
check(await page.evaluate(() => document.activeElement.id) === 'f-name', 'empty submit: focus moves to first invalid field');
check((await page.textContent('#form-status')).includes('fix'), 'status live region announces the problem');
await page.fill('#f-name', 'Dana Whitfield'); await page.fill('#f-email', 'dana@example');
await page.locator('#f-email').blur();
check(await page.isVisible('#f-email-err') && !(await page.isVisible('#f-name-err')), 'blur validation: bad email flagged, fixed name cleared');
await page.locator('#f-email').scrollIntoViewIfNeeded();
await page.screenshot({ path: `${SHOTS}/state-field-error.png` });
check((await log()).filter((r) => r.method === 'POST').length === 0, 'invalid form sends nothing');

// 2. Submitting + 3. Success (also checks the <3 s guard and request shape)
await reset(); await mode('slow');
await page.goto(SITE + '/', { waitUntil: 'load' });
const t0 = Date.now();
await fill(page);
await page.click('#f-submit');
await page.waitForTimeout(200);
check(await page.getAttribute('#f-submit', 'aria-disabled') === 'true', 'submitting: button aria-disabled');
check((await page.textContent('#f-submit')).includes('Sending'), 'submitting: label "Sending…"');
check(await page.isVisible('#f-submit .spinner'), 'submitting: spinner visible');
await page.click('#f-submit', { force: true }); // repeat tap is ignored
await page.locator('#f-submit').scrollIntoViewIfNeeded();
await page.screenshot({ path: `${SHOTS}/state-submitting.png` });
await page.waitForSelector('#sent:not([hidden])', { timeout: 15000 });
const posts = (await log()).filter((r) => r.method === 'POST');
check(posts.length === 1, `exactly one POST despite repeat tap (got ${posts.length})`);
const p0 = posts[0] || { params: {} };
check(!(await log()).some((r) => r.method === 'OPTIONS'), 'no CORS preflight (OPTIONS) sent');
check(/application\/x-www-form-urlencoded/.test(p0.ctype || ''), 'POST is form-urlencoded (CORS-simple): ' + p0.ctype);
check(Number(p0.params.t) >= 3000, `time-on-page sent and >= 3000 ms even when submitted fast (t=${p0.params.t}, wall ${Date.now() - t0} ms)`);
check(p0.params.website === '' && p0.params.mode === 'json' && p0.params.src === 'direct', 'honeypot empty, mode=json, src=direct');
check(p0.params.how_we_met && p0.params.next_topic, 'optional fields sent');
check(!p0.cookie, 'POST carries no cookies');
check(await page.evaluate(() => document.activeElement.id) === 'sent', 'success: focus moves to the confirmation');
check((await page.textContent('#sent')).includes('dana@example.com') && (await page.textContent('#sent')).includes("I’ve got your note too"), 'success copy shows the email + corrected wording');
check(await page.isHidden('#note-form') && await page.isHidden('#skiplink') && await page.isHidden('#note-intro'), 'success: form, intro and skip link hidden');
check(await page.isVisible('#connect .actions'), 'success: contact actions still visible');
await page.screenshot({ path: `${SHOTS}/state-success.png` });

// 4. Failure: HTTP 500, blocked CORS response, server says busy / invalid
for (const m of ['error', 'nocors', 'busy']) {
  await mode(m);
  await page.goto(SITE + '/', { waitUntil: 'load' });
  await fill(page, `x-${m}@example.com`);
  await page.click('#f-submit');
  await page.waitForSelector('#form-alert:not([hidden])', { timeout: 25000 });
  const kept = await page.inputValue('#f-next');
  const href = await page.getAttribute('#alert-mail', 'href');
  check(kept === 'Pilot plan for the 2027 demo site' && /body=.*Pilot%20plan/.test(href), `failure (${m}): alert shown, text kept, mailto fallback pre-filled`);
  check(await page.getAttribute('#f-submit', 'aria-disabled') === null, `failure (${m}): button back to normal`);
  if (m === 'error') { await page.locator('#form-alert').scrollIntoViewIfNeeded(); await page.screenshot({ path: `${SHOTS}/state-failure.png` }); }
}
await mode('invalid');
await page.goto(SITE + '/', { waitUntil: 'load' });
await fill(page); await page.click('#f-submit');
await page.waitForSelector('#f-email-err:not([hidden])', { timeout: 15000 });
check(await page.getAttribute('#f-email', 'aria-invalid') === 'true', 'server-side "invalid" maps onto the field error');
await ctx.close();

// 5. No JavaScript: plain POST lands on the backend's HTML thank-you page
{
  await mode('ok'); await reset();
  const nctx = await browser.newContext({ ...phone, javaScriptEnabled: false });
  const np = await nctx.newPage();
  await np.goto(SITE + '/', { waitUntil: 'load' });
  await fill(np);
  await Promise.all([np.waitForNavigation(), np.click('#f-submit')]);
  const posted = (await log()).filter((r) => r.method === 'POST')[0] || { params: {} };
  check(posted.params.mode === 'html' && posted.params.t === 'nojs' && posted.params.src === 'nojs', 'no-JS: native POST with mode=html, t=nojs, src=nojs');
  check((await np.textContent('h1')).includes('Sent'), 'no-JS: lands on thank-you page');
  await np.goto(SITE + '/', { waitUntil: 'load' });
  await np.click('#f-submit');
  check(np.url().startsWith(SITE), 'no-JS: native required/type=email validation blocks an empty submit');
  await nctx.close();
}
await browser.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
