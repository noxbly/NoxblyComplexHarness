import { NextRequest, NextResponse } from 'next/server';
import { cloudError } from '@/lib/ollama-http';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { LIMITS } from '@/lib/config';
import { harnessDefaults } from '@/lib/env';
import { testJobs } from '@/lib/test-jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MODEL_RE = /^[A-Za-z0-9_.:/\-]{1,120}$/;

/**
 * java 모드 JUnit 테스트 자동 생성 시작 (12-25 java 2단계) — 로그인한 관리자 누구나.
 * 본문 JSON { task, target(클래스이름.java), model?("ollama/…", 없으면 하네스 기본 순서의 첫 Ollama 모델) }.
 * 한 번에 하나(다른 생성 중이면 409). 결과는 GET /api/tests/<id>.
 */
export async function POST(req: NextRequest) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  let body: { task?: unknown; target?: unknown; model?: unknown; mode?: unknown; spaFramework?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  const task = typeof body.task === 'string' ? body.task.trim() : '';
  if (!task) return NextResponse.json({ error: '작업 지시를 먼저 입력하세요.' }, { status: 400 });
  if (task.length > LIMITS.taskMax) return NextResponse.json({ error: `작업 지시는 ${LIMITS.taskMax}자 이하로 입력하세요.` }, { status: 400 });
  const target = typeof body.target === 'string' ? body.target.trim() : '';
  // SPA 동작 테스트 (12-26): mode='spa' + spaFramework
  // 웹 페이지·시각화도 같은 동작 테스트 (12-26) — 프롬프트의 앱 이름만 다름
  const spa = body.mode === 'spa' || body.mode === 'html' || body.mode === 'viz';
  const fw = body.mode === 'html' || body.mode === 'viz' ? body.mode
    : typeof body.spaFramework === 'string' && ['react', 'vue', 'next'].includes(body.spaFramework) ? body.spaFramework : null;
  if (spa && !fw) return NextResponse.json({ error: 'SPA 프레임워크(react·vue·next)를 고르세요.' }, { status: 400 });
  const m = spa ? [target, 'App'] : target.match(/^([A-Za-z_][A-Za-z0-9_]{0,60})\.java$/);
  if (!m) return NextResponse.json({ error: '대상 파일은 클래스이름.java 여야 합니다 (예: Main.java).' }, { status: 400 });
  let model = typeof body.model === 'string' ? body.model.trim() : '';
  if (!model.startsWith('ollama/') || !MODEL_RE.test(model)) model = harnessDefaults().ladder.find((x) => x.startsWith('ollama/')) ?? '';
  if (!model) return NextResponse.json({ error: '테스트를 만들 Ollama 모델이 없습니다 (모델 순서를 확인하세요).' }, { status: 400 });
  const cloud = await cloudError(model);
  if (cloud) return NextResponse.json({ error: cloud }, { status: 400 });
  const job = testJobs.start({ by: me, model: model.slice('ollama/'.length), task, cls: m[1], kind: spa ? 'spa' : 'junit', spaFramework: fw });
  if (typeof job === 'string') return NextResponse.json({ error: job }, { status: 409 });
  return NextResponse.json({ job }, { status: 202 });
}
