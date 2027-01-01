import { NextResponse } from 'next/server';
import * as db from '@/lib/db';
import { checkEnv } from '@/lib/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  // storage: 계정·실행 기록을 DB 에 저장하는지(환경설정 화면 상태 줄용 — 접속 정보 자체는 /api/settings/db, 전체 관리자만)
  return NextResponse.json({ ...(await checkEnv()), storage: db.configured() ? 'db' : 'file' });
}
