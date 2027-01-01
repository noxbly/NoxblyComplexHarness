#!/usr/bin/env node
/**
 * report-pdf.js — HTML 보고서를 A4 PDF 로 (2026-12-27, 마이그레이션 고객 제출용 보고서 — web/lib/migration-report-html.ts)
 *   node report-pdf.js <in.html> <out.pdf>
 * 안전: 고객 프로젝트에서 나온 글자가 든 HTML 이라 JS 끔 + 모든 네트워크 요청 막음(보고서는 CSS 만 씀).
 * 쪽 번호는 바닥글로. 끝나면 "REPORT_PDF OK".
 */
const { chromium } = require('playwright');
const fs = require('fs');

(async () => {
  const [, , inp, out] = process.argv;
  if (!inp || !out) { console.error('사용: node report-pdf.js <in.html> <out.pdf>'); process.exit(2); }
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ javaScriptEnabled: false });
    const page = await ctx.newPage();
    await page.route('**/*', (r) => r.abort());
    await page.setContent(fs.readFileSync(inp, 'utf8'), { waitUntil: 'load', timeout: 30000 });
    await page.pdf({
      path: out, format: 'A4', printBackground: true, preferCSSPageSize: true,
      displayHeaderFooter: true, headerTemplate: '<div></div>',
      footerTemplate: '<div style="font-size:8px;width:100%;text-align:center;color:#8a94a3;font-family:sans-serif"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    console.log('REPORT_PDF OK');
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(`REPORT_PDF FAIL ${e.message}`); process.exit(1); });
