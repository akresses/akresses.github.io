/**
 * Andrew Kresses: contact form + visit counter backend (Google Apps Script web app).
 *
 * Paste this whole file into Extensions > Apps Script of the "New Contacts" Google Sheet,
 * run setup() once, then Deploy > New deployment > Web app
 * (Execute as: Me, Who has access: Anyone). See docs/SETUP.md.
 *
 *   doPost(e)      form submission (fetch -> JSON, or plain HTML form post -> thank-you page)
 *   doGet(e)       visit ping (?v=1&src=qr) -> one row in "Visits"
 *   processQueue() hourly trigger: sends emails that were "Queued" (daily quota used up)
 *   setup()        run once by the owner: creates tabs + installs the hourly trigger
 */

/* =====================  CONFIG (edit here)  ===================== */
var CONFIG = {
  SPREADSHEET_ID: '1yTb8aKt1nzIf7hcC2z53Jz31LVTUmDX6Ahppy_wJtlw', // fallback if the script isn't bound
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

  // Fallback owner alert (off by default). Google Sheets may not send change notifications for edits
  // made by the script, because it runs as you. If no notification arrives in the test,
  // set this to 'akresses@nexightgroup.com'. Each alert uses 1 of the ~100 daily emails, so alerts
  // are only sent while at least OWNER_ALERT_MIN_QUOTA remain (visitor emails always come first).
  OWNER_ALERT_TO: '',
  OWNER_ALERT_MIN_QUOTA: 25,

  CONTACTS_TAB: 'Contacts',
  VISITS_TAB: 'Visits',

  MIN_MS: 3000,                 // submissions faster than this (time on page) are treated as bots
  EMAIL_COOLDOWN_SEC: 600,      // same email address at most once per 10 minutes
  HOURLY_SUBMIT_CAP: 60,        // all submissions per clock hour; beyond this the visitor is asked to retry
  HOURLY_VISIT_CAP: 1000,       // visit rows per clock hour (stops a ping flood filling the sheet)
  QUEUE_BATCH: 50,              // max queued emails per processQueue run
  MAX: { name: 100, email: 254, met: 200, next: 1000 },

  // Allowed ?src= values. Anything else is logged as "other".
  SOURCES: ['direct', 'qr', 'card', 'badge', 'email', 'linkedin', 'sig', 'share', 'test']
};
/* ================================================================ */

var CONTACT_HEADERS = ['Timestamp', 'Name', 'Email', 'How we met', 'What next', 'Source', 'Email status'];
var VISIT_HEADERS = ['Timestamp', 'Source'];
var COL = { TS: 1, NAME: 2, EMAIL: 3, MET: 4, NEXT: 5, SRC: 6, STATUS: 7 };
var STATUS = { PENDING: 'Pending', SENT: 'Sent', QUEUED: 'Queued', SENT_Q: 'Sent (from queue)', FAILED: 'Failed' };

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
  // 1. Bots get a fake success and nothing is stored or sent.
  if (looksLikeBot_(p)) return { ok: true, bot: true };

  // 2. Validate + sanitise.
  var c = cleanSubmission_(p);
  if (c.errors) return { ok: false, code: 'invalid', fields: c.errors };

  var cache = CacheService.getScriptCache();
  var emailKey = 'em_' + hash_(c.email.toLowerCase());
  var hourKey = 'hr_' + Utilities.formatDate(new Date(), 'UTC', 'yyyyMMddHH');
  var sheet, row;

  // 3. Throttle + append under a script lock, so concurrent posts can't race the counters.
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, code: 'busy' };
  try {
    if (cache.get(emailKey)) return { ok: true, duplicate: true }; // same person again within 10 min
    var count = Number(cache.get(hourKey) || 0);
    if (count >= CONFIG.HOURLY_SUBMIT_CAP) return { ok: false, code: 'busy' };
    cache.put(hourKey, String(count + 1), 3600);
    cache.put(emailKey, '1', CONFIG.EMAIL_COOLDOWN_SEC);

    sheet = getTab_(CONFIG.CONTACTS_TAB, CONTACT_HEADERS);
    sheet.appendRow([new Date(), cell_(c.name), cell_(c.email), cell_(c.met), cell_(c.next), cell_(c.src), STATUS.PENDING]);
    row = sheet.getLastRow();
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }

  // 4. Email (outside the lock, so a slow send never blocks other visitors).
  var status = sendVisitorEmail_(c) ? STATUS.SENT : STATUS.QUEUED;
  sheet.getRange(row, COL.STATUS).setValue(status);
  sendOwnerAlert_(c, status);
  return { ok: true, status: status };
}

function looksLikeBot_(p) {
  if (String(p.website || '').trim() !== '') return true;   // honeypot filled
  var t = String(p.t == null ? '' : p.t);
  if (t === 'nojs') return false;                           // plain HTML post: no timer available
  var ms = Number(t);
  return !isFinite(ms) || ms < CONFIG.MIN_MS;               // missing or too fast
}

function cleanSubmission_(p) {
  var errors = {};
  var name = cleanText_(p.name, CONFIG.MAX.name, true);
  var emailRaw = String(p.email == null ? '' : p.email).trim();
  var met = cleanText_(firstOf_(p.how_we_met, p.met), CONFIG.MAX.met, true);
  var next = cleanText_(firstOf_(p.next_topic, p.next), CONFIG.MAX.next, false);
  var src = cleanSource_(p.src);

  if (!name) errors.name = 'Enter your name.';
  var email = emailRaw;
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

var URL_RE = /\b(?:(?:https?|ftp):\/\/|www\.)[^\s<>"']+|\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|co|ru|cn|xyz|info|biz|top|me|ly|gl|app|dev|site|online|link|click|shop|store|us|uk|de|ai|tk|ml|ga|cf|gq|ws|cc|su|pw|live|life|vip|win|bid|loan|work|club)\b(?:\/[^\s<>"']*)?/gi;
var EMAIL_IN_TEXT_RE = /[^\s@<>()"]+@[^\s@<>()"]+\.[a-z]{2,}/gi;

/** Trim, strip HTML, neutralise links/emails, remove control + bidi chars, cap length. */
function cleanText_(v, max, singleLine) {
  var s = String(v == null ? '' : v);
  s = s.replace(/<[^>]*>/g, ' ').replace(/[<>]/g, '');
  s = s.replace(EMAIL_IN_TEXT_RE, '[email removed]');
  s = s.replace(URL_RE, '[link removed]');
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g, '');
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

/** Stop spreadsheet formula injection: text starting with = + - @ is stored as plain text. */
function cell_(s) {
  s = String(s == null ? '' : s);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}
function uncell_(s) { return String(s == null ? '' : s).replace(/^'/, ''); }

function hash_(s) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes).slice(0, 43);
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

/** Optional short alert to Andrew (see CONFIG.OWNER_ALERT_TO). Never blocks or fails the submission. */
function sendOwnerAlert_(c, status) {
  try {
    if (!CONFIG.OWNER_ALERT_TO) return;
    if (MailApp.getRemainingDailyQuota() < CONFIG.OWNER_ALERT_MIN_QUOTA) return;
    MailApp.sendEmail({
      to: CONFIG.OWNER_ALERT_TO,
      subject: 'New contact: ' + c.name,
      body: [c.name + ' <' + c.email + '>', 'How we met: ' + (c.met || '-'), 'What next: ' + (c.next || '-'),
        'Source: ' + c.src, 'Visitor email: ' + status, '', 'Sheet: ' + getSpreadsheet_().getUrl()].join('\n'),
      name: 'Contact page'
    });
  } catch (err) { console.warn('owner alert failed: ' + err); }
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
  getTab_(CONFIG.VISITS_TAB, VISIT_HEADERS).appendRow([new Date(), cleanSource_(src)]); // appendRow is atomic
}

/* =====================  Queue (hourly trigger)  ===================== */

function processQueue() {
  var cache = CacheService.getScriptCache();
  if (cache.get('queue_running')) return;
  cache.put('queue_running', '1', 600);
  try {
    var sheet = getTab_(CONFIG.CONTACTS_TAB, CONTACT_HEADERS);
    var last = sheet.getLastRow();
    if (last < 2) return;
    var rows = sheet.getRange(2, 1, last - 1, CONTACT_HEADERS.length).getValues();
    var now = Date.now(), sent = 0;
    for (var i = 0; i < rows.length && sent < CONFIG.QUEUE_BATCH; i++) {
      var r = rows[i], status = String(r[COL.STATUS - 1]);
      var ts = r[COL.TS - 1] instanceof Date ? r[COL.TS - 1].getTime() : 0;
      // "Pending" older than 15 min means the original request died between logging and sending.
      var due = status === STATUS.QUEUED || (status === STATUS.PENDING && ts && now - ts > 15 * 60 * 1000);
      if (!due) continue;
      if (MailApp.getRemainingDailyQuota() < 1) break;
      var rowNum = i + 2;
      var c = { name: uncell_(r[COL.NAME - 1]), email: uncell_(r[COL.EMAIL - 1]), met: uncell_(r[COL.MET - 1]), next: uncell_(r[COL.NEXT - 1]) };
      if (!isValidEmail_(c.email)) { sheet.getRange(rowNum, COL.STATUS).setValue(STATUS.FAILED + ': invalid address'); continue; }
      try {
        var m = buildEmail_(c);
        MailApp.sendEmail({ to: c.email, subject: m.subject, body: m.text, htmlBody: m.html, name: CONFIG.OWNER_NAME, replyTo: CONFIG.OWNER_EMAIL });
        sheet.getRange(rowNum, COL.STATUS).setValue(STATUS.SENT_Q);
        sent++;
      } catch (err) {
        var msg = String(err && err.message || err);
        if (/too many times|quota|limit/i.test(msg)) break;            // try again next hour
        sheet.getRange(rowNum, COL.STATUS).setValue(STATUS.FAILED + ': ' + msg.slice(0, 80));
      }
    }
  } finally {
    cache.remove('queue_running');
  }
}

/* =====================  Setup (run once)  ===================== */

function setup() {
  var ss = getSpreadsheet_();
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());
  var contacts = getTab_(CONFIG.CONTACTS_TAB, CONTACT_HEADERS);
  var visits = getTab_(CONFIG.VISITS_TAB, VISIT_HEADERS);
  // Text columns stay text (belt and braces against formula injection).
  contacts.getRange('B:F').setNumberFormat('@');
  contacts.setFrozenRows(1);
  visits.setFrozenRows(1);
  contacts.getRange(1, 1, 1, CONTACT_HEADERS.length).setFontWeight('bold');
  visits.getRange(1, 1, 1, VISIT_HEADERS.length).setFontWeight('bold');

  // Exactly one hourly processQueue trigger.
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'processQueue') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('processQueue').timeBased().everyHours(1).create();

  var quota = MailApp.getRemainingDailyQuota();
  var msg = 'Setup complete. Tabs "' + CONFIG.CONTACTS_TAB + '" and "' + CONFIG.VISITS_TAB +
    '" are ready, the hourly email queue is on, and ' + quota + ' emails can be sent today.';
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
  return SpreadsheetApp.openById(id);
}

/** Finds a tab by exact name or creates it; writes headers if row 1 is empty. Never touches other tabs. */
function getTab_(name, headers) {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  return sh;
}
