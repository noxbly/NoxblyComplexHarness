import { NextRequest, NextResponse } from 'next/server';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { LIMITS } from '@/lib/config';
import { designInput, designJobs } from '@/lib/design-jobs';
import { ASSET_MAX, parseAssets } from '@/lib/run-assets';
import { presetById } from '@/lib/design-presets';
import { ID_RE, runs } from '@/lib/runs';
import { openableRun } from '@/lib/run-access';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 이어서 수정 (2026-12-25): 이 실행의 결과를 시작 파일로 추가 지시를 내리는 새 실행을 만듦.
 * 본문 JSON { task, file? } — file 은 'work/<대상>'(기본, 최종 작업 파일) 또는 'iter-<사다리>-<시도>.<확장자>'.
 * 설정(대상·모드·모델 순서·검증 횟수·편집 형식·제한 시간)은 이전 실행을 그대로 따르고, 하네스는 --edit 로 돌림.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  if (!ID_RE.test(params.id)) return NextResponse.json({ error: '잘못된 실행 ID' }, { status: 400 });
  const g = await openableRun(req, params.id);   // 12-28: 볼 수 있는 실행만 이어서 수정
  if (g instanceof NextResponse) return g;
  let body: { task?: unknown; file?: unknown; design?: { text?: unknown; jobId?: unknown } | null; redesign?: unknown; plan?: unknown; assets?: unknown; designPreset?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 });
  }
  // 참고 디자인(선택): 확인·수정한 디자인 값 + 추출 작업 ID(참고 이미지 사본용)
  const designText = typeof body.design?.text === 'string' ? body.design.text.trim() : '';
  if (designText.length > 4000) return NextResponse.json({ error: '디자인 값은 4000자 이하여야 합니다.' }, { status: 400 });
  const jobId = typeof body.design?.jobId === 'string' ? body.design.jobId : null;
  const job = jobId ? designJobs.get(jobId) : null;
  if (jobId && !job) return NextResponse.json({ error: '디자인 추출 작업을 찾을 수 없습니다.' }, { status: 400 });
  let task = typeof body.task === 'string' ? body.task.trim() : '';
  // 12-27 D4: 디자인 프리셋 (참고 디자인이 없을 때만)
  const preset = !designText ? presetById(typeof body.designPreset === 'string' ? body.designPreset : null) : null;
  if (!task && designText) task = '참고 디자인의 색·글꼴·글자 크기·간격·모서리를 반영해 디자인만 바꿔 줘.';
  if (!task && preset) task = `디자인 프리셋 '${preset.name}'의 색·글꼴·효과를 반영해 디자인만 바꿔 줘.`;
  if (!task) return NextResponse.json({ error: '수정할 내용을 입력하세요.' }, { status: 400 });
  if (task.length > LIMITS.taskMax) return NextResponse.json({ error: `수정 지시는 ${LIMITS.taskMax}자 이하로 입력하세요.` }, { status: 400 });
  const file = typeof body.file === 'string' && body.file ? body.file : null;

  const input = await runs.continueInput(params.id, task, file);
  if (typeof input === 'string') return NextResponse.json({ error: input }, { status: 409 });
  if (designText) input.design = designInput(designText, job?.id ?? null);
  else if (preset && input.mode !== 'java') input.design = { text: preset.text, preset: preset.id, image: null, jobId: null, source: null };
  // 12-27 E4: 전체 분위기 바꾸기 — 디자인·내용을 새로 써도 됨, 명세(디자인·내용 절)도 함께
  if (body.redesign === true && input.mode !== 'java') {
    input.redesign = true;
    const plan = typeof body.plan === 'string' ? body.plan.trim() : '';
    if (plan.length > 4000) return NextResponse.json({ error: '명세는 4000자 이하여야 합니다.' }, { status: 400 });
    input.plan = plan || null;
  }
  // 12-27 D2: 이전 단계 이미지는 그대로 이어 가고, 새로 올린 것(base64)을 더함 — [{ name, type, role, data }]
  if (Array.isArray(body.assets) && body.assets.length) {
    if (input.mode !== 'html' && input.mode !== 'viz') return NextResponse.json({ error: '결과에 넣을 이미지는 웹 페이지·시각화에서만 쓸 수 있습니다.' }, { status: 400 });
    if (body.assets.length > ASSET_MAX.count) return NextResponse.json({ error: `결과에 넣을 이미지는 ${ASSET_MAX.count}장까지입니다.` }, { status: 400 });
    const files = body.assets.map((x) => {
      const o = (x ?? {}) as { name?: unknown; type?: unknown; data?: unknown };
      const data = typeof o.data === 'string' && o.data.length <= Math.ceil(ASSET_MAX.bytes * 4 / 3) + 8 ? o.data : '';
      return { name: String(o.name ?? 'image'), type: String(o.type ?? ''), buf: Buffer.from(data, 'base64') };
    });
    const parsed = parseAssets(files, body.assets.map((x) => (x as { role?: unknown })?.role), input.assets ?? []);
    if (typeof parsed === 'string') return NextResponse.json({ error: parsed }, { status: 400 });
    input.assets = [...(input.assets ?? []), ...parsed];
  }
  input.createdBy = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  const meta = runs.create(input);
  return NextResponse.json({ id: meta.id }, { status: 201 });
}
