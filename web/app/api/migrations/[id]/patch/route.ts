import fs from 'fs';
import { NextRequest, NextResponse } from 'next/server';
import { visibleMigration } from '@/lib/migration-access';
import { PatchError, stagePatch } from '@/lib/migration-patch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 단계 결과를 원본 대비 git 패치로 받기 (2026-12-26, 사용자 요청) — GET ?stage=fix|spring|boot35|boot4|repair|linux|encoding
 * 원래 저장소 맨 위에서 git apply 로 적용. 바뀐·새 파일만 넣고 지우는 내용은 넣지 않음(migrate-patch.py 머리말 참고).
 * 만드는 규칙은 lib/migration-patch.ts (12-27 GitHub 브랜치 내보내기와 같이 씀)
 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visibleMigration(req, params.id);
  if (m instanceof NextResponse) return m;
  const stage = req.nextUrl.searchParams.get('stage') ?? '';
  let out: string;
  try {
    out = (await stagePatch(m, stage)).file;
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: e instanceof PatchError ? e.status : 500 });
  }
  const base = m.name.replace(/\.(zip|tar|tar\.gz|tgz)$/i, '');
  const file = `${base}-${stage}.patch`;
  return new NextResponse(fs.readFileSync(out), {
    headers: {
      'Content-Type': 'text/x-patch; charset=utf-8',
      'Content-Disposition': `attachment; filename="${m.id}-${stage}.patch"; filename*=UTF-8''${encodeURIComponent(file)}`,
      'Cache-Control': 'no-store',
    },
  });
}
