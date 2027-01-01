import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { VIZ_ROOT } from '@/lib/config';
import { visibleMigration } from '@/lib/migration-access';
import { reportHtml } from '@/lib/migration-report-html';
import { MigrationReport, reportMarkdown } from '@/lib/migration-types';
import { migrations } from '@/lib/migrations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 보고서 받기 — ?format=md(기본) | json | html | pdf
 * html·pdf(2026-12-27): 고객 제출용(표지·요약·진행 결과·상세·부록, lib/migration-report-html.ts). html 은 ?download=1 이면 받기, 아니면 새 탭에서 보기.
 * pdf 는 NCH/report-pdf.js(Playwright, JS 끔·네트워크 막음)로 그 HTML 을 A4 로 인쇄.
 */
function toPdf(html: string): Promise<Buffer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nch-report-'));
  const inp = path.join(dir, 'report.html');
  const out = path.join(dir, 'report.pdf');
  fs.writeFileSync(inp, html, 'utf8');
  return new Promise<Buffer>((resolve, reject) => {
    execFile(process.execPath, [path.join(VIZ_ROOT, 'report-pdf.js'), inp, out], { cwd: VIZ_ROOT, windowsHide: true, timeout: 90_000 }, (err, stdout, stderr) => {
      try {
        if (err || !String(stdout).includes('REPORT_PDF OK')) reject(new Error(String(stderr || err?.message || stdout).trim().slice(-300)));
        else resolve(fs.readFileSync(out));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visibleMigration(req, params.id);
  if (m instanceof NextResponse) return m;
  const r = migrations.report(m.id) as MigrationReport | null;
  if (!r || m.status !== 'done') return NextResponse.json({ error: '진단이 끝난 뒤 받을 수 있습니다.' }, { status: 409 });
  const base = m.name.replace(/\.(zip|tar|tar\.gz|tgz)$/i, '');
  const format = req.nextUrl.searchParams.get('format') ?? 'md';
  const disp = (ext: string, inline = false) =>
    `${inline ? 'inline' : 'attachment'}; filename="${m.id}-migration.${ext}"; filename*=UTF-8''${encodeURIComponent(`${m.id}-${base}-migration.${ext}`)}`;

  if (format === 'html' || format === 'pdf') {
    const html = reportHtml(m, r);
    if (format === 'html') {
      return new NextResponse(html, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Disposition': disp('html', req.nextUrl.searchParams.get('download') !== '1'),
          // 고객 프로젝트 글자가 든 문서 — 스크립트·외부 자원 없이 CSS 만
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox allow-modals",
          'Cache-Control': 'no-store',
        },
      });
    }
    try {
      const pdf = await toPdf(html);
      return new NextResponse(new Uint8Array(pdf), {
        headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': disp('pdf'), 'Cache-Control': 'no-store' },
      });
    } catch (e) {
      return NextResponse.json({ error: `PDF 를 만들지 못했습니다: ${(e as Error).message}` }, { status: 500 });
    }
  }

  const json = format === 'json';
  const body = json ? JSON.stringify(r, null, 1) : reportMarkdown(m.name, r);
  return new NextResponse(body, {
    headers: {
      'Content-Type': json ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8',
      'Content-Disposition': disp(json ? 'json' : 'md'),
      'Cache-Control': 'no-store',
    },
  });
}
