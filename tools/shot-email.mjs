import { chromium } from 'playwright';
const opts = {}; try { const fs = await import('fs'); if (fs.existsSync('/usr/bin/google-chrome')) opts.executablePath='/usr/bin/google-chrome'; } catch {}
const b = await chromium.launch({ ...opts, args:['--no-sandbox'] });
for (const [w,name] of [[390,'email-preview-mobile'],[800,'email-preview-desktop']]) {
  const p = await (await b.newContext({ viewport: { width: w, height: 900 }, deviceScaleFactor: 2 })).newPage();
  await p.goto('file:///home/claude/site/apps-script/email-preview.html');
  console.log(name, 'scrollWidth', await p.evaluate(()=>document.documentElement.scrollWidth));
  await p.screenshot({ path: `/home/claude/site/docs/screens/${name}.png`, fullPage: true });
}
await b.close();
