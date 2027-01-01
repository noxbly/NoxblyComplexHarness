import { NextRequest, NextResponse } from 'next/server';
import { isFullAdmin } from './auth';
import { readToken, SESSION_COOKIE } from './auth-edge';
import { MigrationMeta, migrations } from './migrations';

export const MIGRATION_FULL_ONLY = '마이그레이션은 전체 관리자만 쓸 수 있습니다.';

/** 2026-12-28 사용자 요청: 마이그레이션은 전체 관리자만 — 아니면 403 응답, 맞으면 아이디 */
export async function migrationAdmin(req: NextRequest): Promise<{ me: string } | NextResponse> {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  if (!(await isFullAdmin(me))) return NextResponse.json({ error: MIGRATION_FULL_ONLY }, { status: 403 });
  return { me };
}

/** 전체 관리자만(12-28) — 그 안에서도 canSee 로 한 번 더(전체 관리자는 전부 봄). 없는 진단은 404 */
export async function visibleMigration(req: NextRequest, id: string): Promise<MigrationMeta | NextResponse> {
  const g = await migrationAdmin(req);
  if (g instanceof NextResponse) return g;
  const me = g.me;
  const m = migrations.get(id);
  if (!m || !migrations.canSee(m, me, await isFullAdmin(me))) return NextResponse.json({ error: '진단 기록을 찾을 수 없습니다.' }, { status: 404 });
  return m;
}
