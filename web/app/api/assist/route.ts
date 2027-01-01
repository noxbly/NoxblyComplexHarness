import { NextRequest, NextResponse } from 'next/server';
import { assistAdmin } from '@/lib/assist-access';
import { ASSIST_MAX_BYTES, assist } from '@/lib/assist';
import { shareEnabled } from '@/lib/assist-share';
import { archiveExt, MIGRATION_ID_RE, MIGRATION_SOURCES, MigrationSource, migrations, sourceArchive } from '@/lib/migrations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 코드 어시스턴트 프로젝트 목록 + 가져올 수 있는 마이그레이션 진단(결과 압축이 있는 것) — 전체 관리자만 */
export async function GET(req: NextRequest) {
  const g = await assistAdmin(req);
  if (g instanceof NextResponse) return g;
  const fromMigrations = migrations.list(g.me, true).map((m) => ({
    id: m.id, name: m.name, createdAt: m.createdAt,
    sources: MIGRATION_SOURCES.filter((s) => sourceArchive(m, s)),
  })).filter((m) => m.sources.length);
  return NextResponse.json({ items: assist.list(), migrations: fromMigrations, maxBytes: ASSIST_MAX_BYTES, busy: assist.busyKey(), shared: shareEnabled() });
}

/**
 * 새 프로젝트 — 폼(file: zip·tar·tar.gz·tgz) 또는 JSON { migrationId, source }(마이그레이션 진단의 원본·변환 결과 등).
 * 바로 id 를 돌려주고 압축 풀기는 뒤에서(목록에서 preparing → ready).
 */
export async function POST(req: NextRequest) {
  const g = await assistAdmin(req);
  if (g instanceof NextResponse) return g;
  if ((req.headers.get('content-type') || '').includes('application/json')) {
    const b = await req.json().catch(() => ({})) as { migrationId?: unknown; source?: unknown };
    const mid = typeof b.migrationId === 'string' && MIGRATION_ID_RE.test(b.migrationId) ? b.migrationId : '';
    const src = (MIGRATION_SOURCES as string[]).includes(String(b.source)) ? (b.source as MigrationSource) : 'original';
    const mm = mid ? migrations.get(mid) : null;
    if (!mm) return bad('마이그레이션 진단을 찾을 수 없습니다.', 404);
    const file = sourceArchive(mm, src);
    if (!file) return bad('고른 결과가 아직 없습니다.');
    const ext = src === 'original' ? mm.ext : '.zip';
    const m = assist.create({ name: mm.name, ext, copyFrom: file, createdBy: g.me, origin: { kind: 'migration', migrationId: mm.id, source: src } });
    return NextResponse.json({ id: m.id });
  }
  const len = Number(req.headers.get('content-length') || 0);
  if (len > ASSIST_MAX_BYTES + 1024 * 1024) return bad(`압축 파일은 ${ASSIST_MAX_BYTES / 1024 / 1024}MB 이하여야 합니다.`, 413);
  let fd: FormData;
  try { fd = await req.formData(); } catch { return bad('요청 형식이 올바르지 않습니다.'); }
  const file = fd.get('file');
  if (!(file instanceof File) || !file.size) return bad('프로젝트 압축 파일을 고르세요.');
  if (file.size > ASSIST_MAX_BYTES) return bad(`압축 파일은 ${ASSIST_MAX_BYTES / 1024 / 1024}MB 이하여야 합니다.`, 413);
  const ext = archiveExt(file.name);
  if (!ext) return bad('zip·tar·tar.gz·tgz 파일만 올릴 수 있습니다.');
  const m = assist.create({ name: file.name, ext, data: Buffer.from(await file.arrayBuffer()), createdBy: g.me, origin: { kind: 'upload' } });
  return NextResponse.json({ id: m.id });
}

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}
