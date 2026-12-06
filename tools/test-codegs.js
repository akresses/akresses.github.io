#!/usr/bin/env node
/* Runs apps-script/Code.gs in Node against in-memory mocks of SpreadsheetApp, MailApp,
 * CacheService, LockService, etc. Checks the main paths and writes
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
  let quota = opts.quota == null ? 100 : opts.quota;
  const cache = {};
  function makeSheet(name) {
    const rows = [];
    return {
      name, rows,
      getLastRow: () => rows.length,
      appendRow: (r) => { rows.push(r.slice()); },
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
  // An existing first tab named "Sheet1" (from the CSV import) that must not be touched.
  sheets.Sheet1 = makeSheet('Sheet1');
  sheets.Sheet1.rows.push(['Name', 'Email']);
  const ss = {
    getId: () => 'SSID', getUrl: () => 'https://docs.google.com/spreadsheets/d/SSID/edit',
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => (sheets[n] = makeSheet(n))
  };
  const ctx = {
    console: { log() {}, warn() {}, error: (m) => { if (opts.verbose) console.error(m); } },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => ss, flush() {} },
    MailApp: {
      getRemainingDailyQuota: () => quota,
      sendEmail: (o) => { if (opts.failSend) throw new Error('Service invoked too many times for one day: email.'); quota--; sent.push(o); }
    },
    CacheService: { getScriptCache: () => ({
      get: (k) => (k in cache ? cache[k] : null), put: (k, v) => { cache[k] = String(v); }, remove: (k) => { delete cache[k]; }
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null, setProperty() {} }) },
    ScriptApp: { getProjectTriggers: () => [], deleteTrigger() {}, newTrigger: () => ({ timeBased: () => ({ everyHours: () => ({ create() {} }) }) }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }) },
    Utilities: {
      formatDate: (d) => d.toISOString().slice(0, 13),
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
  vm.runInContext(code, ctx, { filename: 'Code.gs' });
  return { ctx, sheets, sent, cache, setQuota: (q) => { quota = q; } };
}

const good = { name: 'Dana Whitfield', email: 'Dana@Example.COM', how_we_met: 'Coffee line, talked about grid storage', next_topic: 'Pilot plan\nfor 2027', website: '', t: '8000', src: 'qr', mode: 'json' };
const post = (env, p) => env.ctx.doPost({ parameter: Object.assign({}, p) });
const json = (out) => JSON.parse(out._body);
let n = 0; const ok = (name) => { n++; console.log('  ok  ' + name); };

// 1. Happy path
{
  const env = makeEnv();
  env.ctx.setup();
  const r = json(post(env, good));
  assert.deepStrictEqual(r, { ok: true });
  const row = env.sheets.Contacts.rows[1];
  assert.strictEqual(row[2], 'Dana@example.com');
  assert.strictEqual(row[5], 'qr');
  assert.strictEqual(row[6], 'Sent');
  assert.strictEqual(env.sent.length, 1);
  assert.strictEqual(env.sent[0].to, 'Dana@example.com');
  assert.strictEqual(env.sent[0].name, 'Andrew Kresses');
  assert.strictEqual(env.sent[0].replyTo, 'akresses@nexightgroup.com');
  assert.ok(env.sent[0].htmlBody.includes('Pilot plan<br>for 2027'));
  assert.deepStrictEqual(env.sheets.Contacts.rows[0], ['Timestamp', 'Name', 'Email', 'How we met', 'What next', 'Source', 'Email status']);
  assert.deepStrictEqual(env.sheets.Sheet1.rows, [['Name', 'Email']]);
  ok('valid submission -> row "Sent", one email to the submitted address only, original tab untouched');
  // duplicate within 10 min
  const r2 = json(post(env, good));
  assert.ok(r2.ok); assert.strictEqual(env.sheets.Contacts.rows.length, 2); assert.strictEqual(env.sent.length, 1);
  ok('same email within 10 minutes -> success, no new row, no second email');
}
// 1b. Optional owner alert: off by default; when on, respects the quota reserve
{
  const env = makeEnv({ quota: 100 });
  vm.runInContext("CONFIG.OWNER_ALERT_TO = 'owner@example.com'", env.ctx);
  post(env, good);
  assert.deepStrictEqual(env.sent.map((m) => m.to), ['Dana@example.com', 'owner@example.com']);
  const env2 = makeEnv({ quota: 20 });
  vm.runInContext("CONFIG.OWNER_ALERT_TO = 'owner@example.com'", env2.ctx);
  post(env2, good);
  assert.deepStrictEqual(env2.sent.map((m) => m.to), ['Dana@example.com']);
  ok('owner alert: off by default; when enabled, skipped once quota < reserve');
}
// 2. Bots
{
  const env = makeEnv();
  assert.ok(json(post(env, Object.assign({}, good, { website: 'http://spam' }))).ok);
  assert.ok(json(post(env, Object.assign({}, good, { email: 'b@x.org', t: '1200' }))).ok);
  assert.ok(json(post(env, Object.assign({}, good, { email: 'c@x.org', t: '' }))).ok);
  assert.ok(!env.sheets.Contacts); assert.strictEqual(env.sent.length, 0);
  ok('honeypot / <3 s / missing timer -> fake success, nothing stored or sent');
}
// 3. Validation + sanitising
{
  const env = makeEnv();
  const r = json(post(env, Object.assign({}, good, { name: '  ', email: 'dana@example' })));
  assert.strictEqual(r.ok, false); assert.strictEqual(r.code, 'invalid');
  assert.ok(r.fields.name && r.fields.email);
  for (const bad of ['a@b', 'a b@c.com', 'a@b.c', 'x@y.com,z@w.com', 'x@y.com\nBcc: z@w.com', '.a@b.com', 'a..b@c.com']) {
    assert.strictEqual(json(post(env, Object.assign({}, good, { email: bad }))).code, 'invalid', bad);
  }
  ok('invalid name/email rejected with field messages (incl. header-injection and multi-address attempts)');
  const evil = Object.assign({}, good, {
    email: 'e@x.org', name: '=HYPERLINK("http://evil.com","click")',
    how_we_met: '<b>Hi</b> visit https://spam.example/buy and www.cheap.biz or bit.ly/abc, mail me@spam.ru',
    next_topic: 'x'.repeat(5000)
  });
  assert.ok(json(post(env, evil)).ok);
  const row = env.sheets.Contacts.rows[1];
  assert.ok(row[1].startsWith("'="), 'formula neutralised: ' + row[1]);
  assert.ok(!/https?:|www\.|bit\.ly|evil\.com|<b>|spam\.ru/.test(row[1] + row[3]), row[3]);
  assert.strictEqual(row[4].length, 1000);
  const html = env.sent[0].htmlBody;
  assert.ok(!/spam\.example|cheap\.biz|<b>Hi/.test(html));
  ok('HTML stripped, links/emails neutralised, formula injection blocked, length caps applied');
}
// 4. Quota exhausted -> Queued -> processQueue
{
  const env = makeEnv({ quota: 0 });
  assert.ok(json(post(env, good)).ok);
  assert.strictEqual(env.sheets.Contacts.rows[1][6], 'Queued');
  env.ctx.processQueue();
  assert.strictEqual(env.sheets.Contacts.rows[1][6], 'Queued');
  env.setQuota(5);
  env.ctx.processQueue();
  assert.strictEqual(env.sheets.Contacts.rows[1][6], 'Sent (from queue)');
  assert.strictEqual(env.sent.length, 1);
  ok('quota 0 -> row "Queued", visitor still sees success; processQueue sends once quota returns');
}
{
  const env = makeEnv({ failSend: true });
  assert.ok(json(post(env, good)).ok);
  assert.strictEqual(env.sheets.Contacts.rows[1][6], 'Queued');
  ok('send throws -> row "Queued"');
}
// 5. Global hourly cap
{
  const env = makeEnv();
  let last;
  for (let i = 0; i < 61; i++) last = json(post(env, Object.assign({}, good, { email: 'p' + i + '@example.com' })));
  assert.deepStrictEqual(last, { ok: false, code: 'busy' });
  assert.strictEqual(env.sheets.Contacts.rows.length, 61);
  ok('61st submission in an hour -> {ok:false, code:"busy"}');
}
// 6. No-JS HTML responses
{
  const env = makeEnv();
  const out = post(env, Object.assign({}, good, { mode: 'html', t: 'nojs' }));
  assert.ok(out._html.includes('Sent — check your inbox') && out._html.includes('<base target="_top">'));
  const bad = post(env, Object.assign({}, good, { mode: 'html', t: 'nojs', email: 'nope' }));
  assert.ok(bad._html.includes('Enter an email like'));
  fs.writeFileSync(path.join(ROOT, 'docs', 'screens', '_nojs-thankyou.html'), out._html);
  ok('plain form post -> branded HTML thank-you / error page');
}
// 7. Visits
{
  const env = makeEnv();
  env.ctx.doGet({ parameter: { v: '1', src: 'qr' } });
  env.ctx.doGet({ parameter: { v: '1', src: '<script>' } });
  env.ctx.doGet({ parameter: { v: '1' } });
  env.ctx.doGet({ parameter: {} });
  assert.deepStrictEqual(env.sheets.Visits.rows.slice(1).map((r) => r[1]), ['qr', 'other', 'direct']);
  assert.strictEqual(env.sheets.Visits.rows[0].length, 2);
  ok('visit ping -> Visits row with whitelisted source only; bare GET records nothing');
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
