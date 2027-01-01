import { NextRequest, NextResponse } from 'next/server';
import { requireFullAdmin } from '@/lib/admin-guard';
import { deleteChannel, listChannels, publicChannel, recentLog, saveChannel, sendTest, smtpConfigured } from '@/lib/notify';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 긴 작업 완료 알림 설정 (2026-12-26) — 전체 관리자만. lib/notify.ts 참고.
 * GET  → { channels(웹훅 주소는 끝 6자만), log(최근 50건), smtp(메일 계정 설정 여부), publicUrl(링크 앞부분 설정 여부) }
 * POST { id?, name, kind, target, on, minSeconds, enabled } → 저장 / POST { action: 'test', id } → 테스트 보내기
 * DELETE ?id=
 */
export async function GET(req: NextRequest) {
  const g = await requireFullAdmin(req, '알림 설정 보기');
  if (g instanceof NextResponse) return g;
  return NextResponse.json({
    channels: listChannels().map(publicChannel), log: recentLog(), smtp: smtpConfigured(), publicUrl: !!process.env.VIZ_PUBLIC_URL,
  });
}

export async function POST(req: NextRequest) {
  const g = await requireFullAdmin(req, '알림 설정 바꾸기');
  if (g instanceof NextResponse) return g;
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 잘못되었습니다.' }, { status: 400 }); }
  try {
    if (body.action === 'test') return NextResponse.json({ result: await sendTest(String(body.id ?? ''), g.me) });
    return NextResponse.json({ channel: publicChannel(await saveChannel(body, g.me)) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest) {
  const g = await requireFullAdmin(req, '알림 채널 지우기');
  if (g instanceof NextResponse) return g;
  const id = req.nextUrl.searchParams.get('id') ?? '';
  return deleteChannel(id) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: '알림 채널을 찾을 수 없습니다.' }, { status: 404 });
}
