/**
 * Andrew Kresses: contact form + visit counter backend (Google Apps Script web app).
 *
 * Paste this whole file into Extensions > Apps Script of the "New Contacts" Google Sheet,
 * run setup() once, then Deploy > New deployment > Web app
 * (Execute as: Me, Who has access: Anyone). See docs/SETUP.md.
 *
 *   doPost(e)      form submission (fetch -> JSON, or plain HTML form post -> thank-you page)
 *   doGet(e)       visit ping (?v=1&src=qr) -> one row in "Visits"
 *   processQueue() hourly trigger: sends visitor emails marked "Queued"
 *   sendDigest()   nightly trigger (~9 pm ET): one summary email to Andrew (see OWNER_ALERT_MODE)
 *   setup()        run once by the owner: creates tabs + installs both triggers
 *
 * KILL SWITCH: Project Settings (gear) > Script properties > set ACCEPTING to false (setup() creates it as true).
 * The form keeps logging rows, but no emails are sent to anyone. Delete the property (or set it to true) to resume.
 */

/* =====================  CONFIG (edit here)  ===================== */
var CONFIG = {
  SPREADSHEET_ID: '',            // leave empty: setup() records the bound sheet's ID itself
  SITE_URL: 'https://akresses.github.io',
  LINKEDIN_URL: 'https://www.linkedin.com/search/results/people/?keywords=Andrew%20Kresses',
  BOOKING_URL: 'https://outlook.office.com/bookwithme/user/7312e689ff4c4771949e16d881aa87fe@nexightgroup.com?anonymous',
  EVENT_NAME: '[Conference]',           // e.g. 'the Grid Futures Summit'; '[Conference]' or '' = generic wording
  OWNER_NAME: 'Andrew Kresses',
  OWNER_FIRST: 'Andrew',
  OWNER_TITLE: 'Technical Consultant, Strategy & Innovation',
  OWNER_ORG: 'Nexight Group',
  OWNER_EMAIL: 'akresses@nexightgroup.com', // reply-to for every visitor email
  OWNER_PHONE: '(706) 455-2316',
  TIMEZONE: 'America/New_York',

  // ---- Owner alerts (F5). Sheets change notifications don't fire for the script's own edits. ----
  //  'per-contact': a short email per new contact while spare quota remains (above OWNER_ALERT_MIN_QUOTA);
  //                 contacts whose alert was skipped go into the nightly digest.
  //  'digest':      no per-contact alerts; one nightly email listing every new contact.
  //  'off':         no owner emails at all.
  OWNER_ALERT_MODE: 'per-contact',
  OWNER_ALERT_TO: 'akresses@nexightgroup.com',
  OWNER_ALERT_MIN_QUOTA: 25,    // per-contact alerts stop when fewer than this many sends remain today
  DIGEST_HOUR: 21,              // nightly digest, hour in TIMEZONE (Apps Script runs it within that hour)

  // ---- Sending limits (Gmail allows ~100 recipients/day) ----
  DAILY_VISITOR_EMAIL_CAP: 70,  // visitor emails per day; the rest stay "Queued" for tomorrow (keeps room for alerts)
  NOJS_DAILY_CAP: 10,           // plain-HTML posts can't prove time-on-page: at most this many get emails per day
  AUTO_SEND_UNTIL: '2027-01-31',// last day (in TIMEZONE) of automatic emails; after it rows are logged only. '' = no end

  // ---- Abuse limits ----
  MIN_MS: 3000,                 // submissions faster than this (time on page) are treated as bots
  EMAIL_COOLDOWN_SEC: 600,      // same email address at most once per 10 minutes (a resubmit updates the row)
  HOURLY_SUBMIT_CAP: 30,        // all submissions per clock hour; beyond this the visitor is asked to retry
  HOURLY_VISIT_CAP: 300,        // visit rows per clock hour
  HOURLY_REJECT_LOG_CAP: 50,    // bot rejections logged to the "Rejected" tab per hour
  QUEUE_BATCH: 50,              // max queued emails per processQueue run
  MAX: { name: 100, email: 254, met: 200, next: 1000 },

  // Allowed ?src= values. Anything else is logged as "other". "nojs" = posted without JavaScript.
  SOURCES: ['direct', 'qr', 'card', 'badge', 'email', 'linkedin', 'sig', 'share', 'test', 'nojs']
};
/* ================================================================ */

var CONTACT_HEADERS = ['Timestamp', 'Name', 'Email', 'How we met', 'What next', 'Source', 'Email status', 'Owner alert', 'ID'];
var VISIT_HEADERS = ['Timestamp', 'Source'];
var REJECT_HEADERS = ['Timestamp', 'Reason', 'Name', 'Email'];
var COL = { TS: 1, NAME: 2, EMAIL: 3, MET: 4, NEXT: 5, SRC: 6, STATUS: 7, ALERT: 8, ID: 9 };
var STATUS = {
  PENDING: 'Pending', SENDING: 'Sending', SENT: 'Sent', QUEUED: 'Queued', SENT_Q: 'Sent (from queue)',
  FAILED: 'Failed', CHECK: 'Check: send not confirmed',
  HELD_PAUSED: 'Held: paused (no email)', HELD_ENDED: 'Held: after end date (no email)', HELD_NOJS: 'Held: no-JS daily limit (no email)'
};
var ALERT = { SENT: 'Alert sent', DIGEST: 'Digest pending', IN_DIGEST: 'In digest ' };
var CONTACTS_TAB = 'Contacts', VISITS_TAB = 'Visits', REJECTED_TAB = 'Rejected';

var EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;

/* =====================  Web app entry points  ===================== */

function doPost(e) {
  var p = (e && e.parameter) || {};
  var result;
  try {
    result = handleSubmission_(p);
  } catch (err) {
    console.error('doPost failed: ' + (err && err.stack || err));
    result = { ok: false, code: 'error' };
  }
  if (p.mode === 'json') {
    var out = { ok: !!result.ok };
    if (result.code) out.code = result.code;
    if (result.fields) out.fields = result.fields;
    return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
  }
  return HtmlService.createHtmlOutput(renderResultPage_(result))
    .setTitle(result.ok ? 'Sent | Andrew Kresses' : 'Not sent | Andrew Kresses')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.v === '1') {
    try { recordVisit_(p.src); } catch (err) { console.warn('visit not recorded: ' + err); }
  }
  return ContentService.createTextOutput('ok').setMimeType(ContentService.MimeType.TEXT);
}

/* =====================  Submission  ===================== */

function handleSubmission_(p) {
  // 1. Bots get a fake success; nothing is emailed. Kept (capped) in "Rejected" in case of a false positive.
  var botReason = botReason_(p);
  if (botReason) { logRejected_(p, botReason); return { ok: true, bot: true }; }

  // 2. Validate + sanitise.
  var c = cleanSubmission_(p);
  if (c.errors) return { ok: false, code: 'invalid', fields: c.errors };
  var noJs = String(p.t) === 'nojs';
  if (noJs && c.src === 'direct') c.src = 'nojs';

  var cache = CacheService.getScriptCache();
  var emailKey = 'em_' + hash_(c.email.toLowerCase());
  var hourKey = 'hr_' + Utilities.formatDate(new Date(), 'UTC', 'yyyyMMddHH');
  var sheet, id, status;

  // 3. Throttle + append under a script lock.
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, code: 'busy' };
  try {
    var prevId = cache.get(emailKey);
    if (prevId) {                                   // same person again within 10 min: no new email,
      updateResubmission_(prevId, c);               // but keep their latest wording (QA-010)
      return { ok: true, duplicate: true };
    }
    var count = Number(cache.get(hourKey) || 0);
    if (count >= CONFIG.HOURLY_SUBMIT_CAP) return { ok: false, code: 'busy' };

    status = holdReason_(noJs) ||
      (dailyCount_('visitor') >= CONFIG.DAILY_VISITOR_EMAIL_CAP ? STATUS.QUEUED : STATUS.SENDING);
    var reserved = status === STATUS.SENDING ? (noJs ? ['visitor', 'nojs'] : ['visitor']) : [];
    id = newId_();
    sheet = getTab_(CONTACTS_TAB, CONTACT_HEADERS);
    sheet.appendRow([new Date(), cell_(c.name), cell_(c.email), cell_(c.met), cell_(c.next), cell_(c.src), status, '', id]);
    SpreadsheetApp.flush();
    // Only after the row is safely stored, so a retry after a Sheets error is processed normally (QA-006).
    cache.put(hourKey, String(count + 1), 3600);
    cache.put(emailKey, id, CONFIG.EMAIL_COOLDOWN_SEC);
    // Reserve the daily-cap slot now, inside the lock, so overlapping requests can't overshoot (QA-019).
    reserved.forEach(function (k) { adjustDaily_(k, 1); });
  } finally {
    lock.releaseLock();
  }

  // 4. Email (outside the lock). "Sending" is written first, so a crash after a successful send is
  //    flagged for review instead of being re-sent (QA-018). Status is written by row ID (QA-017).
  if (status === STATUS.SENDING) {
    var sent = sendVisitorEmail_(c);
    if (!sent) withLock_(function () { reserved.forEach(function (k) { adjustDaily_(k, -1); }); }); // give the slot back
    status = sent ? STATUS.SENT : STATUS.QUEUED;
    setById_(sheet, id, COL.STATUS, status);
  }
  ownerAlert_(sheet, id, c, status);
  return { ok: true, status: status };
}

/** Returns a "Held" status when emails must not go out now, else ''. */
function holdReason_(noJs) {
  if (!accepting_()) return STATUS.HELD_PAUSED;
  if (pastEndDate_()) return STATUS.HELD_ENDED;
  if (noJs && dailyCount_('nojs') >= CONFIG.NOJS_DAILY_CAP) return STATUS.HELD_NOJS;
  return '';
}

/** Kill switch: script property ACCEPTING=false makes the form log-only. */
function accepting_() {
  var v = PropertiesService.getScriptProperties().getProperty('ACCEPTING');
  return !(v != null && /^\s*(false|no|off|0)\s*$/i.test(String(v)));
}

function pastEndDate_() {
  var end = String(CONFIG.AUTO_SEND_UNTIL || '').trim();
  if (!end) return false;
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd') > end;
}

function botReason_(p) {
  if (String(p.website || '').trim() !== '') return 'honeypot';
  var t = String(p.t == null ? '' : p.t);
  if (t === 'nojs') return '';                     // plain HTML post: no timer; limited by NOJS_DAILY_CAP instead
  var ms = t.trim() === '' ? NaN : Number(t);
  if (!isFinite(ms)) return 'no timer';
  return ms < CONFIG.MIN_MS ? 'too fast' : '';
}

function logRejected_(p, reason) {
  try {
    var cache = CacheService.getScriptCache();
    var key = 'rej_' + Utilities.formatDate(new Date(), 'UTC', 'yyyyMMddHH');
    var n = Number(cache.get(key) || 0);
    if (n >= CONFIG.HOURLY_REJECT_LOG_CAP) return;
    cache.put(key, String(n + 1), 3600);
    getTab_(REJECTED_TAB, REJECT_HEADERS).appendRow([new Date(), reason,
      cell_(cleanText_(p.name, CONFIG.MAX.name, true)), cell_(cleanText_(p.email, CONFIG.MAX.email, true))]);
  } catch (err) { console.warn('rejected log failed: ' + err); }
}

/** A resubmission within the cooldown overwrites the row's free text with the newer wording. */
function updateResubmission_(id, c) {
  try {
    var sheet = getTab_(CONTACTS_TAB, CONTACT_HEADERS);
    var row = findRowById_(sheet, id);
    if (row < 2) return;
    if (c.met) sheet.getRange(row, COL.MET).setValue(cell_(c.met));
    if (c.next) sheet.getRange(row, COL.NEXT).setValue(cell_(c.next));
  } catch (err) { console.warn('resubmission update failed: ' + err); }
}

function cleanSubmission_(p) {
  var errors = {};
  var name = cleanText_(p.name, CONFIG.MAX.name, true);
  var email = String(p.email == null ? '' : p.email).trim();
  var met = cleanText_(firstOf_(p.how_we_met, p.met), CONFIG.MAX.met, true);
  var next = cleanText_(firstOf_(p.next_topic, p.next), CONFIG.MAX.next, false);
  var src = cleanSource_(p.src);

  if (!name) errors.name = 'Enter your name.';
  if (!email) errors.email = 'Enter your email address.';
  else if (!isValidEmail_(email)) errors.email = 'Enter an email like name@company.com.';

  if (Object.keys(errors).length) return { errors: errors };
  var at = email.lastIndexOf('@');
  email = email.slice(0, at) + '@' + email.slice(at + 1).toLowerCase();
  return { name: name, email: email, met: met, next: next, src: src };
}

function firstOf_(a, b) { return (a != null && String(a) !== '') ? a : b; }

function isValidEmail_(email) {
  if (!email || email.length > CONFIG.MAX.email) return false;
  if (!EMAIL_RE.test(email)) return false;
  var local = email.slice(0, email.lastIndexOf('@'));
  return local.length <= 64 && local.charAt(0) !== '.' && local.slice(-1) !== '.' && local.indexOf('..') === -1;
}

// Link detection (QA-005, QA-021). Always neutralised: scheme://, www., IPv4, email addresses, and any
// dotted name followed by a path or port. A bare name.tld (any TLD, incl. IDN) is neutralised when its last
// label is lowercase and isn't a code suffix, so "Node.js", "ASP.NET", "St.Louis" and "results.Next" survive
// while "prize.to" or "free.bet" don't. Runs after NFKC normalisation (full-width and ideographic dots).
var SCHEME_RE = /\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s<>"']*/gi;   // case-insensitive: HTTPS://EVIL.COM
var WWW_RE = /\bwww\.[^\s<>"']+/gi;
var IP_RE = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?(?:\/[^\s<>"']*)?/g;
var DOMAIN_RE = /(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(\p{L}{2,63})(?![\p{L}\p{N}])((?::\d{1,5})?(?:\/[^\s<>"']*)?)/gu;
var CODE_SUFFIX_RE = /^(?:js|jsx|ts|tsx)$/;
function domainReplacer_(m, tld, rest) {
  if (rest) return '[link removed]';                                   // has a path or port: always a link
  if (/\p{Lu}/u.test(tld) || CODE_SUFFIX_RE.test(tld)) return m;      // "ASP.NET", "results.Next", "Node.js"
  return '[link removed]';
}
var EMAIL_IN_TEXT_RE = /[^\s@<>()"]+@[^\s@<>()"]+\.[^\s@<>()"]{2,}/gi;

/** Trim, strip HTML, neutralise links/emails, remove control + bidi chars, cap length. */
function cleanText_(v, max, singleLine) {
  var s = String(v == null ? '' : v);
  if (s.normalize) s = s.normalize('NFKC');
  s = s.replace(/[。．｡]/g, '.');
  s = s.replace(/<[^>]*>/g, ' ').replace(/[<>]/g, '');
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g, '');
  s = s.replace(EMAIL_IN_TEXT_RE, '[email removed]');
  s = s.replace(SCHEME_RE, '[link removed]').replace(WWW_RE, '[link removed]')
    .replace(IP_RE, '[link removed]').replace(DOMAIN_RE, domainReplacer_);
  if (singleLine) {
    s = s.replace(/\s+/g, ' ');
  } else {
    s = s.replace(/\r\n?/g, '\n').replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n');
  }
  s = s.trim();
  if (s.length > max) s = s.slice(0, max).replace(/[\uD800-\uDBFF]$/, '').trim();
  return s;
}

function cleanSource_(v) {
  var s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return 'direct';
  return CONFIG.SOURCES.indexOf(s) !== -1 ? s : 'other';
}

/** Stop formula injection: text starting with = + - @ (or a quote) is stored as plain text. */
function cell_(s) {
  s = String(s == null ? '' : s);
  return /^[=+\-@'\t\r]/.test(s) ? "'" + s : s;
}
/** Undo cell_() when reading back: strip our protective quote only where cell_() would have added one. */
function uncell_(s) {
  s = String(s == null ? '' : s);
  return /^'[=+\-@'\t\r]/.test(s) ? s.slice(1) : s;
}

function hash_(s) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes).slice(0, 43);
}

function newId_() {
  return 'c' + Date.now().toString(36) + Math.floor(Math.random() * 1e9).toString(36);
}

/** Per-day counters (in TIMEZONE) in Script Properties; CacheService can't hold a value for 24 h. */
function dayKey_(kind) { return 'n_' + kind + '_' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd'); }
function dailyCount_(kind) { return Number(PropertiesService.getScriptProperties().getProperty(dayKey_(kind)) || 0); }
/** Read-modify-write of a day counter. Call only while holding the script lock. */
function adjustDaily_(kind, delta) {
  try { PropertiesService.getScriptProperties().setProperty(dayKey_(kind), String(Math.max(0, dailyCount_(kind) + delta))); }
  catch (err) { console.warn('counter: ' + err); }
}

/** Runs fn under the script lock (waits up to 10 s). Returns false if the lock wasn't available. */
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return false;
  try { fn(); return true; } finally { lock.releaseLock(); }
}

/* =====================  Email  ===================== */

/** Sends to the submitted address only. Returns false if quota is used up or the send fails. */
function sendVisitorEmail_(c) {
  try {
    if (MailApp.getRemainingDailyQuota() < 1) return false;
    var m = buildEmail_(c);
    MailApp.sendEmail({
      to: c.email,
      subject: m.subject,
      body: m.text,
      htmlBody: m.html,
      name: CONFIG.OWNER_NAME,
      replyTo: CONFIG.OWNER_EMAIL
    });
    return true;
  } catch (err) {
    console.warn('send failed, will queue: ' + err);
    return false;
  }
}

/** Owner alert per OWNER_ALERT_MODE. Never blocks or fails the submission. */
function ownerAlert_(sheet, id, c, status) {
  try {
    var mode = CONFIG.OWNER_ALERT_MODE;
    if (mode === 'off' || !CONFIG.OWNER_ALERT_TO) return;
    var mark = ALERT.DIGEST;
    if (mode === 'per-contact' && accepting_() && MailApp.getRemainingDailyQuota() > CONFIG.OWNER_ALERT_MIN_QUOTA) {
      MailApp.sendEmail({
        to: CONFIG.OWNER_ALERT_TO,
        subject: 'New contact: ' + c.name,
        body: contactLines_(c, status).join('\n') + '\n\nSheet: ' + getSpreadsheet_().getUrl(),
        name: 'Contact page'
      });
      mark = ALERT.SENT;
    }
    setById_(sheet, id, COL.ALERT, mark);
  } catch (err) {
    console.warn('owner alert failed: ' + err);
    try { setById_(sheet, id, COL.ALERT, ALERT.DIGEST); } catch (e2) { /* ignore */ }
  }
}

function contactLines_(c, status) {
  return [c.name + ' <' + c.email + '>', 'How we met: ' + (c.met || '-'), 'What next: ' + (c.next || '-'),
    'Source: ' + (c.src || '-') + ' | Visitor email: ' + status];
}

function eventName_() {
  var ev = String(CONFIG.EVENT_NAME || '').trim();
  return (ev && ev.charAt(0) !== '[') ? ev : '';
}

function firstName_(name) {
  var f = String(name || '').trim().split(/\s+/)[0] || '';
  return f.length > 40 ? '' : f;
}

function esc_(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function escMultiline_(s) { return esc_(s).replace(/\n/g, '<br>'); }

/**
 * Builds the visitor email. Table layout + inline styles + system fonts so it renders the same in
 * Gmail, Outlook (Word engine) and iOS Mail. Buttons are "bulletproof": the colour sits on the <td>,
 * so they still look like buttons when images are off or in Outlook.
 */
function buildEmail_(c) {
  var first = firstName_(c.name);
  var ev = eventName_();
  var site = CONFIG.SITE_URL;
  var vcf = site + '/andrew-kresses.vcf';
  var siteLink = site + '/?src=email';
  var NAVY = '#0E2B47', AMBER = '#FFB224', SLATE = '#4B6075', MIST = '#EEF3F7', FONT = "Arial, 'Helvetica Neue', Helvetica, sans-serif";

  var subject = first ? 'Great to meet you, ' + first : 'Great to meet you';
  var greeting = first ? 'Hi ' + first + ',' : 'Hi there,';
  var thanks = 'Thanks for taking a minute to connect' + (ev ? ' at ' + ev : '') +
    '. I enjoyed our conversation, and here’s a quick recap so neither of us loses the thread.';
  var invite = 'If you’d like to keep talking, grab a time on my calendar or connect with me on LinkedIn. Or just reply to this email; it comes straight to me.';

  // ---- plain text ----
  var t = [greeting, '', thanks, ''];
  if (c.met) t.push('How we met: ' + c.met);
  if (c.next) t.push('What’s next: ' + c.next);
  if (c.met || c.next) t.push('');
  t.push(invite, '',
    'Book a call: ' + CONFIG.BOOKING_URL,
    'LinkedIn: ' + CONFIG.LINKEDIN_URL, '',
    'Talk soon,', CONFIG.OWNER_FIRST, '', '--',
    CONFIG.OWNER_NAME, CONFIG.OWNER_TITLE + ' | ' + CONFIG.OWNER_ORG,
    CONFIG.OWNER_EMAIL + ' | ' + CONFIG.OWNER_PHONE,
    'Save my contact: ' + vcf, 'Website: ' + site, '',
    'You’re getting this one email because you entered this address on ' + site.replace(/^https?:\/\//, '') +
    '. There’s no mailing list.');
  var text = t.join('\n');

  // ---- HTML ----
  function button(href, label, bg, fg, border) {
    return '<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="border-collapse:separate;">' +
      '<tr><td align="center" bgcolor="' + bg + '" style="border-radius:8px;background:' + bg + ';border:2px solid ' + border + ';padding:13px 22px;">' +
      '<a href="' + esc_(href) + '" target="_blank" style="display:inline-block;font-family:' + FONT + ';font-size:16px;line-height:20px;font-weight:bold;color:' + fg + ';text-decoration:none;">' +
      esc_(label) + '</a></td></tr></table>';
  }
  var recap = '';
  if (c.met || c.next) {
    recap = '<tr><td style="padding:8px 32px 8px 32px;">' +
      '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:' + MIST + ';border-left:6px solid ' + AMBER + ';border-radius:6px;">' +
      '<tr><td style="padding:18px 20px;font-family:' + FONT + ';font-size:16px;line-height:24px;color:' + NAVY + ';">' +
      (c.met ? '<p style="margin:0 0 ' + (c.next ? '12px' : '0') + ' 0;"><strong style="color:' + SLATE + ';font-size:13px;letter-spacing:.3px;">HOW WE MET</strong><br>' + escMultiline_(c.met) + '</p>' : '') +
      (c.next ? '<p style="margin:0;"><strong style="color:' + SLATE + ';font-size:13px;letter-spacing:.3px;">WHAT’S NEXT</strong><br>' + escMultiline_(c.next) + '</p>' : '') +
      '</td></tr></table></td></tr>';
  }
  var p = function (txt, extra) {
    return '<p style="margin:0 0 16px 0;font-family:' + FONT + ';font-size:16px;line-height:25px;color:' + NAVY + ';' + (extra || '') + '">' + txt + '</p>';
  };

  var html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">' +
    '<title>' + esc_(subject) + '</title></head>' +
    '<body style="margin:0;padding:0;background:#F4F6F8;">' +
    // preheader (inbox preview text)
    '<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#F4F6F8;">' +
    'A quick recap of where we met, plus an easy way to stay in touch.</div>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#F4F6F8" style="background:#F4F6F8;"><tr><td align="center" style="padding:24px 12px;">' +
    '<table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;background:#FFFFFF;border-radius:12px;overflow:hidden;">' +
    // header band
    '<tr><td bgcolor="' + NAVY + '" style="background:' + NAVY + ';padding:24px 32px 20px 32px;">' +
    '<p style="margin:0;font-family:' + FONT + ';font-size:24px;line-height:28px;font-weight:bold;color:#FFFFFF;letter-spacing:-0.3px;">' + esc_(CONFIG.OWNER_NAME) + '</p>' +
    '<p style="margin:4px 0 0 0;font-family:' + FONT + ';font-size:14px;line-height:20px;color:#B9C8D6;">' + esc_(CONFIG.OWNER_TITLE) + ' &middot; ' + esc_(CONFIG.OWNER_ORG) + '</p>' +
    '</td></tr>' +
    '<tr><td bgcolor="' + AMBER + '" style="background:' + AMBER + ';height:4px;line-height:4px;font-size:4px;">&nbsp;</td></tr>' +
    // body
    '<tr><td style="padding:28px 32px 8px 32px;">' +
    p(esc_(greeting)) + p(esc_(thanks), 'margin-bottom:8px;') +
    '</td></tr>' + recap +
    '<tr><td style="padding:16px 32px 4px 32px;">' + p(esc_(invite)) + '</td></tr>' +
    // buttons (stack on narrow screens because each is its own table inside an inline-block wrapper)
    '<tr><td style="padding:0 32px 8px 32px;">' +
    '<div style="display:inline-block;margin:0 12px 12px 0;vertical-align:top;">' + button(CONFIG.BOOKING_URL, 'Book a Call', AMBER, NAVY, AMBER) + '</div>' +
    '<div style="display:inline-block;margin:0 0 12px 0;vertical-align:top;">' + button(CONFIG.LINKEDIN_URL, 'Connect on LinkedIn', NAVY, '#FFFFFF', NAVY) + '</div>' +
    '</td></tr>' +
    '<tr><td style="padding:12px 32px 24px 32px;">' +
    p('Talk soon,<br>' + esc_(CONFIG.OWNER_FIRST), 'margin:0;') + '</td></tr>' +
    // signature + links
    '<tr><td style="padding:20px 32px 24px 32px;border-top:1px solid #DCE4EB;">' +
    '<p style="margin:0;font-family:' + FONT + ';font-size:15px;line-height:22px;color:' + NAVY + ';"><strong>' + esc_(CONFIG.OWNER_NAME) + '</strong><br>' +
    '<span style="color:' + SLATE + ';">' + esc_(CONFIG.OWNER_TITLE) + ', ' + esc_(CONFIG.OWNER_ORG) + '</span><br>' +
    '<a href="mailto:' + esc_(CONFIG.OWNER_EMAIL) + '" style="color:' + NAVY + ';">' + esc_(CONFIG.OWNER_EMAIL) + '</a> &middot; ' +
    '<a href="tel:+17064552316" style="color:' + NAVY + ';white-space:nowrap;">' + esc_(CONFIG.OWNER_PHONE) + '</a></p>' +
    '<p style="margin:12px 0 0 0;font-family:' + FONT + ';font-size:15px;line-height:22px;">' +
    '<a href="' + esc_(vcf) + '" style="color:' + NAVY + ';font-weight:bold;text-decoration:underline;">Save my contact</a>' +
    '&nbsp;&nbsp;&middot;&nbsp;&nbsp;' +
    '<a href="' + esc_(siteLink) + '" style="color:' + NAVY + ';font-weight:bold;text-decoration:underline;">Visit my site</a></p>' +
    '</td></tr>' +
    '</table>' +
    '<p style="margin:16px 0 0 0;max-width:600px;font-family:' + FONT + ';font-size:12px;line-height:18px;color:' + SLATE + ';">' +
    'You’re getting this one email because you entered this address on ' + esc_(site.replace(/^https?:\/\//, '')) +
    '. There’s no mailing list.</p>' +
    '</td></tr></table></body></html>';

  return { subject: subject, text: text, html: html };
}

/* =====================  No-JS result page  ===================== */

function renderResultPage_(r) {
  var site = CONFIG.SITE_URL;
  var title, body;
  if (r.ok) {
    title = 'Sent — check your inbox';
    body = '<p>The recap is on its way to your inbox, and I’ve got your note too. If it isn’t there in a few minutes, check spam or promotions.</p>';
  } else if (r.code === 'invalid') {
    title = 'Almost there';
    var items = Object.keys(r.fields || {}).map(function (k) { return '<li>' + esc_(r.fields[k]) + '</li>'; }).join('');
    body = '<ul>' + items + '</ul><p>Use your browser’s Back button to fix it. What you typed should still be there.</p>';
  } else {
    title = 'Your note didn’t send';
    body = '<p>Sorry, something went wrong on my side. Please try again in a few minutes, or <a href="mailto:' +
      esc_(CONFIG.OWNER_EMAIL) + '?subject=Great%20meeting%20you">email me directly</a>.</p>';
  }
  var btn = function (href, label, primary, newTab) {
    return '<a class="btn' + (primary ? ' btn--p' : '') + '" href="' + esc_(href) + '"' + (newTab ? ' target="_blank" rel="noopener"' : '') + '>' + esc_(label) + '</a>';
  };
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><base target="_top"><style>' +
    'body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#0E2B47;background:#fff;font-size:17px;line-height:1.55}' +
    '.top{background:#0E2B47;color:#fff;padding:20px 24px;border-bottom:4px solid #FFB224}.top b{font-size:22px}.top span{display:block;color:#B9C8D6;font-size:14px}' +
    'main{padding:24px;max-width:560px}h1{font-size:26px;line-height:1.15;margin:0 0 8px}ul{padding-left:1.2em;color:#B3261E;font-weight:600}' +
    '.acts{display:grid;gap:12px;margin-top:24px}.btn{display:flex;align-items:center;justify-content:center;min-height:52px;border-radius:10px;border:2px solid #0E2B47;color:#0E2B47;font-weight:700;text-decoration:none}' +
    '.btn--p{background:#FFB224;border-color:#FFB224}a{color:#0E2B47}a:focus-visible{outline:3px solid #0E2B47;outline-offset:3px}' +
    '</style></head><body><div class="top"><b>' + esc_(CONFIG.OWNER_NAME) + '</b><span>' + esc_(CONFIG.OWNER_TITLE) + ' &middot; ' + esc_(CONFIG.OWNER_ORG) + '</span></div>' +
    '<main><h1>' + esc_(title) + '</h1>' + body + '<div class="acts">' +
    btn(site + '/andrew-kresses.vcf', 'Save Contact', true, false) +
    btn(CONFIG.BOOKING_URL, 'Book a Call', false, true) +
    btn(CONFIG.LINKEDIN_URL, 'Connect on LinkedIn', false, true) +
    btn(site + '/', 'Back to the page', false, false) +
    '</div></main></body></html>';
}

/* =====================  Visits  ===================== */

function recordVisit_(src) {
  var cache = CacheService.getScriptCache();
  var key = 'vis_' + Utilities.formatDate(new Date(), 'UTC', 'yyyyMMddHH');
  var n = Number(cache.get(key) || 0);
  if (n >= CONFIG.HOURLY_VISIT_CAP) return;   // flood guard (counter is approximate by design)
  cache.put(key, String(n + 1), 3600);
  getTab_(VISITS_TAB, VISIT_HEADERS).appendRow([new Date(), cleanSource_(src)]); // appendRow is atomic
}

/* =====================  Queue (hourly trigger)  ===================== */

function processQueue() {
  var cache = CacheService.getScriptCache();
  if (cache.get('queue_running')) return;
  cache.put('queue_running', '1', 600);
  try {
    var sheet = getTab_(CONTACTS_TAB, CONTACT_HEADERS);
    var last = sheet.getLastRow();
    if (last < 2) return;
    var rows = sheet.getRange(2, 1, last - 1, CONTACT_HEADERS.length).getValues();
    var now = Date.now(), sent = 0, STALE = 15 * 60 * 1000;
    var canSend = accepting_() && !pastEndDate_();
    for (var i = 0; i < rows.length && sent < CONFIG.QUEUE_BATCH; i++) {
      var r = rows[i], status = String(r[COL.STATUS - 1]), id = String(r[COL.ID - 1] || '');
      var tsv = r[COL.TS - 1], ts = (tsv && typeof tsv.getTime === 'function') ? tsv.getTime() : 0;
      var stale = ts && now - ts > STALE;
      var rowNum = i + 2;
      if (status === STATUS.SENDING && stale) {        // sent-or-not unknown: never risk a double email
        writeStatus_(sheet, id, rowNum, STATUS.CHECK);
        continue;
      }
      // "Pending" (older format) older than 15 min means the request died before sending.
      var due = status === STATUS.QUEUED || (status === STATUS.PENDING && stale);
      if (!due || !canSend) continue;
      if (MailApp.getRemainingDailyQuota() < 1) break;
      var got = false;
      withLock_(function () {
        if (dailyCount_('visitor') < CONFIG.DAILY_VISITOR_EMAIL_CAP) { adjustDaily_('visitor', 1); got = true; }
      });
      if (!got) break;                                  // daily cap reached (or lock busy): try next hour
      var c = { name: uncell_(r[COL.NAME - 1]), email: uncell_(r[COL.EMAIL - 1]), met: uncell_(r[COL.MET - 1]), next: uncell_(r[COL.NEXT - 1]) };
      if (!isValidEmail_(c.email)) {
        withLock_(function () { adjustDaily_('visitor', -1); });
        writeStatus_(sheet, id, rowNum, STATUS.FAILED + ': invalid address'); continue;
      }
      try {
        writeStatus_(sheet, id, rowNum, STATUS.SENDING);
        var m = buildEmail_(c);
        MailApp.sendEmail({ to: c.email, subject: m.subject, body: m.text, htmlBody: m.html, name: CONFIG.OWNER_NAME, replyTo: CONFIG.OWNER_EMAIL });
        writeStatus_(sheet, id, rowNum, STATUS.SENT_Q);
        sent++;
      } catch (err) {
        withLock_(function () { adjustDaily_('visitor', -1); });   // not sent: release the reserved slot
        var msg = String(err && err.message || err);
        if (/too many times|quota|limit/i.test(msg)) { writeStatus_(sheet, id, rowNum, STATUS.QUEUED); break; }
        writeStatus_(sheet, id, rowNum, STATUS.FAILED + ': ' + msg.slice(0, 80));
      }
    }
  } finally {
    cache.remove('queue_running');
  }
}

/* =====================  Nightly digest (daily trigger, ~DIGEST_HOUR)  ===================== */

/** One email to Andrew listing every contact still marked "Digest pending". Sends nothing if there are none. */
function sendDigest() {
  if (CONFIG.OWNER_ALERT_MODE === 'off' || !CONFIG.OWNER_ALERT_TO) return 'off';
  var sheet = getTab_(CONTACTS_TAB, CONTACT_HEADERS);
  var last = sheet.getLastRow();
  if (last < 2) return 'none';
  var rows = sheet.getRange(2, 1, last - 1, CONTACT_HEADERS.length).getValues();
  var picked = [];
  rows.forEach(function (r, i) { if (String(r[COL.ALERT - 1]) === ALERT.DIGEST) picked.push({ r: r, rowNum: i + 2 }); });
  if (!picked.length) return 'none';
  if (MailApp.getRemainingDailyQuota() < 1) return 'no quota';   // try again tomorrow; rows stay pending

  var today = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
  var blocks = picked.map(function (x, n) {
    var r = x.r;
    var c = { name: uncell_(r[COL.NAME - 1]), email: uncell_(r[COL.EMAIL - 1]), met: uncell_(r[COL.MET - 1]),
      next: uncell_(r[COL.NEXT - 1]), src: uncell_(r[COL.SRC - 1]) };
    return (n + 1) + '. ' + contactLines_(c, String(r[COL.STATUS - 1])).join('\n   ');
  });
  var held = picked.filter(function (x) { return /^Held/.test(String(x.r[COL.STATUS - 1])); }).length;
  MailApp.sendEmail({
    to: CONFIG.OWNER_ALERT_TO,
    subject: picked.length + ' new contact' + (picked.length === 1 ? '' : 's') + ' (' + today + ')',
    body: blocks.join('\n\n') +
      (held ? '\n\n' + held + ' of these got no visitor email (status "Held"). To send one, change its Email status to Queued.' : '') +
      '\n\nSheet: ' + getSpreadsheet_().getUrl(),
    name: 'Contact page'
  });
  picked.forEach(function (x) {
    writeCell_(sheet, String(x.r[COL.ID - 1] || ''), x.rowNum, COL.ALERT, ALERT.IN_DIGEST + today);
  });
  pruneCounters_();
  return 'sent ' + picked.length;
}

function pruneCounters_() {
  try {
    var props = PropertiesService.getScriptProperties();
    var keep = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd');
    var all = props.getProperties ? props.getProperties() : {};
    Object.keys(all).forEach(function (k) { if (/^n_/.test(k) && k.slice(-8) !== keep) props.deleteProperty(k); });
  } catch (err) { /* ignore */ }
}

/* =====================  Setup (run once)  ===================== */

function setup() {
  var ss = getSpreadsheet_();
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());
  // Pre-create the kill switch so pausing is just editing a value (true -> false), even from a phone.
  if (PropertiesService.getScriptProperties().getProperty('ACCEPTING') == null) {
    PropertiesService.getScriptProperties().setProperty('ACCEPTING', 'true');
  }
  var contacts = getTab_(CONTACTS_TAB, CONTACT_HEADERS);
  var visits = getTab_(VISITS_TAB, VISIT_HEADERS);
  // Text columns stay text (belt and braces against formula injection).
  contacts.getRange('B:F').setNumberFormat('@');
  contacts.setFrozenRows(1);
  visits.setFrozenRows(1);
  contacts.getRange(1, 1, 1, CONTACT_HEADERS.length).setFontWeight('bold');
  visits.getRange(1, 1, 1, VISIT_HEADERS.length).setFontWeight('bold');

  // Exactly one of each trigger.
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var f = t.getHandlerFunction();
    if (f === 'processQueue' || f === 'sendDigest') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('processQueue').timeBased().everyHours(1).create();
  var digestNote = '';
  try {
    ScriptApp.newTrigger('sendDigest').timeBased().everyDays(1).atHour(CONFIG.DIGEST_HOUR).inTimezone(CONFIG.TIMEZONE).create();
    digestNote = ' and a nightly digest around ' + CONFIG.DIGEST_HOUR + ':00 (' + CONFIG.TIMEZONE + ')';
  } catch (err) {
    digestNote = ' (the nightly digest trigger could not be created: ' + err + ')';
  }

  var quota = MailApp.getRemainingDailyQuota();
  var msg = 'Setup complete. Tabs "' + CONTACTS_TAB + '" and "' + VISITS_TAB + '" are ready, the hourly email queue is on' +
    digestNote + ', owner alerts: ' + CONFIG.OWNER_ALERT_MODE + ', and ' + quota + ' emails can be sent today. ' +
    'Accepting submissions: ' + accepting_() + '.';
  console.log(msg);
  return msg;
}

/** Optional: run from the editor to email yourself a sample, to check the template. */
function sendTestEmailToMe() {
  var me = Session.getEffectiveUser().getEmail();
  var m = buildEmail_({ name: 'Andrew Test', email: me, met: 'Testing the conference page', next: 'Make sure this email looks right on my phone.' });
  MailApp.sendEmail({ to: me, subject: '[TEST] ' + m.subject, body: m.text, htmlBody: m.html, name: CONFIG.OWNER_NAME, replyTo: CONFIG.OWNER_EMAIL });
  return 'Sent a test email to ' + me;
}

/* =====================  Sheet helpers  ===================== */

function getSpreadsheet_() {
  var ss = null;
  try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { ss = null; }
  if (ss) return ss;
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID') || CONFIG.SPREADSHEET_ID;
  if (!id) throw new Error('Run setup() once from the Apps Script editor.');
  return SpreadsheetApp.openById(id);
}

/** Finds a tab by exact name or creates it; fills in any missing header cells. Never touches other tabs. */
function getTab_(name, headers) {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  } else if (name === CONTACTS_TAB) {
    var have = sh.getRange(1, 1, 1, headers.length).getValues()[0];
    if (String(have[headers.length - 1]) !== headers[headers.length - 1]) {   // older 7-column sheet: add new headers
      sh.getRange(1, 1, 1, headers.length).setValues([headers.map(function (h, i) { return have[i] || h; })]);
    }
  }
  return sh;
}

/** Row number for a contact ID (searches from the bottom), or -1. Rows may be sorted or inserted safely. */
function findRowById_(sheet, id) {
  if (!id) return -1;
  var last = sheet.getLastRow();
  if (last < 2) return -1;
  var ids = sheet.getRange(2, COL.ID, last - 1, 1).getValues();
  for (var i = ids.length - 1; i >= 0; i--) if (String(ids[i][0]) === id) return i + 2;
  return -1;
}

function setById_(sheet, id, col, value) {
  var row = findRowById_(sheet, id);
  if (row > 1) sheet.getRange(row, col).setValue(value);
  else console.warn('row ' + id + ' not found; ' + value + ' not written');
}

/** Write by ID when the row has one (normal case); fall back to the row number for rows without an ID. */
function writeCell_(sheet, id, rowNum, col, value) {
  var row = id ? findRowById_(sheet, id) : rowNum;
  if (row > 1) sheet.getRange(row, col).setValue(value);
}
function writeStatus_(sheet, id, rowNum, value) { writeCell_(sheet, id, rowNum, COL.STATUS, value); }
