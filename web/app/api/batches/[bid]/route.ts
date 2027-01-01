import { NextResponse } from 'next/server';
import { BATCH_RE, batchDetail, removeBatch } from '@/lib/batches';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: { bid: string } }) {
  if (!BATCH_RE.test(params.bid)) return NextResponse.json({ error: '잘못된 비교 ID' }, { status: 400 });
  const d = await batchDetail(params.bid);
  if (!d) return NextResponse.json({ error: '비교 실행을 찾을 수 없습니다.' }, { status: 404 });
  return NextResponse.json(d);
}

export async function DELETE(_req: Request, { params }: { params: { bid: string } }) {
  if (!BATCH_RE.test(params.bid)) return NextResponse.json({ error: '잘못된 비교 ID' }, { status: 400 });
  const r = await removeBatch(params.bid);
  if (r === 'active') return NextResponse.json({ error: '진행 중인 실행이 있습니다. 먼저 모두 취소하세요.' }, { status: 409 });
  if (r === 'remote') return NextResponse.json({ error: '다른 기기에서 실행한 비교입니다. 그 기기에서 삭제하세요.' }, { status: 409 });
  if (r === 'missing') return NextResponse.json({ error: '비교 실행을 찾을 수 없습니다.' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
