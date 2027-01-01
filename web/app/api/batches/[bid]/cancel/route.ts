import { NextResponse } from 'next/server';
import { BATCH_RE, cancelBatch } from '@/lib/batches';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(_req: Request, { params }: { params: { bid: string } }) {
  if (!BATCH_RE.test(params.bid)) return NextResponse.json({ error: '잘못된 비교 ID' }, { status: 400 });
  const n = cancelBatch(params.bid);
  if (n < 0) return NextResponse.json({ error: '비교 실행을 찾을 수 없습니다.' }, { status: 404 });
  return NextResponse.json({ ok: true, canceled: n });
}
