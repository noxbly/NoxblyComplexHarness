import { NextRequest, NextResponse } from 'next/server';
import { requireFullAdmin } from '@/lib/admin-guard';
import { CLOUD_BLOCKED, isCloudName, MODEL_CATALOG, PULL_NAME_RE } from '@/lib/model-catalog';
import { diskInfo } from '@/lib/ollama-dir';
import { pulls } from '@/lib/ollama-pull';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 모델 받기 시작 — 전체 관리자만, 한 번에 하나. 본문 { model } */
export async function POST(req: NextRequest) {
  const g = await requireFullAdmin(req, '모델 받기');
  if (g instanceof NextResponse) return g;
  let body: { model?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 });
  }
  const model = typeof body.model === 'string' ? body.model.trim() : '';
  if (!model || model.length > 120 || !PULL_NAME_RE.test(model)) {
    return NextResponse.json({ error: '모델 이름은 이름[:태그] 또는 네임스페이스/이름[:태그] 형식이어야 합니다 (예: qwen2.5-coder:7b). 주소 형식은 받지 않습니다.' }, { status: 400 });
  }
  if (isCloudName(model)) return NextResponse.json({ error: CLOUD_BLOCKED }, { status: 400 });
  // 추천 목록에 있는 모델이면 크기를 알므로 디스크 남은 공간을 먼저 확인 (모르면 Ollama 가 받다가 실패를 알려 줌)
  const known = MODEL_CATALOG.find((m) => m.name === model);
  if (known) {
    const d = diskInfo();
    const need = (known.gb + 1) * 1024 ** 3;
    if (d && d.free < need) return NextResponse.json({ error: `디스크 공간이 부족합니다 — 남은 공간 ${(d.free / 1024 ** 3).toFixed(1)}GB, 필요 약 ${(need / 1024 ** 3).toFixed(1)}GB (${d.path})` }, { status: 409 });
  }
  const job = pulls.start(model, g.me);
  if (typeof job === 'string') return NextResponse.json({ error: job }, { status: 409 });
  return NextResponse.json({ job }, { status: 202 });
}

/** 받기 취소 */
export async function DELETE(req: NextRequest) {
  const g = await requireFullAdmin(req, '모델 받기 취소');
  if (g instanceof NextResponse) return g;
  return pulls.cancel() ? NextResponse.json({ ok: true }) : NextResponse.json({ error: '받는 중인 모델이 없습니다.' }, { status: 409 });
}
