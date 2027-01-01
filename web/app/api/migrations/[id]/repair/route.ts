import fs from 'fs';
import { NextRequest, NextResponse } from 'next/server';
import { isFullAdmin } from '@/lib/auth';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { migrateBuildStatus, migrateRepairStatus } from '@/lib/migrate-build-status';
import { visibleMigration } from '@/lib/migration-access';
import { migrations, repairedPath, repairLogPath } from '@/lib/migrations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 남은 오류 고치기 (3단계) 상태 — 진행 중이면 progress, 끝났으면 result(repair.json)
 * ?log=1 작업 기록(마지막 1MB) · ?zip=1 고친 프로젝트 받기 · ?models=1 aider·모델 목록
 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visibleMigration(req, params.id);
  if (m instanceof NextResponse) return m;
  const q = req.nextUrl.searchParams;
  if (q.get('models') === '1') return NextResponse.json(await migrateRepairStatus());
  if (q.get('log') === '1') {
    let text = '';
    try {
      const buf = fs.readFileSync(repairLogPath(m.id));
      text = buf.subarray(Math.max(0, buf.length - 1024 * 1024)).toString('utf8');
    } catch { return NextResponse.json({ error: '작업 기록이 없습니다.' }, { status: 404 }); }
    return new NextResponse(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  if (q.get('zip') === '1') {
    const p = repairedPath(m.id);
    if (m.repair?.status !== 'done' || !fs.existsSync(p)) return NextResponse.json({ error: '고친 결과가 없습니다.' }, { status: 404 });
    const file = `${m.name.replace(/\.(zip|tar|tar\.gz|tgz)$/i, '')}-jdk21-repaired.zip`;
    return new NextResponse(fs.readFileSync(p), {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${m.id}-repaired.zip"; filename*=UTF-8''${encodeURIComponent(file)}`,
        'Cache-Control': 'no-store',
      },
    });
  }
  const running = m.repair?.status === 'running';
  return NextResponse.json({
    repair: m.repair ?? null,
    progress: running ? migrations.repairProgress(m.id) : null,
    result: m.repair && !running ? migrations.repairResult(m.id) : null,
  });
}

/**
 * 시작 — 본문 { source, withTests, fixTests(8단계: 테스트 실패 원인도 고침), allowCloud, rounds, trust? } · 멈추기 — { action: 'stop' }
 * 고치는 동안 여러 번 빌드하므로 빌드 확인과 같은 조건: 컨테이너, 또는 이 PC 빌드는 전체 관리자 + "신뢰하는 프로젝트" 확인.
 * 클라우드 모델은 allowCloud 를 직접 켠 경우만(소스 코드가 밖으로 나감).
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visibleMigration(req, params.id);
  if (m instanceof NextResponse) return m;
  const me = (await readToken(req.cookies.get(SESSION_COOKIE)?.value)) ?? '';
  let body: { action?: unknown; source?: unknown; withTests?: unknown; fixTests?: unknown; allowCloud?: unknown; rounds?: unknown; trust?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  if (body.action === 'stop') {
    return migrations.stop(m.id, 'repair') === 'ok' ? NextResponse.json({ ok: true }) : NextResponse.json({ error: '진행 중인 고치기 작업이 없습니다.' }, { status: 409 });
  }
  const source = (['original', 'converted', 'spring', 'boot35', 'boot4'] as const).find((x) => x === body.source) ?? 'converted';
  const allowCloud = body.allowCloud === true;
  const rounds = Number.isInteger(body.rounds) && (body.rounds as number) >= 1 && (body.rounds as number) <= 8 ? (body.rounds as number) : 4;
  const st = await migrateBuildStatus();
  if (st.kind === 'none') return NextResponse.json({ error: st.reason }, { status: 409 });
  if (st.kind === 'local') {
    if (!(await isFullAdmin(me))) return NextResponse.json({ error: '이 PC 에서 빌드하는 것은 전체 관리자만 할 수 있습니다(프로젝트 코드가 이 PC 에서 실행됨).' }, { status: 403 });
    if (body.trust !== true) return NextResponse.json({ error: '이 PC 에서 빌드하려면 "신뢰하는 프로젝트입니다"를 확인하세요.' }, { status: 400 });
  }
  const rs = await migrateRepairStatus();
  if (!rs.aider) return NextResponse.json({ error: 'aider 를 찾지 못했습니다 — 설치: python -m pip install aider-install 후 aider-install' }, { status: 409 });
  if (!rs.models.some((x) => x.local || allowCloud)) return NextResponse.json({ error: '쓸 수 있는 로컬 모델이 없습니다(사다리가 모두 클라우드 모델) — 클라우드 모델 사용을 허용하거나 환경설정에서 사다리에 ollama/ 모델을 넣으세요.' }, { status: 409 });
  if (migrations.busy()) return NextResponse.json({ error: '마이그레이션 작업이 이미 2건 진행 중입니다.' }, { status: 429 });
  const r = migrations.repair(m.id, { source, withTests: body.withTests === true, fixTests: body.fixTests === true, allowCloud, rounds, mode: st.kind }, me);
  if (r === 'active') return NextResponse.json({ error: '이 기록에서 다른 작업이 진행 중입니다.' }, { status: 409 });
  if (r === 'notready') return NextResponse.json({ error: source === 'original' ? '원본 파일이 없습니다.' : '고른 입력이 아직 없습니다(앞 단계를 먼저 하세요).' }, { status: 409 });
  return NextResponse.json({ ok: true });
}
