import { NextRequest, NextResponse } from 'next/server';
import { runResultFiles } from '@/lib/run-result';
import { openableRun } from '@/lib/run-access';
import { ID_RE } from '@/lib/runs';
import { makeZip } from '@/lib/zip';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 생성된 코드 다운로드 (12-26) — ?file= 이 없으면 최종 작업 파일, iter-<사다리>-<시도>.<ext> 면 그 시도.
 * 웹 페이지·시각화: HTML 한 파일 그대로 · java: zip(소스·테스트·안내) · spa: zip(다시 빌드할 수 있는 프로젝트 + dist/index.html + 테스트·안내)
 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!ID_RE.test(params.id)) return NextResponse.json({ error: '잘못된 실행 ID' }, { status: 400 });
  const g = await openableRun(req, params.id);   // 12-28
  if (g instanceof NextResponse) return g;
  const m = g.meta;
  const sel = req.nextUrl.searchParams.get('file') ?? '';
  if (sel && !/^iter-(\d{1,2})-(\d{1,2})\.[\w]+$/.test(sel)) return NextResponse.json({ error: '받을 수 없는 파일입니다.' }, { status: 400 });
  const r = await runResultFiles(m, sel);   // 12-27 묶는 규칙은 lib/run-result.ts (GitHub 내보내기와 같이 씀)
  if (!r) return NextResponse.json({ error: '결과 파일이 없습니다.' }, { status: 404 });
  const buf = r.single ? r.files[0].data : makeZip(r.files);
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      'Content-Type': r.single ? 'text/html; charset=utf-8' : 'application/zip',
      'Content-Disposition': `attachment; filename="${r.name.replace(/[^\w.-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(r.name)}`,
      'Cache-Control': 'no-store',
    },
  });
}
