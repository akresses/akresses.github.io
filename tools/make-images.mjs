// Renders og-image.png (1200x630), apple-touch-icon.png (180) and favicon.ico (32, via PNG) with Chrome.
// Usage: node tools/make-images.mjs   (needs the global `playwright` package and Google Chrome)
import { createRequire } from 'module';
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '/opt/npm-tools/node_modules/playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const font = fs.readFileSync(path.join(ROOT, 'assets/fonts/archivo-var-latin-subset.woff2')).toString('base64');
const fav = fs.readFileSync(path.join(ROOT, 'favicon.svg'), 'utf8');
// Headshot: if img/andrew-kresses.jpg exists it replaces the AK monogram.
const photoPath = path.join(ROOT, 'img/andrew-kresses.jpg');
const portrait = fs.existsSync(photoPath)
  ? `<img src="data:image/jpeg;base64,${fs.readFileSync(photoPath).toString('base64')}" style="width:100%;height:100%;object-fit:cover;border-radius:50%">`
  : `<span>AK</span>`;
const og = `<!doctype html><html><head><style>
@font-face{font-family:A;src:url(data:font/woff2;base64,${font}) format("woff2");font-weight:100 900;font-stretch:62% 125%}
*{margin:0;box-sizing:border-box}body{width:1200px;height:630px;background:#0E2B47;color:#fff;font-family:A,sans-serif;position:relative;overflow:hidden}
.p{position:absolute;left:88px;top:96px;width:168px;height:168px;border-radius:50%;background:#1D4268;box-shadow:0 0 0 5px #0E2B47,0 0 0 9px #FFB224;display:grid;place-items:center}
.p span{font-weight:800;font-stretch:125%;font-size:54px;color:#B9C8D6}
h1{position:absolute;left:88px;top:300px;font-weight:800;font-stretch:118%;font-size:92px;line-height:.95;letter-spacing:-.025em}
p{position:absolute;left:88px;top:408px;font-size:30px;line-height:1.35;color:#B9C8D6}p b{color:#fff;font-weight:600;display:block}
svg{position:absolute;left:0;bottom:0;width:1200px;height:130px}
.u{position:absolute;right:88px;top:112px;font-size:24px;font-weight:600;color:#B9C8D6;letter-spacing:.01em}
</style></head><body><div class="p">${portrait}</div><div class="u">akresses.github.io</div>
<h1>Andrew Kresses</h1><p><b>Technical Consultant, Strategy &amp; Innovation</b>Nexight Group</p>
<svg viewBox="0 0 1000 120" preserveAspectRatio="none"><g stroke="rgba(185,200,214,.16)" stroke-width="1.5"><line x1="0" y1="40" x2="1000" y2="40"/><line x1="0" y1="80" x2="1000" y2="80"/></g>
<path d="M0 112 L120 108 L190 100 L230 106 L290 88 L340 94 L410 72 L450 80 L520 58 L560 66 L630 46 L680 52 L750 34 L800 40 L870 22 L930 26 L1000 10" fill="none" stroke="#FFB224" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>
</body></html>`;
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome' });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(og); await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: path.join(ROOT, 'og-image.png') });
for (const [size, out] of [[180, 'apple-touch-icon.png'], [32, 'tools/.favicon-32.png']]) {
  await page.setViewportSize({ width: size, height: size });
  // apple-touch-icon: full-bleed square (iOS rounds the corners itself)
  const svg = size === 180 ? fav.replace('rx="14"', 'rx="0"') : fav;
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  await page.screenshot({ path: path.join(ROOT, out), omitBackground: true });
}
await browser.close();
// Wrap the 32px PNG in an ICO container (PNG-in-ICO is supported by all current browsers).
const png = fs.readFileSync(path.join(ROOT, 'tools/.favicon-32.png'));
const hdr = Buffer.alloc(22); hdr.writeUInt16LE(0, 0); hdr.writeUInt16LE(1, 2); hdr.writeUInt16LE(1, 4);
hdr.writeUInt8(32, 6); hdr.writeUInt8(32, 7); hdr.writeUInt8(0, 8); hdr.writeUInt8(0, 9);
hdr.writeUInt16LE(1, 10); hdr.writeUInt16LE(32, 12); hdr.writeUInt32LE(png.length, 14); hdr.writeUInt32LE(22, 18);
fs.writeFileSync(path.join(ROOT, 'favicon.ico'), Buffer.concat([hdr, png]));
fs.unlinkSync(path.join(ROOT, 'tools/.favicon-32.png'));
console.log('wrote og-image.png, apple-touch-icon.png, favicon.ico');
