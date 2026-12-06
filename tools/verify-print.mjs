// Renders print/qr-akresses.svg in Chrome at a small "print" size and at full size, for decoding by
// tools/verify-print.py. Usage: node tools/verify-print.mjs && python3 tools/verify-print.py
import { createRequire } from 'module'; import path from 'path'; import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '/opt/npm-tools/node_modules/playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome' });
for (const px of [120, 600]) {   // 120px ~ a 2 cm code photographed by a phone
  const p = await b.newPage({ viewport: { width: px + 40, height: px + 40 } });
  await p.goto(`file://${ROOT}/print/qr-akresses.svg`);
  await p.evaluate((px) => { const s = document.documentElement; s.setAttribute('width', px); s.setAttribute('height', px);
    s.style.margin = '20px'; }, px);
  await p.waitForTimeout(200);
  await p.screenshot({ path: `/tmp/qr-svg-${px}.png` });
}
await b.close();
