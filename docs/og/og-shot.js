const { chromium } = require('playwright');
(async () => { const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
 await p.goto('file:///' + process.argv[2]); await p.waitForTimeout(300);
 const m = await p.evaluate(() => { const r = document.querySelector('.panel').getBoundingClientRect(); const l = document.querySelector('.left').getBoundingClientRect(); return { panelBottom: r.bottom, leftBottom: l.bottom, inner: [...document.querySelectorAll('.panel *')].filter(e => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'hidden').length, lastCard: document.querySelector('.foot').getBoundingClientRect().bottom }; });
 console.log(JSON.stringify(m)); await p.screenshot({ path: process.argv[3] }); await b.close(); })();
