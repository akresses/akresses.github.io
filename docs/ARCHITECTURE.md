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
   │                                                        └→ owner alert to akresses@nexightgroup.com
   ├─ processQueue (hourly trigger) → sends rows marked "Queued"
   └─ sendDigest (daily trigger, ~9 pm ET) → one summary of contacts whose alert was skipped
```

Owner alerts (F5) come from the script, not from Sheets notifications, because Google doesn't notify an owner about their own edits and the script runs as Andrew (QA-003). This changes how D-011 is delivered and needs a change-log entry.

No server, database, framework, build step, cookies or third-party scripts. Running cost: $0.

### Repository layout

| Path | Served by Pages? (the repo itself becomes readable if it is made public) | Purpose |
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
| `print/` | **no** | QR codes for the cards: `qr-akresses.svg` (vector, 30 mm default) and `.png` (1230 px); EC level Q, 4-module quiet zone |
| `docs/`, `tools/`, `site.config.json` | **no** | docs, tests, config (excluded in `_config.yml`) |

## 2. Data flow

**Visit (F12).** After `load`, during idle time, site.js sends one `fetch(GET /exec?v=1&src=…)` with `mode:'no-cors'`, `credentials:'omit'`, `keepalive` and `referrerPolicy:'no-referrer'`. The response is ignored and errors are swallowed, so it never blocks rendering. `src` is taken from `?src=` (default `direct`), restricted client-side to `[a-z0-9_-]`, and whitelisted server-side (`CONFIG.SOURCES`, else `other`). Then `?src=` is removed from the address bar with `history.replaceState`, so links shared from that tab aren't counted as `qr`. The server stores only a timestamp and the source: no IP address, no user agent.

**Submission (F1, F3).**
1. Client-side validation (name required; email regex); errors are announced as below.
2. Fields sent: `name, email, how_we_met, next_topic, website` (honeypot), `t` (ms on page), `src` and `mode=json`.
3. If the visitor submits in under 3 s, the client waits out the remainder (shown as "Sending…"), so a fast autofill user is never mistaken for a bot.
4. Server (`doPost`): bot check → sanitise/validate → **script lock** → per-email throttle + hourly cap → decide the status (`Sending`, `Queued` if the daily visitor cap is reached, or `Held: …` if the kill switch, end date or no-JS cap applies) → `appendRow` with a unique **ID** → set the throttle keys (only after the append succeeded) → release lock → `MailApp.sendEmail` → status `Sent` or `Queued`, written **by ID** → owner alert → JSON `{ok:true}`.
5. Client shows the success panel and focuses it. On any failure (HTTP error, network or CORS error, 20 s timeout, `busy`), it shows the alert, keeps the typed text and pre-fills the "email me directly" mailto with it.

**No JavaScript.** The same `<form method=post action=…/exec>` posts natively (`t=nojs`, `src=nojs`, `mode=html`). The page can't read `?src=` without JS, so such rows are logged as `nojs` rather than wrongly as `direct`. `doPost` returns an `HtmlService` page (thank-you, or field errors, or failure) with Save Contact / Book / LinkedIn / Back links (`<base target="_top">`, because Google wraps HtmlService output in an iframe). Native `required` / `type=email` checks still work because `novalidate` is only added by JS.

### Form transport (CORS and redirects)

- Apps Script can't answer `OPTIONS`, so the request must be a CORS *simple request*. Sending a `URLSearchParams` body makes the browser use `application/x-www-form-urlencoded`, which is on the safelist, so no preflight is sent. The same parser (`e.parameter`) serves both the JS and the no-JS paths.
- `/exec` replies **302** to `script.googleusercontent.com/macros/echo?…`, which serves the JSON. Both hops carry `Access-Control-Allow-Origin: *`, so `fetch(..., {redirect:'follow'})` can read the result. Chrome checks CORS on *every* hop; the mock backend reproduces this, and it has a `nocors` mode that proves the page fails gracefully if a deployment ever stops sending the header.
- `credentials:'omit'` on both calls means no Google cookies are sent or set, and the visitor's own Google sign-in state can't interfere.
- CSP (meta tag) only allows `connect-src`/`form-action` to `script.google.com` and `script.googleusercontent.com`.

## 3. Quotas and limits (free consumer Google account)

| Limit | Value | Effect here |
|---|---|---|
| MailApp recipients/day | ~100 (rolling 24 h) | Budget: **70 visitor emails/day** (`DAILY_VISITOR_EMAIL_CAP`), of which at most **10 for no-JS posts**. Per-contact owner alerts only go out while **more than 25** sends remain (`OWNER_ALERT_MIN_QUOTA`), which leaves room for the 1 digest. Over budget → `Queued`; the visitor still sees success, and the hourly `processQueue` sends (max 50 per run) when budget returns. |
| Script runtime | 6 min per execution | Each request takes about 1–3 s. |
| Script Properties | 500 KB | Day counters `n_visitor_YYYYMMDD` and `n_nojs_…`; old keys are pruned by the digest. |
| Simultaneous executions | ~30 per user | A queue at the script lock waits up to 15 s, then returns `busy` (the visitor is asked to retry or email). |
| Triggers | 90 min/day total runtime | The hourly queue takes seconds. |
| URL fetch / CacheService | Not a constraint | CacheService entries expire after ≤6 h; counters are hourly. |
| GitHub Pages | 1 GB site, 100 GB/month soft | The page is about 75 KB transferred. |

Apps Script cold starts can take 2–5 s; the client timeout is 20 s.

## 4. Abuse protection (F7)

| Threat | Protection |
|---|---|
| Form bots | Honeypot `website` field (visually hidden, `aria-hidden`, `tabindex=-1`); `t` < 3000 ms or missing → **fake success**, no email, logged to the **Rejected** tab (max 50/h) so a false positive can be recovered. |
| Skipping the timer with `t=nojs` | No-JS posts can't prove time-on-page (a static site can't issue a token without JS). So they get their own daily cap: **10 emails/day**, after which rows are logged as `Held` and listed in the digest. Any script can still fake `t`; the caps below are the real limit. |
| Using up the quota | 70 visitor emails/day cap; 30 submissions/hour; owner alerts only from spare quota. The daily-cap slot is **reserved inside the script lock** before sending and released if the send fails, so overlapping requests can't overshoot (QA-019; test: overlapping no-JS posts send exactly 10). |
| Kill switch | Script property `ACCEPTING=false` → every submission is logged as `Held`, no emails (visitor or alert) and no queue sends. `AUTO_SEND_UNTIL` (default 2027-01-31) does the same automatically after that date. |
| Using the form to email strangers | Exactly one recipient: the validated submitted address (strict regex; no commas, spaces or newlines, so no header injection). 10-minute per-address cooldown (SHA-256 key in CacheService). |
| Flooding | Global cap of 30 submissions per clock hour (`HOURLY_SUBMIT_CAP`), then `busy`. Visit rows capped at 300/hour. |
| Spam content in our email | Free text is NFKC-normalised (full-width and ideographic dots become `.`), HTML tags stripped, `< >` removed. Always neutralised: any `scheme://`, `www.`, IPv4 address, and any dotted name followed by a path or port. A bare `name.tld` (any TLD, including IDN) is neutralised when its last label is lowercase and isn't a code suffix (`.js/.ts`). So `prize.to`, `free.bet` and `пример.рф` → `[link removed]`, while `Node.js`, `ASP.NET`, `St.Louis`, `e.g.` and `results.Next` are kept (QA-021). Residual risk: a bare capitalised `Evil.COM` with no path survives; mail clients may autolink it. email addresses → `[email removed]`. control and bidi characters removed, length caps 100/254/200/1000 (matching `maxlength`). Everything is HTML-escaped again in the template. |
| Spreadsheet formula injection | Cells beginning `= + - @ '` are prefixed with `'` (stripped again only where we added it, so a queued email goes to exactly the submitted address); text columns are formatted as plain text by `setup()`. |
| Races | `LockService` script lock around throttle check + append; email sent outside the lock. |
| Lost or double sends | Status is set to `Sending` before the send. A row still `Sending` after 15 min is marked `Check: send not confirmed` and never re-sent automatically. A Sheets error during the append leaves no throttle key, so the visitor's retry is processed normally. |
| Rows moved while live | Every row has an `ID` (column I); status and alert columns are written by ID, not by row number. |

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
| T8 | Same-email resubmission within 10 min returns success and updates that row's free text | Return an error; append a second row | A retry is safe and sends no duplicate email, and a corrected note isn't lost (QA-010). |
| T9 | Global cap returns an honest `busy` (not fake success) | Fake success | A real visitor in a burst would otherwise lose their note silently. |
| T10 | Queue status lives in the sheet | Script Properties / Cache | It's visible to Andrew, survives restarts, and needs no extra storage. |
| T11 | Visit counting = one row per page load, no dedupe | sessionStorage dedupe | sessionStorage is client storage (ePrivacy treats it like cookies); raw loads are good enough. |
| T12 | LinkedIn placeholder = LinkedIn people search for "Andrew Kresses" | `#` dead link (mockup) | It works on launch day if O-1 isn't resolved. **Must be replaced before cards are printed** (it is also in the vCard and the email). |
| T13 | `OWNER_ALERT_MODE` = `per-contact` (default) / `digest` / `off`, plus a nightly digest | Sheets notifications + Gmail filter (D-011); an hourly digest | Sheets doesn't notify owners of their own edits (QA-003). Per-contact alerts are immediate but use spare quota only; the digest catches the rest with 1 email/day. **Owner to confirm; changeable in one line.** |
| T14 | Digest on its own daily trigger (`everyDays(1).atHour(21).inTimezone('America/New_York')`) | Check the hour inside the hourly `processQueue` | Runs exactly once a day and can't double-send. Apps Script runs it at some point between 21:00 and 22:00. |
| T15 | Daily counters in Script Properties | CacheService | CacheService entries live at most 6 h, too short for a daily cap. |
| T16 | QR: segno, EC level Q, black on white, generated by `tools/make-print.py` (called by `apply-config.py`) and decoded back with zxing-cpp | Online generators; level H | Reproducible and verified. Q survives about 25% damage while keeping the code small (version 4). A domain change regenerates the codes. |
| T17 | vCard generated from config with RFC 2425 folding | Hand-edited file | Lines ≤75 octets, and the LinkedIn/site URL can't drift from the config (QA-015). |
| T18 | Contact buttons: `repeat(auto-fit, minmax(min(100%, 9.5rem), 1fr))`, labels allowed to wrap | Fixed 2-column grid | No overflow at 320/360 px or with 200% text (QA-001); still 2-up on most phones. |

## 6. Changing things later

All front-end values: edit **`site.config.json`**, run `python3 tools/apply-config.py`, commit. It rewrites index.html, 404.html and Code.gs, regenerates the vCard and the print QR codes, and decode-checks the QR (needs `pip install segno zxing-cpp pillow`).

- **Apps Script URL:** set `appsScriptUrl`, apply, commit.
- **LinkedIn URL:** set `linkedinUrl`, apply, commit. Then **re-paste Code.gs** in Apps Script and deploy a *new version* (Manage deployments → Edit → New version), so emails use it too.
- **Conference name:** set `eventName` (e.g. `"the Grid Futures Summit"`). It updates the form hint and the email's "Thanks for taking a minute to connect at …". `"[Conference]"` or `""` gives generic wording. Re-paste Code.gs as above.
- **Headshot:** save a 480×480 JPEG (about 30 KB) as `img/andrew-kresses.jpg`. In `index.html`, replace the one `<div class="portrait" …>` line with the `<img …>` line given in the comment just above it. Optionally run `node tools/make-images.mjs` to put the photo in `og-image.png`. To add the photo to the vCard, base64-encode a ≤240 px JPEG as a `PHOTO;ENCODING=b;TYPE=JPEG:` line.
- **Owner alerts:** in Code.gs, `OWNER_ALERT_MODE: 'per-contact' | 'digest' | 'off'`, then deploy a new version.
- **Custom domain:** buy the domain; add a `CNAME` file containing the bare domain; in repo **Settings → Pages → Custom domain**, enter it and tick **Enforce HTTPS**; at the DNS host, add the A/AAAA records for the apex (185.199.108–111.153) or a CNAME `www → akresses.github.io`. Set `siteUrl` in config, apply (this regenerates `print/` QR codes), re-run `make-images.mjs`, re-paste Code.gs. Already-printed QR codes (github.io) keep working because Pages redirects to the custom domain.
- **Email wording / limits:** the `CONFIG` block at the top of Code.gs, then deploy a new version.

## 7. Verification (tools/)

- `bash tools/run-local-tests.sh` runs:
  - `node --check` on Code.gs;
  - `test-codegs.js`: 21 checks. Code.gs runs in Node against mocked Sheets, Mail, Cache, Lock, Properties and triggers, and the script writes `email-preview.html`;
  - `test-site.mjs`: 48 checks in Chrome against `mock-backend.py`, including reflow at 320/360/375/390 px at 100% and 200% text, with screenshots in `docs/screens/`;
  - `verify-print`: QR PNG plus the SVG rendered at 120 px and 600 px, decoded back to the URL; vCard parsed by vobject with all lines ≤75 octets.
- Lighthouse 12 (local `http.server`, simulated mobile and desktop): Performance 100, Accessibility 100, Best Practices 100, SEO 100. Reports: `docs/screens/lighthouse-*.html`.
- **Not verifiable here, so QA must check on the live deployment:** that both triggers appear after `setup()`; a printed-card scan on iPhone and Android; the real `/exec` CORS headers; that the email lands in Gmail, Outlook and iOS Mail inboxes (and not spam); Sheets notification delivery; vCard import on a real iPhone and Android device; the QR code.

## 8. Known limitations

- Visitor emails come from the sheet owner's Gmail account (display name "Andrew Kresses", reply-to Nexight). Some corporate filters may flag a Gmail sender that uses a different reply-to. Custom-domain sending is planned (D-012).
- No-JS posts can't prove time-on-page; they rely on the honeypot, the 10/day no-JS cap and the global caps. Their source is logged as `nojs`.
- Kill switch from a phone works only in a mobile browser's desktop-site mode (Apps Script has no mobile app).
- The digest and alerts are plain-text emails from Andrew's Gmail to his Nexight address; Nexight filtering could delay them.
- CacheService throttles are best-effort: Google may evict entries early.
- The `/exec` URL is public; anyone can call it, but only within the limits above.
- Apps Script shows a small "This application was created by a Google Apps Script user" banner on the no-JS thank-you page.

## 9. QA issues not fully fixed (rationale)

- **QA-008 (VoiceOver alert):** mitigated (the alert text is also written to the polite status region); confirm on a real iPhone.
- **QA-012 (no-JS source):** the page URL can't be read without JS on a static page; logged as `nojs` instead of a wrong `direct`. A separate `/qr/` page would fix it but changes the F13 URL.
- **QA-013 (public repo):** Sheet ID removed from Code.gs (setup() records it) and the personal Gmail and Sheet URL removed from SETUP.md. The repo stays private; if Pages on the free plan forces it public, `docs/` and `apps-script/` become readable (no secrets in them).
- **QA-016 (framing): accepted.** GitHub Pages can't send `X-Frame-Options` or `frame-ancestors` (ignored in a meta CSP), and Chrome blocks script frame-busting, so the page can be framed by another site. Impact is low: the form only emails the address typed into it. Fix if needed: a host that sets headers (e.g. Cloudflare in front of a custom domain).
- **QA-020 (alerts vs quota): accepted as designed.** Per-contact alerts share Gmail's ~100/day quota with visitor recaps. On a very busy day (around 60+ contacts), the alerts that went out early mean later visitors' recaps are `Queued` to the next day, and the 9 pm digest may also wait for quota. If a big day is expected, set `OWNER_ALERT_MODE: 'digest'` so visitors get all of the quota.
- **QA-014 (visit flood):** cap lowered to 300/h; aggregation not done (not worth the complexity for Stage 1).
