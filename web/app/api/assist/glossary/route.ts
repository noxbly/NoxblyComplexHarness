import { NextRequest, NextResponse } from 'next/server';
import { assistAdmin } from '@/lib/assist-access';
import { assist } from '@/lib/assist';
import { decide, loadGlossary, undecide } from '@/lib/assist-glossary';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 용어 자동 사전(01-01 B ③) — 승인·거절한 짝 + 모든 프로젝트의 확인된 근거에서 센 후보. 전체 관리자만 */
export async function GET(req: NextRequest) {
  const g = await assistAdmin(req);
  if (g instanceof NextResponse) return g;
  const d = loadGlossary();
  return NextResponse.json({ approved: d.approved, rejected: d.rejected, candidates: assist.glossaryCandidates() });
}

/** { ko, en, action: 'approve' | 'reject' | 'undo', support? } */
export async function POST(req: NextRequest) {
  const g = await assistAdmin(req);
  if (g instanceof NextResponse) return g;
  const b = await req.json().catch(() => ({})) as { ko?: unknown; en?: unknown; action?: unknown; support?: unknown };
  const ko = typeof b.ko === 'string' ? b.ko.trim() : '';
  const en = typeof b.en === 'string' ? b.en.trim().toLowerCase() : '';
  if (!/^[가-힣]{2,20}$/.test(ko) || !/^[a-z0-9_.\-]{2,40}$/.test(en)) return NextResponse.json({ error: '낱말 형식이 올바르지 않습니다(한국어 2~20자 → 영어 2~40자).' }, { status: 400 });
  if (b.action === 'undo') undecide(ko, en);
  else if (b.action === 'approve' || b.action === 'reject') decide(ko, en, b.action === 'approve', g.me, typeof b.support === 'number' ? b.support : undefined);
  else return NextResponse.json({ error: '알 수 없는 요청입니다.' }, { status: 400 });
  return NextResponse.json({ ok: true });
}
