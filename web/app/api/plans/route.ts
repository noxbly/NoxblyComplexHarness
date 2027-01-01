import { NextRequest, NextResponse } from 'next/server';
import { cloudError } from '@/lib/ollama-http';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { LIMITS } from '@/lib/config';
import { harnessDefaults } from '@/lib/env';
import { testJobs } from '@/lib/test-jobs';
import { presetById } from '@/lib/design-presets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MODEL_RE = /^[A-Za-z0-9_.:/\-]{1,120}$/;
const KIND: Record<string, string> = { html: '웹 페이지(HTML·JS 한 파일)', viz: '수학 시각화 웹 페이지', spa: 'SPA 앱', java: 'Java 콘솔 프로그램(한 파일)' };

/**
 * 계획 단계(12-26): 짧은 작업 지시를 명세로 구체화하는 작업 시작 — 로그인한 관리자 누구나.
 * 본문 JSON { task, mode, spaFramework?, multiPage?, model? }. 결과는 GET /api/tests/<id> (테스트 생성과 같은 작업 보관소, 한 번에 하나)
 */
export async function POST(req: NextRequest) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  let body: { task?: unknown; mode?: unknown; spaFramework?: unknown; multiPage?: unknown; model?: unknown; assets?: unknown; designPreset?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  const task = typeof body.task === 'string' ? body.task.trim() : '';
  if (!task) return NextResponse.json({ error: '작업 지시를 먼저 입력하세요.' }, { status: 400 });
  if (task.length > LIMITS.taskMax) return NextResponse.json({ error: `작업 지시는 ${LIMITS.taskMax}자 이하로 입력하세요.` }, { status: 400 });
  const mode = typeof body.mode === 'string' && KIND[body.mode] ? body.mode : 'html';
  const fw = typeof body.spaFramework === 'string' && ['react', 'vue', 'next'].includes(body.spaFramework) ? body.spaFramework : null;
  const multi = body.multiPage === true && mode === 'html';
  const kind = mode === 'spa' ? `SPA 앱(${fw === 'vue' ? 'Vue.js' : fw === 'next' ? 'Next.js' : 'React'})` : multi ? '여러 페이지 웹 사이트(HTML·CSS·JS)' : KIND[mode];
  let model = typeof body.model === 'string' ? body.model.trim() : '';
  if (!model.startsWith('ollama/') || !MODEL_RE.test(model)) model = [...harnessDefaults().ladder].reverse().find((x) => x.startsWith('ollama/')) ?? '';
  if (!model) return NextResponse.json({ error: '명세를 만들 Ollama 모델이 없습니다 (모델 순서를 확인하세요).' }, { status: 400 });
  const cloud = await cloudError(model);
  if (cloud) return NextResponse.json({ error: cloud }, { status: 400 });
  // 12-27 D2: 결과에 넣을 이미지 이름·용도(화면이 올린 것) — 이름은 assets 폴더 규칙과 같은 글자만, 최대 8개
  const assets = Array.isArray(body.assets) ? body.assets.slice(0, 8).map((x) => ({ name: String((x as { name?: unknown })?.name ?? ''), role: String((x as { role?: unknown })?.role ?? '').slice(0, 20) }))
    .filter((x) => /^[a-z0-9][a-z0-9_-]{0,40}\.(png|jpg|webp)$/.test(x.name)).map((x) => ({ ...x, role: x.role.replace(/[^\p{L}\p{N} ·_-]/gu, '') || '이미지' })) : [];
  const job = testJobs.start({ by: me, model: model.slice('ollama/'.length), task, cls: '', kind: 'plan', planKind: kind, multiPage: multi, planAssets: assets, planPreset: presetById(typeof body.designPreset === 'string' ? body.designPreset : null)?.id });
  if (typeof job === 'string') return NextResponse.json({ error: job }, { status: 409 });
  return NextResponse.json({ job }, { status: 202 });
}
