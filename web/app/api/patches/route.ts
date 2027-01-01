import { NextRequest, NextResponse } from 'next/server';
import { listPatchNotes } from '@/lib/patch-notes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 패치노트 목록(배포일 최신 순) — 읽기 전용, 로그인한 누구나. ?lang=ko|en|zh|ja (한국어 외는 영어 글) */
export async function GET(req: NextRequest) {
  return NextResponse.json(await listPatchNotes(req.nextUrl.searchParams.get('lang')));
}
