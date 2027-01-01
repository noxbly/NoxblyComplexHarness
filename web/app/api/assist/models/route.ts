import { NextRequest, NextResponse } from 'next/server';
import { assistAdmin } from '@/lib/assist-access';
import { assist } from '@/lib/assist';
import { MIN_SAMPLES, NEAR_BEST, QTYPE_LABEL } from '@/lib/assist-models';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 모델 성적(01-01 C ⑤) — 질문 종류 × 모델: 표본·성공률·평균 시간. 대화 기록 + 재평가 결과에서 */
export async function GET(req: NextRequest) {
  const g = await assistAdmin(req);
  if (g instanceof NextResponse) return g;
  assist.resetModelStats();
  const samples = assist.modelSamples();
  return NextResponse.json({ stats: assist.modelStats(), labels: QTYPE_LABEL, total: samples.length, fromChat: samples.filter((s) => s.src === 'chat').length, minSamples: MIN_SAMPLES, nearBest: NEAR_BEST });
}
