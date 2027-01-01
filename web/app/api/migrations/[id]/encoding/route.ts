import fs from 'fs';
import { NextRequest, NextResponse } from 'next/server';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { visibleMigration } from '@/lib/migration-access';
import { encodedZipPath, MIGRATION_SOURCES, MigrationSource, migrations } from '@/lib/migrations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 인코딩 일괄 변환(4단계) 결과 — ?zip=1 이면 바꾼 사본 받기 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visibleMigration(req, params.id);
  if (m instanceof NextResponse) return m;
  if (req.nextUrl.searchParams.get('zip') === '1') {
    const p = encodedZipPath(m.id);
    if (m.encoding?.status !== 'done' || !fs.existsSync(p)) return NextResponse.json({ error: '인코딩 변환 결과가 없습니다.' }, { status: 404 });
    const file = `${m.name.replace(/\.(zip|tar|tar\.gz|tgz)$/i, '')}-utf8.zip`;
    return new NextResponse(fs.readFileSync(p), {
      headers: { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${m.id}-utf8.zip"; filename*=UTF-8''${encodeURIComponent(file)}`, 'Cache-Control': 'no-store' },
    });
  }
  return NextResponse.json({ encoding: m.encoding ?? null, result: m.encoding?.status === 'done' ? migrations.encodingResult(m.id) : null });
}

/** 시작 — 본문 { source, bomCsv, eol: keep|lf|crlf, escapeProps } (글자만 바꾸고 아무것도 실행하지 않음) */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visibleMigration(req, params.id);
  if (m instanceof NextResponse) return m;
  const me = (await readToken(req.cookies.get(SESSION_COOKIE)?.value)) ?? '';
  let body: { source?: unknown; bomCsv?: unknown; eol?: unknown; escapeProps?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  const source = MIGRATION_SOURCES.find((x) => x === body.source) ?? ('original' as MigrationSource);
  const eol = body.eol === 'lf' || body.eol === 'crlf' ? body.eol : 'keep';
  if (migrations.busy()) return NextResponse.json({ error: '마이그레이션 작업이 이미 2건 진행 중입니다.' }, { status: 429 });
  const r = migrations.encoding(m.id, { source, bomCsv: body.bomCsv === true, eol, escapeProps: body.escapeProps !== false }, me);
  if (r === 'active') return NextResponse.json({ error: '이 기록에서 다른 작업이 진행 중입니다.' }, { status: 409 });
  if (r === 'notready') return NextResponse.json({ error: '고른 입력이 아직 없습니다(앞 단계를 먼저 하세요).' }, { status: 409 });
  return NextResponse.json({ ok: true });
}
