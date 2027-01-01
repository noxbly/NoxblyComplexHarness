import fs from 'fs';
import { NextRequest, NextResponse } from 'next/server';
import { visibleMigration } from '@/lib/migration-access';
import { convertedPath } from '@/lib/migrations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 변환한 프로젝트 받기 (zip) */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visibleMigration(req, params.id);
  if (m instanceof NextResponse) return m;
  const p = convertedPath(m.id);
  if (m.fix?.status !== 'done' || !fs.existsSync(p)) return NextResponse.json({ error: '변환한 결과가 없습니다.' }, { status: 404 });
  const base = m.name.replace(/\.(zip|tar|tar\.gz|tgz)$/i, '');
  const file = `${base}-jdk21.zip`;
  return new NextResponse(fs.readFileSync(p), {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${m.id}-converted.zip"; filename*=UTF-8''${encodeURIComponent(file)}`,
      'Cache-Control': 'no-store',
    },
  });
}
