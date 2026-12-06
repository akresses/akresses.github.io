# Technical documentation: Stage 1 conference page

Owner: Developer · Spec: v1.0 (approved 2026-12-05) · Design: v0.1 tokens + v0.2 form-first layout

## 1. Architecture

```
 Phone (QR: https://akresses.github.io/?src=qr)
   │  static files over HTTPS (GitHub Pages, free)
   ▼
 index.html + assets/css/site.css + assets/js/site.js + Archivo woff2 + andrew-kresses.vcf
   │                                       │
   │ visit ping: GET /exec?v=1&src=qr      │ form: POST /exec (form-urlencoded)
   ▼                                       ▼
 Google Apps Script web app (bound to the "New Contacts" Sheet, runs as Andrew)
   ├─ doGet  → Visits tab  (Timestamp, Source)
   ├─ doPost → validate/sanitise → throttle → Contacts tab → MailApp email to the visitor
   └─ processQueue (hourly trigger) → sends rows marked "Queued"
                      │
 Sheets change notification → Gmail filter → akresses@nexightgroup.com   (owner alert, F5)
```

No server, database, framework, build step, cookies or third-party scripts. Running cost: $0.

### Repository layout

| Path | Published? | Purpose |
|---|---|---|
| `index.html`, `404.html`, `robots.txt` | yes | the page |
| `assets/css/site.css` | yes | all styles; tokens in `:root` |
| `assets/js/site.js` | yes | form (fetch), validation, visit ping (~6 KB unminified) |
| `assets/fonts/` | yes | Archivo variable woff2 (47 KB, SIL OFL) + licence |
| `andrew-kresses.vcf` | yes | vCard 3.0 |
| `favicon.svg/.ico`, `apple-touch-icon.png`, `og-image.png` | yes | icons + 1200×630 link preview |
| `img/` | yes | headshot goes here |
| `apps-script/Code.gs` | **no** | backend; pasted into Apps Script by the owner |
| `apps-script/email-preview.html/.txt` | **no** | rendered visitor email with sample data |
| `docs/`, `tools/`, `site.config.json` | **no** | docs, tests, config (excluded in `_config.yml`) |

## 2. Data flow

**Visit (F12).** After `load`, during idle time, site.js sends one `fetch(GET /exec?v=1&src=…)` with `mode:'no-cors'`, `credentials:'omit'`, `keepalive` and `referrerPolicy:'no-referrer'`. The response is ignored and errors are swallowed, so it never blocks rendering. `src` is taken from `?src=` (default `direct`), restricted client-side to `[a-z0-9_-]`, and whitelisted server-side (`CONFIG.SOURCES`, else `other`). Then `?src=` is removed from the address bar with `history.replaceState`, so links shared from that tab aren't counted as `qr`. The server stores only a timestamp and the source: no IP address, no user agent.

**Submission (F1, F3).**
1. Client-side validation (name required; email regex); errors are announced as below.
2. Fields sent: `name, email, how_we_met, next_topic, website` (honeypot), `t` (ms on page), `src` and `mode=json`.
3. If the visitor submits in under 3 s, the client waits out the remainder (shown as "Sending…"), so a fast autofill user is never mistaken for a bot.
4. Server (`doPost`): bot check → sanitise/validate → **script lock** → per-email throttle + hourly cap → `appendRow` (status `Pending`) → release lock → `MailApp.sendEmail` → status `Sent` or `Queued` → JSON `{ok:true}`.
5. Client shows the success panel and focuses it. On any failure (HTTP error, network or CORS error, 20 s timeout, `busy`), it shows the alert, keeps the typed text and pre-fills the "email me directly" mailto with it.

**No JavaScript.** The same `<form method=post action=…/exec>` posts natively (`t=nojs`, `mode=html`). `doPost` returns an `HtmlService` page (thank-you, or field errors, or failure) with Save Contact / Book / LinkedIn / Back links (`<base target="_top">`, because Google wraps HtmlService output in an iframe). Native `required` / `type=email` checks still work because `novalidate` is only added by JS.

### Form transport (CORS and redirects)

- Apps Script can't answer `OPTIONS`, so the request must be a CORS *simple request*. Sending a `URLSearchParams` body makes the browser use `application/x-www-form-urlencoded`, which is on the safelist, so no preflight is sent. The same parser (`e.parameter`) serves both the JS and the no-JS paths.
- `/exec` replies **302** to `script.googleusercontent.com/macros/echo?…`, which serves the JSON. Both hops carry `Access-Control-Allow-Origin: *`, so `fetch(..., {redirect:'follow'})` can read the result. Chrome checks CORS on *every* hop; the mock backend reproduces this, and it has a `nocors` mode that proves the page fails gracefully if a deployment ever stops sending the header.
- `credentials:'omit'` on both calls means no Google cookies are sent or set, and the visitor's own Google sign-in state can't interfere.
- CSP (meta tag) only allows `connect-src`/`form-action` to `script.google.com` and `script.googleusercontent.com`.

## 3. Quotas and limits (free consumer Google account)

| Limit | Value | Effect here |
|---|---|---|
| MailApp recipients/day | ~100 (rolling 24 h) | Row logged as `Queued` and the visitor still sees success; the hourly `processQueue` sends queued rows (max 50 per run) once quota returns. |
| Script runtime | 6 min per execution | Each request takes about 1–3 s. |
| Simultaneous executions | ~30 per user | A queue at the script lock waits up to 15 s, then returns `busy` (the visitor is asked to retry or email). |
| Triggers | 90 min/day total runtime | The hourly queue takes seconds. |
| URL fetch / CacheService | Not a constraint | CacheService entries expire after ≤6 h; counters are hourly. |
| GitHub Pages | 1 GB site, 100 GB/month soft | The page is about 75 KB transferred. |

Apps Script cold starts can take 2–5 s; the client timeout is 20 s.

## 4. Abuse protection (F7)

| Threat | Protection |
|---|---|
| Form bots | Honeypot `website` field (visually hidden, `aria-hidden`, `tabindex=-1`); `t` < 3000 ms or missing → **fake success**, nothing stored or sent. (No-JS posts send `t=nojs` and rely on the other layers.) |
| Using the form to email strangers | Exactly one recipient: the validated submitted address (strict regex; no commas, spaces or newlines, so no header injection). 10-minute per-address cooldown (SHA-256 key in CacheService). |
| Flooding | Global cap of 60 submissions per clock hour (`HOURLY_SUBMIT_CAP`), then `busy`. Visit rows capped at 1000/hour. |
| Spam content in our email | Free text: HTML tags stripped, `< >` removed, URLs/bare domains → `[link removed]`, email addresses → `[email removed]`, control and bidi characters removed, length caps 100/254/200/1000 (matching `maxlength`). Everything is HTML-escaped again in the template. |
| Spreadsheet formula injection | Cells beginning `= + - @` are prefixed with `'`; text columns are formatted as plain text by `setup()`. |
| Races | `LockService` script lock around throttle check + append; email sent outside the lock. |
| Lost sends | Rows left `Pending` for over 15 min (a crash between logging and sending) are picked up by `processQueue`. |

## 5. Decisions (with alternatives considered)

| # | Decision | Alternatives considered | Why |
|---|---|---|---|
| T1 | Plain HTML/CSS/vanilla JS, no build | Astro/11ty, React | One page, needs to load fast on 4G. Lighthouse 100/100/100/100 without tooling. |
| T2 | External `site.css` (one file) instead of inlined CSS (design note) | Inline `<style>` | Brief asked for one CSS file, and a meta CSP without `'unsafe-inline'` is simpler. It still scores 100 on performance. Inline later if needed. |
| T3 | Body as `x-www-form-urlencoded` | `text/plain` JSON body; `application/json` | urlencoded is CORS-simple **and** matches the no-JS post, so the server has one parser. `application/json` would trigger a preflight that Apps Script can't answer. |
| T4 | `fetch` (cors, redirect follow) for the form; `no-cors` fetch for the ping | `navigator.sendBeacon` for the ping; hidden iframe POST for the form | sendBeacon is POST-only (it would hit `doPost`) and can't omit credentials. An iframe can't read the result, so it can't show real errors. |
| T5 | Config in `site.config.json` + `tools/apply-config.py` | JS-injected config; a static site generator | No-JS visitors need the real URLs in the HTML. A stdlib Python find-and-replace keeps one source of truth without a build step. Code.gs has its own `CONFIG` block because it's pasted separately. |
| T6 | Jekyll left on, with `_config.yml exclude` | `.nojekyll` + publish from `/docs` | Pages serves the repo root (user site). The HTML has no front matter, so Jekyll copies it verbatim; the exclusions keep the backend, docs and tools off the site. |
| T7 | Bound script + `getActiveSpreadsheet()` with an ID fallback | `@OnlyCurrentDoc` (narrower scope) | Web-app executions don't reliably have an "active" spreadsheet; the fallback needs `openById`, which `@OnlyCurrentDoc` forbids. |
| T8 | Same-email resubmission within 10 min returns success | Return an error | A retry after a dropped connection is safe (idempotent). The visitor isn't confused and gets no duplicate email. |
| T9 | Global cap returns an honest `busy` (not fake success) | Fake success | A real visitor in a burst would otherwise lose their note silently. |
| T10 | Queue status lives in the sheet | Script Properties / Cache | It's visible to Andrew, survives restarts, and needs no extra storage. |
| T11 | Visit counting = one row per page load, no dedupe | sessionStorage dedupe | sessionStorage is client storage (ePrivacy treats it like cookies); raw loads are good enough. |
| T12 | LinkedIn placeholder = LinkedIn people search for "Andrew Kresses" | `#` dead link (mockup) | It works on launch day if O-1 isn't resolved. **Must be replaced before cards are printed** (it is also in the vCard and the email). |
| T13 | Optional `OWNER_ALERT_TO` fallback, off by default | Always email Andrew | Sheets may not notify for edits the script makes as Andrew (see SETUP part 3). Off by default, to keep D-011 (no quota use). |

## 6. Changing things later

All front-end values: edit **`site.config.json`**, run `python3 tools/apply-config.py`, commit. It rewrites index.html, 404.html, the vCard and Code.gs.

- **Apps Script URL:** set `appsScriptUrl`, apply, commit.
- **LinkedIn URL:** set `linkedinUrl`, apply, commit. Then **re-paste Code.gs** in Apps Script and deploy a *new version* (Manage deployments → Edit → New version), so emails use it too.
- **Conference name:** set `eventName` (e.g. `"the Grid Futures Summit"`). It updates the form hint and the email's "Thanks for taking a minute to connect at …". `"[Conference]"` or `""` gives generic wording. Re-paste Code.gs as above.
- **Headshot:** save a 480×480 JPEG (about 30 KB) as `img/andrew-kresses.jpg`. In `index.html`, replace the one `<div class="portrait" …>` line with the `<img …>` line given in the comment just above it. Optionally run `node tools/make-images.mjs` to put the photo in `og-image.png`. To add the photo to the vCard, base64-encode a ≤240 px JPEG as a `PHOTO;ENCODING=b;TYPE=JPEG:` line.
- **Custom domain:** buy the domain; add a `CNAME` file containing the bare domain; in repo **Settings → Pages → Custom domain**, enter it and tick **Enforce HTTPS**; at the DNS host, add the A/AAAA records for the apex (185.199.108–111.153) or a CNAME `www → akresses.github.io`. Set `siteUrl` in config, apply, re-run `make-images.mjs`, re-paste Code.gs. The printed QR code (github.io) keeps working because Pages redirects to the custom domain.
- **Email wording / limits:** the `CONFIG` block at the top of Code.gs, then deploy a new version.

## 7. Verification (tools/)

- `bash tools/run-local-tests.sh` runs: `node --check` on Code.gs; `test-codegs.js` (12 checks: Code.gs runs in Node against mocked SpreadsheetApp/MailApp/Cache/Lock, and writes `email-preview.html`); and `test-site.mjs` (40 checks in Chrome against `mock-backend.py`, with screenshots in `docs/screens/`).
- Lighthouse 12 (local `http.server`, simulated mobile and desktop): Performance 100, Accessibility 100, Best Practices 100, SEO 100. Reports: `docs/screens/lighthouse-*.html`.
- **Not verifiable here, so QA must check on the live deployment:** the real `/exec` CORS headers; that the email lands in Gmail, Outlook and iOS Mail inboxes (and not spam); Sheets notification delivery; vCard import on a real iPhone and Android device; the QR code.

## 8. Known limitations

- Visitor emails come from akresses99@gmail.com (display name "Andrew Kresses", reply-to Nexight). Some corporate filters may flag a Gmail sender that uses a different reply-to. Custom-domain sending is planned (D-012).
- No-JS posts can't prove time-on-page; they rely on the honeypot and throttles.
- CacheService throttles are best-effort: Google may evict entries early.
- The `/exec` URL is public; anyone can call it, but only within the limits above.
- Apps Script shows a small "This application was created by a Google Apps Script user" banner on the no-JS thank-you page.
