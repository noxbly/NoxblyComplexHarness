import { NextRequest, NextResponse } from 'next/server';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { imageJobs } from '@/lib/image-jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  const job = imageJobs.getOwn(params.id, me);   // 12-28: 만든 사람만(남의 것은 없는 것처럼)
  if (!job) return NextResponse.json({ error: '찾을 수 없습니다.' }, { status: 404 });
  return NextResponse.json({ job });
}

/** 진행 중·대기면 취소, 끝났으면 삭제 — 만든 사람만(12-28 관리자별 갤러리, 그 전엔 전체 관리자도) */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  const job = imageJobs.getOwn(params.id, me);
  if (!job) return NextResponse.json({ error: '찾을 수 없습니다.' }, { status: 404 });
  if (job.state === 'queued' || job.state === 'running') return NextResponse.json({ ok: imageJobs.cancel(params.id), canceled: true });
  const r = imageJobs.remove(params.id);
  return NextResponse.json({ ok: r === 'ok' }, { status: r === 'ok' ? 200 : 409 });
}
