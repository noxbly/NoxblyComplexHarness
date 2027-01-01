import { NextRequest, NextResponse } from 'next/server';
import { requireFullAdmin } from '@/lib/admin-guard';
import { OLLAMA_URL } from '@/lib/config';
import { PULL_NAME_RE } from '@/lib/model-catalog';
import { pulls } from '@/lib/ollama-pull';
import { runs } from '@/lib/runs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 받은 모델 지우기 — 전체 관리자만. 본문 { model }. 실행 중이거나 받는 중인 모델은 거부 */
export async function POST(req: NextRequest) {
  const g = await requireFullAdmin(req, '모델 지우기');
  if (g instanceof NextResponse) return g;
  let body: { model?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 });
  }
  const model = typeof body.model === 'string' ? body.model.trim() : '';
  if (!model || !PULL_NAME_RE.test(model)) return NextResponse.json({ error: '모델 이름이 올바르지 않습니다.' }, { status: 400 });
  if (pulls.job?.state === 'running' && pulls.job.model === model) return NextResponse.json({ error: '받는 중인 모델입니다. 먼저 취소하세요.' }, { status: 409 });
  if (runs.list().some((r) => (r.status === 'running' || r.status === 'queued') && (r.ladder.length === 0 || r.ladder.includes(`ollama/${model}`)))) {
    return NextResponse.json({ error: '이 모델을 쓸 수 있는 실행이 대기·진행 중입니다. 끝난 뒤에 지우세요.' }, { status: 409 });
  }
  try {
    const r = await fetch(`${OLLAMA_URL}/api/delete`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, name: model }),
      signal: AbortSignal.timeout(30000),
    });
    if (r.status === 404) return NextResponse.json({ error: '없는 모델입니다.' }, { status: 404 });
    if (!r.ok) return NextResponse.json({ error: `Ollama 응답 ${r.status}: ${(await r.text()).slice(0, 200)}` }, { status: 502 });
  } catch (e) {
    return NextResponse.json({ error: `Ollama 에 연결할 수 없습니다: ${(e as Error).message}` }, { status: 502 });
  }
  return NextResponse.json({ ok: true });
}
