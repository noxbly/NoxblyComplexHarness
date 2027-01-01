import { NextRequest, NextResponse } from 'next/server';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { computeStats } from '@/lib/model-stats';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 모델별 성공률·시간 누적 통계 (2026-12-27) — GET ?days=7|30|90(없으면 전체)&mode=html|viz|spa|java. lib/model-stats.ts */
export async function GET(req: NextRequest) {
  if (!(await readToken(req.cookies.get(SESSION_COOKIE)?.value))) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  const d = Number(req.nextUrl.searchParams.get('days'));
  const mode = req.nextUrl.searchParams.get('mode');
  try {
    return NextResponse.json(await computeStats({
      days: [7, 30, 90].includes(d) ? d : null,
      mode: mode && ['html', 'viz', 'spa', 'java'].includes(mode) ? mode : null,
    }));
  } catch (e) {
    return NextResponse.json({ error: `통계를 만들지 못했습니다: ${(e as Error).message}` }, { status: 500 });
  }
}
