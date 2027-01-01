import fs from 'fs';
import { NextResponse } from 'next/server';
import { designJobs } from '@/lib/design-jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

/** 추출에 쓴 참고 이미지 — 사이트 주소 추출(kind 'url')은 ?shot=mobile 로 390px 캡처 */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  const job = designJobs.get(params.id);
  if (!job) return new NextResponse('찾을 수 없습니다.', { status: 404 });
  const mobile = job.kind === 'url' && new URL(req.url).searchParams.get('shot') === 'mobile';
  try {
    const buf = fs.readFileSync(mobile ? designJobs.shotPath(job, 'mobile') : designJobs.imagePath(job));
    return new NextResponse(new Uint8Array(buf), { headers: { 'Content-Type': MIME[job.image.split('.').pop() ?? ''] ?? 'application/octet-stream', 'Cache-Control': 'no-store' } });
  } catch {
    return new NextResponse('찾을 수 없습니다.', { status: 404 });
  }
}
