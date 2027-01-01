import { NextResponse } from 'next/server';
import { testJobs } from '@/lib/test-jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** JUnit 테스트 생성 작업 상태·결과 */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const job = testJobs.get(params.id);
  if (!job) return NextResponse.json({ error: '테스트 생성 작업을 찾을 수 없습니다.' }, { status: 404 });
  return NextResponse.json({ job });
}

/** 진행 중인 생성 취소 */
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  return testJobs.cancel(params.id) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: '진행 중인 생성이 아닙니다.' }, { status: 409 });
}
