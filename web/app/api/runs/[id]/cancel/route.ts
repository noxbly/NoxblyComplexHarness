import { NextResponse } from 'next/server';
import { openableRun } from '@/lib/run-access';
import { ID_RE, runs } from '@/lib/runs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: { id: string } }) {
  if (!ID_RE.test(params.id)) return NextResponse.json({ error: '잘못된 실행 ID' }, { status: 400 });
  const g = await openableRun(req, params.id);   // 12-28
  if (g instanceof NextResponse) return g;
  const ok = runs.cancel(params.id);
  if (!ok) return NextResponse.json({ error: '취소할 수 없습니다 (이미 끝났거나 없는 실행).' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
