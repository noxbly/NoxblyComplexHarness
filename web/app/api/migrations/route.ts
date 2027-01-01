import { NextRequest, NextResponse } from 'next/server';
import { isFullAdmin } from '@/lib/auth';
import { migrationAdmin } from '@/lib/migration-access';
import { archiveExt, MIGRATION_MAX_BYTES, MigrationTarget, migrations } from '@/lib/migrations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 마이그레이션 진단 목록 — 12-28 부터 전체 관리자만(전부 봄) */
export async function GET(req: NextRequest) {
  const g = await migrationAdmin(req);
  if (g instanceof NextResponse) return g;
  const me = g.me;
  return NextResponse.json({ items: migrations.list(me, await isFullAdmin(me)), maxBytes: MIGRATION_MAX_BYTES });
}

/** 프로젝트 압축 파일 올리기 → 진단 시작. 폼: file, jdk21=on, linux=on, boot3=on */
export async function POST(req: NextRequest) {
  const g = await migrationAdmin(req);
  if (g instanceof NextResponse) return g;
  const me = g.me;
  const len = Number(req.headers.get('content-length') || 0);
  if (len > MIGRATION_MAX_BYTES + 1024 * 1024) return bad(`압축 파일은 ${MIGRATION_MAX_BYTES / 1024 / 1024}MB 이하여야 합니다.`, 413);
  let fd: FormData;
  try {
    fd = await req.formData();
  } catch {
    return bad('요청 형식이 올바르지 않습니다.');
  }
  const file = fd.get('file');
  if (!(file instanceof File) || !file.size) return bad('프로젝트 압축 파일을 고르세요.');
  if (file.size > MIGRATION_MAX_BYTES) return bad(`압축 파일은 ${MIGRATION_MAX_BYTES / 1024 / 1024}MB 이하여야 합니다.`, 413);
  const ext = archiveExt(file.name);
  if (!ext) return bad('zip·tar·tar.gz·tgz 파일만 올릴 수 있습니다.');
  const targets = (['jdk21', 'linux'] as MigrationTarget[]).filter((t) => fd.get(t) === 'on');
  if (!targets.length) return bad('진단 목표를 하나 이상 고르세요.');
  const boot3 = fd.get('boot3') === 'on';
  if (migrations.busy()) return bad('진단이 이미 2건 진행 중입니다. 끝난 뒤 다시 올리세요.', 429);
  const data = Buffer.from(await file.arrayBuffer());
  const m = migrations.create({ name: file.name, ext, data, targets, boot3, createdBy: me });
  return NextResponse.json({ id: m.id });
}

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}
