import { NextResponse } from 'next/server';
import { designJobs } from '@/lib/design-jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 디자인 추출 작업 상태·결과 */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const job = designJobs.get(params.id);
  if (!job) return NextResponse.json({ error: '추출 작업을 찾을 수 없습니다.' }, { status: 404 });
  return NextResponse.json({ job });
}

/** 진행 중인 추출 취소 */
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  return designJobs.cancel(params.id) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: '진행 중인 추출이 아닙니다.' }, { status: 409 });
}
