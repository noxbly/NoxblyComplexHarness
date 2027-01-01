import { NextRequest, NextResponse } from 'next/server';
import { assistProject } from '@/lib/assist-access';
import { assist } from '@/lib/assist';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 질문·요청 낱말로 관련 파일 고르기(?q=, ?n= 1~6) — ② 고치기에서 고칠 파일 후보를 채울 때 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const q = (req.nextUrl.searchParams.get('q') ?? '').slice(0, 4000);
  const n = Math.max(1, Math.min(6, Number(req.nextUrl.searchParams.get('n')) || 3));
  return NextResponse.json({ files: assist.pick(g.m.id, q, [], n) });
}
