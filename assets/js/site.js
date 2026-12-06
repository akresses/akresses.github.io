/* Andrew Kresses, Stage 1 page behaviour. Vanilla JS, no dependencies.
 *
 * Configuration lives in one place: site.config.json, applied with
 * `python3 tools/apply-config.py`. This file reads the Apps Script URL from
 * the form's action attribute, so it never needs editing when the URL changes.
 *
 * Transport (see docs/ARCHITECTURE.md, "Form transport"):
 *  - POST body is URLSearchParams, so the browser sends
 *    application/x-www-form-urlencoded. That is a CORS "simple" request: no preflight
 *    (Apps Script cannot answer OPTIONS).
 *  - Apps Script replies 302 -> script.googleusercontent.com, which serves the JSON
 *    with Access-Control-Allow-Origin: *. fetch() follows it (redirect: 'follow').
 *  - credentials: 'omit' means no Google cookies are sent or stored.
 */
(function () {
  'use strict';

  var MIN_MS = 3000;        // the server treats faster submissions as bots, so wait out the remainder
  var TIMEOUT_MS = 20000;   // Apps Script cold start + mail send can take several seconds
  var EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;

  // Refuse to run inside another site's frame (Pages can't send X-Frame-Options; QA-016).
  if (window.top !== window.self) {
    try { window.top.location.replace(window.location.href); } catch (e) { /* cross-origin: ignore */ }
  }

  var $ = function (id) { return document.getElementById(id); };
  var form = $('note-form');
  if (!form) return;
  var endpoint = form.getAttribute('action') || '';
  // https only (http://127.0.0.1 is allowed for the local mock backend in tools/)
  var configured = /^(https:\/\/|http:\/\/127\.0\.0\.1:)/.test(endpoint) && endpoint.indexOf('REPLACE_WITH') === -1;
  var startedAt = Date.now();

  /* ---------- Visit source (?src=) ---------- */
  function readSrc() {
    var m = /[?&]src=([^&#]*)/.exec(location.search);
    var s = 'direct';
    if (m) { try { s = decodeURIComponent(m[1].replace(/\+/g, ' ')); } catch (e) { s = 'other'; } }
    s = s.toLowerCase();
    return /^[a-z0-9_-]{1,32}$/.test(s) ? s : 'other';
  }
  var src = readSrc();
  form.elements.src.value = src;
  // Drop ?src= from the address bar so a link shared from this tab isn't counted as e.g. "qr" again.
  if (/[?&]src=/.test(location.search) && window.history && history.replaceState) {
    try { history.replaceState(null, '', location.pathname + location.hash); } catch (e) { /* ignore */ }
  }

  /* ---------- Visit ping (F12): one GET, after load, fire-and-forget ---------- */
  function ping() {
    if (!configured || !window.fetch) return;
    try {
      fetch(endpoint + '?v=1&src=' + encodeURIComponent(src), {
        method: 'GET', mode: 'no-cors', credentials: 'omit', cache: 'no-store',
        keepalive: true, referrerPolicy: 'no-referrer'
      }).catch(function () { /* fail silently */ });
    } catch (e) { /* fail silently */ }
  }
  function schedulePing() {
    if ('requestIdleCallback' in window) requestIdleCallback(ping, { timeout: 3000 });
    else setTimeout(ping, 1);
  }
  if (document.readyState === 'complete') schedulePing();
  else window.addEventListener('load', schedulePing);

  /* ---------- Skip link: move focus to the contact heading ---------- */
  var skip = $('skiplink');
  if (skip) skip.addEventListener('click', function () {
    setTimeout(function () { var h = $('connect-h'); if (h) h.focus({ preventScroll: true }); }, 0);
  });

  /* ---------- Form ---------- */
  form.noValidate = true; // JS validation takes over; without JS the browser's native checks apply
  var btn = $('f-submit');
  var spinner = btn.querySelector('.spinner');
  var label = btn.querySelector('.btn__label');
  var labelIdle = label.textContent;
  var statusEl = $('form-status');
  var alertBox = $('form-alert');
  var alertMail = $('alert-mail');
  var mailBase = alertMail ? alertMail.getAttribute('href') : '';
  var busy = false;

  var fields = {
    name: { input: $('f-name'), err: $('f-name-err'),
      check: function (v) { return v ? '' : 'Enter your name.'; } },
    email: { input: $('f-email'), err: $('f-email-err'),
      check: function (v) {
        if (!v) return 'Enter your email address.';
        return EMAIL_RE.test(v) && v.length <= 254 ? '' : 'Enter an email like name@company.com.';
      } }
  };

  function setError(key, msg) {
    var f = fields[key];
    if (!f) return;
    if (msg) {
      f.err.querySelector('span').textContent = msg;
      f.err.hidden = false;
      f.input.setAttribute('aria-invalid', 'true');
    } else {
      f.err.hidden = true;
      f.input.removeAttribute('aria-invalid');
    }
  }
  function validate(key) {
    var f = fields[key];
    var msg = f.check(f.input.value.trim());
    setError(key, msg);
    return !msg;
  }
  Object.keys(fields).forEach(function (key) {
    var f = fields[key];
    f.input.addEventListener('blur', function () { if (f.input.value.trim()) validate(key); });
    f.input.addEventListener('input', function () { if (f.input.getAttribute('aria-invalid')) validate(key); });
  });

  function setBusy(on) {
    busy = on;
    if (on) {
      btn.setAttribute('aria-disabled', 'true');
      spinner.hidden = false;
      label.textContent = 'Sending…';
      statusEl.textContent = 'Sending your note.';
    } else {
      btn.removeAttribute('aria-disabled');
      spinner.hidden = true;
      label.textContent = labelIdle;
    }
  }

  function showFailure(title) {
    $('form-alert-title').textContent = title || 'Your note didn’t send.';
    // Pre-fill the email fallback with what they typed, so nothing is lost.
    if (alertMail) {
      var lines = ['Hi Andrew,', ''];
      var met = form.elements.how_we_met.value.trim();
      var next = form.elements.next_topic.value.trim();
      if (met) lines.push('How we met: ' + met);
      if (next) lines.push('What next: ' + next);
      lines.push('', form.elements.name.value.trim());
      alertMail.setAttribute('href', mailBase + '&body=' + encodeURIComponent(lines.join('\n')));
    }
    alertBox.hidden = false;
    // Also announce via the polite live region: iOS VoiceOver may skip a role=alert that existed before it was shown (QA-008).
    statusEl.textContent = '';
    setTimeout(function () {
      statusEl.textContent = $('form-alert-title').textContent + ' Everything you typed is still here.';
    }, 50);
  }

  function showSuccess(email) {
    $('sent-email').textContent = email;
    form.hidden = true;
    $('note-intro').hidden = true;
    if (skip) skip.hidden = true;
    var sent = $('sent');
    sent.hidden = false;
    statusEl.textContent = '';
    sent.focus();
  }

  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function send(body) {
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS) : null;
    return fetch(endpoint, {
      method: 'POST', body: body, credentials: 'omit', redirect: 'follow',
      referrerPolicy: 'no-referrer', cache: 'no-store', signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      if (timer) clearTimeout(timer);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }, function (err) { if (timer) clearTimeout(timer); throw err; });
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy) return;                       // ignore repeat taps
    alertBox.hidden = true;

    var okName = validate('name');
    var okEmail = validate('email');
    if (!okName || !okEmail) {
      (okName ? fields.email.input : fields.name.input).focus();
      statusEl.textContent = 'Please fix the highlighted field' + (okName || okEmail ? '.' : 's.');
      return;
    }
    if (!configured) { showFailure(); return; }

    var email = fields.email.input.value.trim();
    var data = new URLSearchParams(new FormData(form));
    data.set('mode', 'json');
    setBusy(true);

    var elapsed = Date.now() - startedAt;
    wait(Math.max(0, MIN_MS + 250 - elapsed)).then(function () {
      data.set('t', String(Date.now() - startedAt));
      return send(data);
    }).then(function (res) {
      setBusy(false);
      if (res && res.ok) { showSuccess(email); return; }
      if (res && res.code === 'invalid' && res.fields) {
        var first = null;
        Object.keys(res.fields).forEach(function (k) {
          setError(k, res.fields[k]);
          if (!first && fields[k]) first = fields[k].input;
        });
        statusEl.textContent = 'Please fix the highlighted field.';
        if (first) first.focus();
        return;
      }
      showFailure(res && res.code === 'busy' ? 'Lots of notes coming in right now.' : null);
    }).catch(function () {
      setBusy(false);
      showFailure();
    });
  });
})();
