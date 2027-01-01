import os from 'os';
import { NextResponse } from 'next/server';
import { diskInfo } from '@/lib/ollama-dir';
import { pulls } from '@/lib/ollama-pull';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 모델 받기 화면용: 모델 폴더 디스크 남은 공간·메모리·진행 중인 받기 */
export async function GET() {
  return NextResponse.json({ disk: diskInfo(), memTotal: os.totalmem(), job: pulls.job });
}
