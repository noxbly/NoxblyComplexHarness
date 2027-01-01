import fs from 'fs';
import { NextResponse } from 'next/server';
import { openableRun } from '@/lib/run-access';
import { ID_RE, runs } from '@/lib/runs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.log': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.java': 'text/plain; charset=utf-8',
  '.jsx': 'text/plain; charset=utf-8',
  '.vue': 'text/plain; charset=utf-8',
  '.css': 'text/plain; charset=utf-8',
  '.js': 'text/plain; charset=utf-8',
};

/**
 * 실행 폴더 안의 파일(스냅샷·로그·스크린샷·작업 파일)을 그대로 내려줌 — 밖으로는 못 나감(runs.resolveFile).
 * 로컬 파일이 없으면(폴더가 지워졌거나 다른 서버로 옮겨간 경우) work/·iter-* 파일에 한해 DB 사본(viz_run_files)으로 대신 내려줌.
 */
export async function GET(req: Request, { params }: { params: { id: string; name: string[] } }) {
  if (!ID_RE.test(params.id)) return new NextResponse('잘못된 실행 ID', { status: 400 });
  const g = await openableRun(req, params.id);   // 12-28
  if (g instanceof NextResponse) return new NextResponse('찾을 수 없습니다.', { status: g.status });
  const rel = params.name.join('/');
  const p = runs.resolveFile(params.id, rel);
  const ext = rel.slice(rel.lastIndexOf('.')).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const buf = p ? fs.readFileSync(p) : await runs.readFile(params.id, rel);
  if (!buf) return new NextResponse('찾을 수 없습니다.', { status: 404 });
  const headers: Record<string, string> = { 'Content-Type': type, 'Cache-Control': 'no-store' };
  // 모델이 생성한 신뢰할 수 없는 코드 — iframe 에서 스크립트 실행만 허용하고 나머지는 막음
  if (type.startsWith('text/html')) headers['Content-Security-Policy'] = 'sandbox allow-scripts';
  return new NextResponse(new Uint8Array(buf), { headers });
}
