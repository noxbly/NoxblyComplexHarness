import fs from 'fs';
import { NextRequest, NextResponse } from 'next/server';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { visibleMigration } from '@/lib/migration-access';
import { BOOT4_RULES } from '@/lib/migration-types';
import { boot4ZipPath, migrations } from '@/lib/migrations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Boot 4.2 올리기(7단계) 결과 — ?zip=1 이면 바꾼 사본 받기 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visibleMigration(req, params.id);
  if (m instanceof NextResponse) return m;
  if (req.nextUrl.searchParams.get('zip') === '1') {
    const p = boot4ZipPath(m.id);
    if (m.boot4?.status !== 'done' || !fs.existsSync(p)) return NextResponse.json({ error: 'Boot 4.2 올리기 결과가 없습니다.' }, { status: 404 });
    const file = `${m.name.replace(/\.(zip|tar|tar\.gz|tgz)$/i, '')}-boot42.zip`;
    return new NextResponse(fs.readFileSync(p), {
      headers: { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${m.id}-boot4.zip"; filename*=UTF-8''${encodeURIComponent(file)}`, 'Cache-Control': 'no-store' },
    });
  }
  return NextResponse.json({ boot4: m.boot4 ?? null, result: m.boot4?.status === 'done' ? migrations.boot4Result(m.id) : null });
}

/** 시작 — 본문 { source: original|converted|spring|boot35, rules: string[] } (글자만 바꾸고 아무것도 실행하지 않음) */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visibleMigration(req, params.id);
  if (m instanceof NextResponse) return m;
  const me = (await readToken(req.cookies.get(SESSION_COOKIE)?.value)) ?? '';
  let body: { source?: unknown; rules?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  const source = (['original', 'converted', 'spring', 'boot35'] as const).find((x) => x === body.source) ?? 'boot35';
  const ids = BOOT4_RULES.map((r) => r.id);
  const rules = Array.isArray(body.rules) ? body.rules.filter((x): x is string => typeof x === 'string' && ids.includes(x)) : BOOT4_RULES.filter((r) => !r.off).map((r) => r.id);
  if (migrations.busy()) return NextResponse.json({ error: '마이그레이션 작업이 이미 2건 진행 중입니다.' }, { status: 429 });
  const r = migrations.boot4(m.id, { source, rules }, me);
  if (r === 'active') return NextResponse.json({ error: '이 기록에서 다른 작업이 진행 중입니다.' }, { status: 409 });
  if (r === 'notready') return NextResponse.json({ error: '고른 입력이 아직 없습니다(앞 단계를 먼저 하세요).' }, { status: 409 });
  return NextResponse.json({ ok: true });
}
