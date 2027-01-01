import fs from 'fs';
import { NextRequest, NextResponse } from 'next/server';
import { isFullAdmin } from '@/lib/auth';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { migrateBuildStatus } from '@/lib/migrate-build-status';
import { visibleMigration } from '@/lib/migration-access';
import { buildLogPath, migrations } from '@/lib/migrations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 빌드 결과(build.json) — ?log=1 이면 빌드 로그(마지막 1MB, 글자) */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visibleMigration(req, params.id);
  if (m instanceof NextResponse) return m;
  if (req.nextUrl.searchParams.get('log') === '1') {
    let text = '';
    try {
      const buf = fs.readFileSync(buildLogPath(m.id));
      text = buf.subarray(Math.max(0, buf.length - 1024 * 1024)).toString('utf8');
    } catch { return NextResponse.json({ error: '빌드 로그가 없습니다.' }, { status: 404 }); }
    return new NextResponse(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  return NextResponse.json({ build: m.build ?? null, result: m.build && m.build.status !== 'running' ? migrations.buildResult(m.id) : null });
}

/**
 * JDK 21 빌드 확인 시작 — 본문 { source: 'converted'|'original', withTests: boolean, trust?: boolean }
 * 빌드는 프로젝트 코드(플러그인·주석 처리기·테스트)를 실행하므로: 컨테이너가 있으면 컨테이너,
 * 이 PC 빌드(local, 전체 관리자가 설정에서 켠 경우)는 전체 관리자가 "신뢰하는 프로젝트"를 확인했을 때만.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visibleMigration(req, params.id);
  if (m instanceof NextResponse) return m;
  const me = (await readToken(req.cookies.get(SESSION_COOKIE)?.value)) ?? '';
  let body: { source?: unknown; withTests?: unknown; trust?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  const source = (['original', 'converted', 'spring', 'boot35', 'boot4'] as const).find((x) => x === body.source) ?? 'converted';
  const st = await migrateBuildStatus();
  if (st.kind === 'none') return NextResponse.json({ error: st.reason }, { status: 409 });
  if (st.kind === 'local') {
    if (!(await isFullAdmin(me))) return NextResponse.json({ error: '이 PC 에서 빌드하는 것은 전체 관리자만 할 수 있습니다(프로젝트 코드가 이 PC 에서 실행됨).' }, { status: 403 });
    if (body.trust !== true) return NextResponse.json({ error: '이 PC 에서 빌드하려면 "신뢰하는 프로젝트입니다"를 확인하세요.' }, { status: 400 });
  }
  if (migrations.busy()) return NextResponse.json({ error: '마이그레이션 작업이 이미 2건 진행 중입니다.' }, { status: 429 });
  const r = migrations.build(m.id, { source, withTests: body.withTests === true, mode: st.kind }, me);
  if (r === 'active') return NextResponse.json({ error: '이 기록에서 다른 작업이 진행 중입니다.' }, { status: 409 });
  if (r === 'notready') return NextResponse.json({ error: source === 'original' ? '원본 파일이 없습니다.' : '고른 입력이 아직 없습니다(앞 단계를 먼저 하세요).' }, { status: 409 });
  return NextResponse.json({ ok: true });
}
