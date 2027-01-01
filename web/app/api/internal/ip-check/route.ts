import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { isLocalRequest } from '@/lib/host-edge';
import { ipAllowed } from '@/lib/ip-allow';
import { internalKey } from '@/lib/ipgate-edge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 미들웨어 전용 — 외부 주소로 온 접속 IP 가 허용 목록에 있는지(lib/ipgate-edge.ts 가 부름).
 * 이 PC(127.0.0.1)로 온 요청이면서 세션 키로 만든 서명(X-Nch-Internal)이 맞을 때만 답한다.
 */
export async function GET(req: NextRequest) {
  const given = req.headers.get('x-nch-internal') || '';
  let want = '';
  try {
    want = await internalKey();
  } catch {
    return NextResponse.json({ error: 'not configured' }, { status: 503 });
  }
  const a = Buffer.from(given), b = Buffer.from(want);
  if (!isLocalRequest(req.headers) || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  return NextResponse.json({ allowed: ipAllowed(req.nextUrl.searchParams.get('ip')) });
}
