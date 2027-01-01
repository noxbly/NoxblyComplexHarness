import { NextRequest, NextResponse } from 'next/server';
import { requireFullAdmin } from '@/lib/admin-guard';
import { harnessDefaults } from '@/lib/env';
import { readHarnessConfig, writeHarnessLadder } from '@/lib/harness-config';
import { LADDER_NAME_RE } from '@/lib/model-catalog';
import { cloudError } from '@/lib/ollama-http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 기본 모델 순서 — 지금 값·출처(config|harness)·harness.py 기본값 */
export async function GET() {
  const d = harnessDefaults();
  const c = readHarnessConfig();
  return NextResponse.json({ ladder: d.ladder, builtin: d.builtinLadder, source: d.ladderSource, updatedAt: c.updatedAt ?? null, updatedBy: c.updatedBy ?? null });
}

/** 바꾸기 — 전체 관리자만. 본문 { ladder: string[] } (1~10개) 또는 { ladder: null }(harness.py 기본값으로) */
export async function PUT(req: NextRequest) {
  const g = await requireFullAdmin(req, '기본 모델 순서 변경');
  if (g instanceof NextResponse) return g;
  let body: { ladder?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 });
  }
  if (body.ladder === null) {
    writeHarnessLadder(null, g.me);
  } else {
    const list = Array.isArray(body.ladder) ? body.ladder.map((x) => String(x).trim()).filter(Boolean) : [];
    if (list.length < 1 || list.length > 10) return NextResponse.json({ error: '모델은 1~10개여야 합니다.' }, { status: 400 });
    if (list.some((m) => !LADDER_NAME_RE.test(m))) return NextResponse.json({ error: '모델 이름은 영문·숫자·_.:/- 만 됩니다.' }, { status: 400 });
    for (const m of list) { const c = m.startsWith('ollama') ? await cloudError(m) : null; if (c) return NextResponse.json({ error: `${m}: ${c}` }, { status: 400 }); }
    if (new Set(list).size !== list.length) return NextResponse.json({ error: '같은 모델이 두 번 들어 있습니다.' }, { status: 400 });
    writeHarnessLadder(list, g.me);
  }
  const d = harnessDefaults();
  return NextResponse.json({ ladder: d.ladder, builtin: d.builtinLadder, source: d.ladderSource });
}
