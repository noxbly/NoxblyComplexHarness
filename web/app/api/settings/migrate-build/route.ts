import { NextRequest, NextResponse } from 'next/server';
import { requireFullAdmin } from '@/lib/admin-guard';
import { MIGRATE_BUILD_MODES, MigrateBuildMode, writeMigrateBuild } from '@/lib/harness-config';
import { migrateBuildStatus } from '@/lib/migrate-build-status';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 마이그레이션 빌드 확인 방식·준비 상태 (판단은 migrate-build.py 가 함) */
export async function GET() {
  return NextResponse.json(await migrateBuildStatus());
}

/** 방식 바꾸기 — 전체 관리자만. 본문 { mode: auto|container|local } */
export async function PUT(req: NextRequest) {
  const g = await requireFullAdmin(req, '마이그레이션 빌드 방식 변경');
  if (g instanceof NextResponse) return g;
  let body: { mode?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  if (!MIGRATE_BUILD_MODES.includes(body.mode as MigrateBuildMode)) return NextResponse.json({ error: '빌드 방식은 auto·container·local 중 하나입니다.' }, { status: 400 });
  writeMigrateBuild(body.mode as MigrateBuildMode, g.me);
  return NextResponse.json(await migrateBuildStatus());
}
