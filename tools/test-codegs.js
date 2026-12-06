#!/usr/bin/env node
/* Runs apps-script/Code.gs in Node against in-memory mocks of SpreadsheetApp, MailApp,
 * CacheService, LockService, PropertiesService, ScriptApp. Checks the main paths and writes
 * apps-script/email-preview.html. Usage: node tools/test-codegs.js */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const code = fs.readFileSync(path.join(ROOT, 'apps-script', 'Code.gs'), 'utf8');

function makeEnv(opts) {
  opts = opts || {};
  const sheets = {};
  const sent = [];
  const props = Object.assign({}, opts.props || {});
  const triggers = [];
  let quota = opts.quota == null ? 100 : opts.quota;
  const cache = {};
  const hooks = { beforeSend: null, appendThrows: 0 };
  function makeSheet(name) {
    const rows = [];
    return {
      name, rows,
      getLastRow: () => rows.length,
      appendRow: (r) => { if (hooks.appendThrows > 0 && name === 'Contacts') { hooks.appendThrows--; throw new Error('Service Spreadsheets timed out'); } rows.push(r.slice()); },
      getRange: (a, b, c, d) => {
        if (typeof a === 'string') return { setNumberFormat() { return this; } };
        const r0 = a - 1, c0 = b - 1, nr = c || 1, nc = d || 1;
        return {
          setValues: (v) => { v.forEach((row, i) => { rows[r0 + i] = rows[r0 + i] || []; row.forEach((x, j) => { rows[r0 + i][c0 + j] = x; }); }); },
          setValue: (v) => { rows[r0] = rows[r0] || []; rows[r0][c0] = v; },
          getValues: () => rows.slice(r0, r0 + nr).map((r) => { const o = []; for (let j = 0; j < nc; j++) o.push(r[c0 + j] === undefined ? '' : r[c0 + j]); return o; }),
          setFontWeight() { return this; }
        };
      },
      setFrozenRows() {}
    };
  }
  sheets.Sheet1 = makeSheet('Sheet1');           // the CSV's original tab: must stay untouched
  sheets.Sheet1.rows.push(['Name', 'Email']);
  const ss = {
    getId: () => 'SSID', getUrl: () => 'https://docs.google.com/spreadsheets/d/SSID/edit',
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => (sheets[n] = makeSheet(n))
  };
  const trig = (fn) => {
    const t = { fn, spec: [] };
    const chain = new Proxy({}, { get: (_, k) => (k === 'create' ? () => { triggers.push(t); return t; } : (...a) => { t.spec.push(k + '(' + a.join(',') + ')'); return chain; }) });
    return chain;
  };
  const ctx = {
    console: { log() {}, warn() {}, error: (m) => { if (opts.verbose) console.error(m); } },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => ss, flush() {} },
    MailApp: {
      getRemainingDailyQuota: () => quota,
      sendEmail: (o) => {
        if (hooks.beforeSend) hooks.beforeSend(o);
        if (opts.failSend || quota < 1) throw new Error('Service invoked too many times for one day: email.');
        quota--; sent.push(o);
      }
    },
    CacheService: { getScriptCache: () => ({
      get: (k) => (k in cache ? cache[k] : null), put: (k, v) => { cache[k] = String(v); }, remove: (k) => { delete cache[k]; }
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); },
      getProperties: () => Object.assign({}, props), deleteProperty: (k) => { delete props[k]; }
    }) },
    ScriptApp: { getProjectTriggers: () => [], deleteTrigger() {}, newTrigger: (fn) => trig(fn) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }) },
    Utilities: {
      formatDate: (d, tz, f) => { const x = d.toISOString(); return f.replace('yyyy', x.slice(0, 4)).replace('MM', x.slice(5, 7)).replace('dd', x.slice(8, 10)).replace('HH', x.slice(11, 13)); },
      computeDigest: (alg, s) => Array.from(crypto.createHash('sha256').update(s, 'utf8').digest()),
      base64EncodeWebSafe: (b) => Buffer.from(b).toString('base64url'),
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' }
    },
    ContentService: {
      MimeType: { JSON: 'json', TEXT: 'text' },
      createTextOutput: (s) => ({ _body: s, setMimeType(m) { this._mime = m; return this; } })
    },
    HtmlService: {
      createHtmlOutput: (h) => ({ _html: h, setTitle(t) { this._title = t; return this; }, addMetaTag() { return this; } })
    }
  };
  vm.createContext(ctx);
  let src = code;
  if (opts.patch) src = opts.patch(src);
  vm.runInContext(src, ctx, { filename: 'Code.gs' });
  if (opts.before) opts.before(ss);
  if (opts.setup !== false) ctx.setup();
  return { ctx, sheets, sent, cache, props, triggers, hooks, C: () => sheets.Contacts, setQuota: (q) => { quota = q; },
    visitorSent: () => sent.filter((m) => m.replyTo === 'akresses@nexightgroup.com'),
    ownerSent: () => sent.filter((m) => m.name === 'Contact page') };
}

const good = { name: 'Dana Whitfield', email: 'Dana@Example.COM', how_we_met: 'Coffee line, talked about grid storage', next_topic: 'Pilot plan\nfor 2027', website: '', t: '8000', src: 'qr', mode: 'json' };
const post = (env, p) => env.ctx.doPost({ parameter: Object.assign({}, good, p || {}) });
const json = (out) => JSON.parse(out._body);
const mode = (m) => (s) => s.replace("OWNER_ALERT_MODE: 'per-contact'", "OWNER_ALERT_MODE: '" + m + "'");
let n = 0; const ok = (name) => { n++; console.log('  ok  ' + name); };

// 1. Happy path + per-contact owner alert (default)
{
  const env = makeEnv();
  assert.ok(env.triggers.some((t) => t.fn === 'processQueue' && t.spec.join() === 'timeBased(),everyHours(1)'));
  assert.ok(env.triggers.some((t) => t.fn === 'sendDigest' && /everyDays\(1\),atHour\(21\),inTimezone\(America\/New_York\)/.test(t.spec.join())));
  assert.deepStrictEqual(json(post(env)), { ok: true });
  const row = env.C().rows[1];
  assert.deepStrictEqual(env.C().rows[0], ['Timestamp', 'Name', 'Email', 'How we met', 'What next', 'Source', 'Email status', 'Owner alert', 'ID']);
  assert.strictEqual(row[2], 'Dana@example.com'); assert.strictEqual(row[5], 'qr');
  assert.strictEqual(row[6], 'Sent'); assert.strictEqual(row[7], 'Alert sent'); assert.ok(/^c[0-9a-z]+$/.test(row[8]));
  assert.strictEqual(env.sent.length, 2);
  assert.strictEqual(env.sent[0].to, 'Dana@example.com');
  assert.strictEqual(env.sent[0].name, 'Andrew Kresses'); assert.strictEqual(env.sent[0].replyTo, 'akresses@nexightgroup.com');
  assert.ok(env.sent[0].htmlBody.includes('Pilot plan<br>for 2027'));
  assert.strictEqual(env.sent[1].to, 'akresses@nexightgroup.com'); assert.ok(/^New contact: Dana Whitfield/.test(env.sent[1].subject));
  assert.deepStrictEqual(env.sheets.Sheet1.rows, [['Name', 'Email']]);
  ok('setup installs hourly queue + 9 pm ET digest; valid post -> row Sent + per-contact alert; original tab untouched');
  assert.ok(json(post(env, { email: 'dana@example.com', next_topic: 'Corrected: pilot in Q2' })).ok);
  assert.strictEqual(env.C().rows.length, 2); assert.strictEqual(env.sent.length, 2);
  assert.strictEqual(env.C().rows[1][4], 'Corrected: pilot in Q2');
  ok('same email within 10 min -> success, no new row or email, row updated with the newer note (QA-010)');
}
// 2. Owner alert reserve + digest
{
  const env = makeEnv({ quota: 26 });
  post(env, { email: 'a1@example.com' });                 // 25 left after the visitor email: not above the reserve
  assert.strictEqual(env.ownerSent().length, 0); assert.strictEqual(env.C().rows[1][7], 'Digest pending');
  post(env, { email: 'a2@example.com', name: 'Second Person' });
  assert.strictEqual(env.ctx.sendDigest(), 'sent 2');
  const d = env.ownerSent()[0];
  assert.ok(/^2 new contacts/.test(d.subject) && d.body.includes('Second Person') && d.body.includes('a1@example.com'));
  assert.ok(/^In digest \d{4}-\d\d-\d\d$/.test(env.C().rows[1][7]));
  assert.strictEqual(env.ctx.sendDigest(), 'none');
  ok('per-contact alerts stop at the quota reserve; skipped contacts go into one nightly digest, once');
  const dg = makeEnv({ patch: mode('digest') });
  post(dg, { email: 'd1@example.com' }); post(dg, { email: 'd2@example.com' });
  assert.strictEqual(dg.ownerSent().length, 0);
  assert.strictEqual(dg.ctx.sendDigest(), 'sent 2');
  const off = makeEnv({ patch: mode('off') });
  post(off); assert.strictEqual(off.sent.length, 1); assert.strictEqual(off.C().rows[1][7], ''); assert.strictEqual(off.ctx.sendDigest(), 'off');
  ok("OWNER_ALERT_MODE 'digest' -> nightly digest only; 'off' -> no owner email");
}
// 3. Bots -> fake success, logged to Rejected, nothing emailed
{
  const env = makeEnv();
  for (const p of [{ website: 'http://spam' }, { email: 'b@x.org', t: '1200' }, { email: 'c@x.org', t: '' }]) assert.ok(json(post(env, p)).ok);
  assert.strictEqual(env.C().rows.length, 1); assert.strictEqual(env.sent.length, 0);
  assert.deepStrictEqual(env.sheets.Rejected.rows.slice(1).map((r) => r[1]), ['honeypot', 'too fast', 'no timer']);
  ok('honeypot / <3 s / missing timer -> fake success, nothing emailed, kept in "Rejected" tab (QA-011)');
}
// 4. Validation + sanitising (generic link neutralisation, QA-005)
{
  const env = makeEnv({ patch: mode('off') });
  const r = json(post(env, { name: '  ', email: 'dana@example' }));
  assert.strictEqual(r.code, 'invalid'); assert.ok(r.fields.name && r.fields.email);
  for (const bad of ['a@b', 'a b@c.com', 'a@b.c', 'x@y.com,z@w.com', 'x@y.com\nBcc: z@w.com', '.a@b.com', 'a..b@c.com']) {
    assert.strictEqual(json(post(env, { email: bad })).code, 'invalid', bad);
  }
  ok('invalid name/email rejected with field messages (incl. header-injection and multi-address attempts)');
  const clean = (s) => env.ctx.cleanText_(s, 500, true);
  for (const s of ['prize.to', 'evil.fr/x', 'win.in', 'crypto.pro', 'invoice.zip', 'free.bet', '10.0.0.1/login', 'http://192.168.0.1/x',
    'evil。com', 'ｅｖｉｌ．ｃｏｍ', 'hxxps://evil.com', 'gov.uk.tax-refund.help', 'exämple.de/x', 'HTTPS://EVIL.COM', 'bit.ly/abc', 'a@b.co',
    'пример.рф', 'evil.io:8080/x', 'Evil.com', 'EVIL.COM/x']) {
    assert.ok(/^\[(link|email) removed\]$/.test(clean(s)), s + ' => ' + clean(s));
  }
  for (const s of ['e.g. grid storage', 'U.S. policy', '3.5 GW', 'J.R. Smith', 'Ph.D. student', 'talked about Node.js and ASP.NET',
    'from St.Louis', 'Q3 results.Next steps', 'v2.0 pilot', 'next.js and vue.js']) assert.strictEqual(clean(s), s);
  const evil = { email: 'e@x.org', name: '=HYPERLINK("http://evil.com","click")', how_we_met: '<b>Hi</b> visit https://spam.example/buy', next_topic: 'x'.repeat(5000) };
  assert.ok(json(post(env, evil)).ok);
  const row = env.C().rows[1];
  assert.ok(row[1].startsWith("'="), 'formula neutralised: ' + row[1]);
  assert.ok(!/https?:|evil\.com|<b>/.test(row[1] + row[3]), row[3]);
  assert.strictEqual(row[4].length, 1000);
  ok('links/IPs/IDN/full-width neutralised; Node.js, ASP.NET, St.Louis, e.g. kept (QA-021); formula injection blocked; caps applied');
}
// 5. Quota/daily cap -> Queued -> processQueue; "Sending" never re-sent
{
  const env = makeEnv({ quota: 0, patch: mode('off') });
  assert.ok(json(post(env)).ok);
  assert.strictEqual(env.C().rows[1][6], 'Queued');
  env.ctx.processQueue(); assert.strictEqual(env.C().rows[1][6], 'Queued');
  env.setQuota(5); env.ctx.processQueue();
  assert.strictEqual(env.C().rows[1][6], 'Sent (from queue)'); assert.strictEqual(env.sent.length, 1);
  ok('quota 0 -> "Queued" (visitor still sees success); processQueue sends once quota returns');
  const capped = makeEnv({ patch: (s) => mode('off')(s).replace('DAILY_VISITOR_EMAIL_CAP: 70', 'DAILY_VISITOR_EMAIL_CAP: 2') });
  ['c1', 'c2', 'c3'].forEach((e) => post(capped, { email: e + '@example.com' }));
  assert.deepStrictEqual(capped.C().rows.slice(1).map((r) => r[6]), ['Sent', 'Sent', 'Queued']);
  capped.ctx.processQueue(); assert.strictEqual(capped.C().rows[3][6], 'Queued');
  ok('daily visitor-email cap: extra contacts stay "Queued" (processQueue respects the cap too)');
  const st = makeEnv({ patch: mode('off') });
  st.C().rows.push([new Date(Date.now() - 20 * 60000), 'S', 's@example.com', '', '', 'qr', 'Sending', '', 'cx1']);
  st.C().rows.push([new Date(Date.now() - 20 * 60000), 'P', 'p@example.com', '', '', 'qr', 'Pending', '', '']);
  st.ctx.processQueue();
  assert.strictEqual(st.C().rows[1][6], 'Check: send not confirmed'); assert.strictEqual(st.C().rows[2][6], 'Sent (from queue)');
  assert.deepStrictEqual(st.sent.map((m) => m.to), ['p@example.com']);
  ok('stale "Sending" -> flagged for review, never re-sent (QA-018); stale legacy "Pending" retried');
}
// 6. Status is written by row ID, even if rows move during the send (QA-017)
{
  const env = makeEnv({ patch: mode('off') });
  post(env, { email: 'first@example.com' });
  env.hooks.beforeSend = () => { env.C().rows.splice(1, 0, [new Date(), 'Inserted', 'x@example.com', '', '', 'qr', 'Sent', '', 'cX']); };
  post(env, { email: 'second@example.com' });
  const byEmail = Object.fromEntries(env.C().rows.slice(1).map((r) => [r[2], r[6]]));
  assert.deepStrictEqual(byEmail, { 'x@example.com': 'Sent', 'first@example.com': 'Sent', 'second@example.com': 'Sent' });
  ok('row inserted above during a send -> status still lands on the right row');
}
// 7. Retry after a transient Sheets error stores and sends (QA-006)
{
  const env = makeEnv({ patch: mode('off') });
  env.hooks.appendThrows = 1;
  assert.deepStrictEqual(json(post(env, { email: 'retry@example.com' })), { ok: false, code: 'error' });
  assert.deepStrictEqual(json(post(env, { email: 'retry@example.com' })), { ok: true });
  assert.strictEqual(env.C().rows.length, 2); assert.strictEqual(env.sent.length, 1);
  ok('append fails -> error shown; the retry is stored and emailed (not treated as a duplicate)');
}
// 8. Kill switch, end date, no-JS cap (QA-004)
{
  const env = makeEnv({ props: { ACCEPTING: 'false' } });
  assert.ok(json(post(env)).ok);
  assert.strictEqual(env.C().rows[1][6], 'Held: paused (no email)'); assert.strictEqual(env.sent.length, 0);
  env.ctx.processQueue(); assert.strictEqual(env.sent.length, 0);
  env.props.ACCEPTING = 'true'; post(env, { email: 'z@example.com' }); assert.strictEqual(env.visitorSent().length, 1);
  ok('ACCEPTING=false -> rows logged as Held, no emails at all; ACCEPTING=true resumes');
  const ended = makeEnv({ patch: (s) => s.replace("AUTO_SEND_UNTIL: '2027-01-31'", "AUTO_SEND_UNTIL: '2020-01-01'") });
  post(ended); assert.strictEqual(ended.C().rows[1][6], 'Held: after end date (no email)'); assert.strictEqual(ended.visitorSent().length, 0);
  ok('after AUTO_SEND_UNTIL -> log only');
  const nj = makeEnv({ patch: (s) => mode('off')(s).replace('NOJS_DAILY_CAP: 10', 'NOJS_DAILY_CAP: 2') });
  ['n1', 'n2', 'n3'].forEach((e) => post(nj, { email: e + '@example.com', t: 'nojs', mode: 'html', src: 'nojs' }));
  assert.deepStrictEqual(nj.C().rows.slice(1).map((r) => r[6]), ['Sent', 'Sent', 'Held: no-JS daily limit (no email)']);
  assert.ok(nj.C().rows.slice(1).every((r) => r[5] === 'nojs'));
  ok('no-JS posts (no timer) have their own daily email cap; source recorded as "nojs", not "direct"');
}
// 8b. Daily caps hold under overlapping requests (QA-019): each send starts another request mid-flight
{
  const env = makeEnv({ quota: 1000, patch: mode('off') });
  const orig = env.ctx.MailApp.sendEmail; let depth = 0, k = 0;
  env.ctx.MailApp.sendEmail = (o) => { if (depth < 25) { depth++; post(env, { t: 'nojs', mode: 'html', email: 'cc' + (k++) + '@example.com' }); } return orig(o); };
  post(env, { t: 'nojs', mode: 'html', email: 'cc-start@example.com' });
  assert.strictEqual(env.visitorSent().length, 10, 'sent ' + env.visitorSent().length);
  assert.ok(env.C().rows.slice(1).filter((r) => /^Held: no-JS/.test(r[6])).length >= 1);
  assert.strictEqual(env.props[Object.keys(env.props).find((key) => /^n_nojs/.test(key))], '10');
  ok('overlapping no-JS posts -> exactly 10 emails (cap slot reserved inside the lock), the rest Held');
  const f = makeEnv({ patch: (s) => mode('off')(s).replace('DAILY_VISITOR_EMAIL_CAP: 70', 'DAILY_VISITOR_EMAIL_CAP: 1'), failSend: true });
  post(f, { email: 'f1@example.com' });
  assert.strictEqual(Object.entries(f.props).filter(([key]) => /^n_visitor/.test(key)).map(([, v]) => v).join(), '0');
  ok('failed send releases its reserved slot');
}
// 9. Global hourly cap
{
  const env = makeEnv({ quota: 1000, patch: mode('off') });
  let last;
  for (let i = 0; i < 31; i++) last = json(post(env, { email: 'p' + i + '@example.com' }));
  assert.deepStrictEqual(last, { ok: false, code: 'busy' });
  assert.strictEqual(env.C().rows.length, 31);
  ok('31st submission in an hour -> {ok:false, code:"busy"}');
}
// 10. Queued recipient integrity with a leading quote or symbol (QA-009)
{
  const env = makeEnv({ quota: 0, patch: mode('off') });
  const addrs = ["'victim@example.com", '=cmd@example.com', '-x@example.com', "o'neil@example.com"];
  addrs.forEach((a) => post(env, { email: a }));
  // Model Sheets' automatic format: a leading ' is a text marker and is not stored.
  env.C().rows.slice(1).forEach((r) => { if (/^'/.test(r[2])) r[2] = r[2].slice(1); });
  env.setQuota(100); env.ctx.processQueue();
  assert.deepStrictEqual(env.sent.map((m) => m.to), addrs);
  ok('queued emails go to exactly the submitted address, even with a leading quote or symbol');
}
// 11. No-JS HTML responses
{
  const env = makeEnv({ patch: mode('off') });
  const out = post(env, { mode: 'html', t: 'nojs' });
  assert.ok(out._html.includes('Sent — check your inbox') && out._html.includes('<base target="_top">'));
  assert.ok(post(env, { mode: 'html', t: 'nojs', email: 'nope' })._html.includes('Enter an email like'));
  ok('plain form post -> branded HTML thank-you / error page');
}
// 12. Visits
{
  const env = makeEnv();
  env.ctx.doGet({ parameter: { v: '1', src: 'qr' } });
  env.ctx.doGet({ parameter: { v: '1', src: '<script>' } });
  env.ctx.doGet({ parameter: { v: '1' } });
  env.ctx.doGet({ parameter: {} });
  assert.deepStrictEqual(env.sheets.Visits.rows.slice(1).map((r) => r[1]), ['qr', 'other', 'direct']);
  for (let i = 0; i < 400; i++) env.ctx.doGet({ parameter: { v: '1', src: 'qr' } });
  assert.ok(env.sheets.Visits.rows.length <= 301);
  ok('visit ping -> whitelisted source only; bare GET records nothing; 300/hour cap (QA-014)');
}
// 13. Upgrade path: an existing 7-column Contacts tab gets the new headers
{
  const env = makeEnv({ before: (ss) => { ss.insertSheet('Contacts').rows.push(['Timestamp', 'Name', 'Email', 'How we met', 'What next', 'Source', 'Email status']); } });
  assert.deepStrictEqual(env.sheets.Contacts.rows[0].slice(7), ['Owner alert', 'ID']);
  ok('setup() on an older 7-column Contacts tab adds the "Owner alert" and "ID" headers');
}

// Email preview with sample data
{
  const env = makeEnv();
  const m = env.ctx.buildEmail_({ name: 'Dana Whitfield', email: 'dana@example.com',
    met: 'Coffee line at the conference, talked about grid storage', next: 'Your pilot plan for the 2027 demo site,\nand who else I should introduce you to.' });
  fs.writeFileSync(path.join(ROOT, 'apps-script', 'email-preview.html'),
    '<!-- Generated by tools/test-codegs.js from buildEmail_() in Code.gs. Subject: ' + m.subject + ' -->\n' + m.html);
  fs.writeFileSync(path.join(ROOT, 'apps-script', 'email-preview.txt'), 'Subject: ' + m.subject + '\n\n' + m.text + '\n');
  ok('wrote apps-script/email-preview.html and email-preview.txt');
}
console.log('\n' + n + ' checks passed');
