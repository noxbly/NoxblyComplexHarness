import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { cloudError } from '@/lib/ollama-http';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { createBatch, listBatches } from '@/lib/batches';
import { LIMITS, VIZ_ROOT } from '@/lib/config';
import { checkModeTarget, parseJavaTest, parseSpaFramework, parseTemperatures } from '@/lib/run-input';
import { listSources } from '@/lib/runs';
import type { RunMode } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MODEL_RE = /^[A-Za-z0-9_.:/\-]{1,120}$/;
const MAX_MODELS = 6, MAX_REPEATS = 5, MAX_CELLS = 20;

export async function GET() {
  return NextResponse.json({ batches: await listBatches() });
}

export async function POST(req: NextRequest) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  let fd: FormData;
  try {
    fd = await req.formData();
  } catch {
    return bad('요청 형식이 올바르지 않습니다.');
  }
  const str = (k: string) => String(fd.get(k) ?? '').trim();

  const task = str('task');
  if (!task) return bad('작업 지시를 입력하세요.');
  if (task.length > LIMITS.taskMax) return bad(`작업 지시는 ${LIMITS.taskMax}자 이하로 입력하세요.`);
  const target = str('target');
  const mode = str('mode') as RunMode;
  const maxIters = Number(str('maxIters') || 3);
  if (!Number.isInteger(maxIters) || maxIters < 1 || maxIters > LIMITS.maxIters) return bad(`검증 횟수는 1~${LIMITS.maxIters} 입니다.`);
  const ef = str('editFormat');
  if (ef && !['whole', 'diff', 'udiff'].includes(ef)) return bad('편집 형식은 whole·diff·udiff 중 하나입니다.');
  const at = str('aiderTimeout');
  const aiderTimeout = at ? Number(at) : null;
  if (aiderTimeout !== null && (!Number.isInteger(aiderTimeout) || aiderTimeout < 30 || aiderTimeout > 7200)) return bad('aider 제한 시간은 30~7200초입니다.');

  // 모델: 체크박스(models 여러 개) + 직접 입력(쉼표) 합쳐서 중복 제거
  const models = [...new Set([...fd.getAll('models').map(String), ...str('modelsExtra').split(',')].map((s) => s.trim()).filter(Boolean))];
  if (models.length < 1) return bad('비교할 모델을 1개 이상 고르세요.');
  if (models.length > MAX_MODELS || models.some((m) => !MODEL_RE.test(m))) return bad(`모델은 ${MAX_MODELS}개까지, 이름은 영문·숫자·_.:/- 만 됩니다.`);
  for (const m of models) { const c = m.startsWith('ollama') ? await cloudError(m) : null; if (c) return bad(`${m}: ${c}`); }
  const repeats = Number(str('repeats') || 1);
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > MAX_REPEATS) return bad(`반복은 1~${MAX_REPEATS}회입니다.`);
  if (models.length * repeats > MAX_CELLS) return bad(`모델 수 × 반복은 ${MAX_CELLS}회 이하여야 합니다 (지금 ${models.length * repeats}회).`);
  const order = str('order') === 'interleaved' ? 'interleaved' : 'grouped';

  const temperatures = parseTemperatures(str('temperatures'), repeats);
  if (typeof temperatures === 'string') return bad(temperatures);

  const source = str('source') || null;
  if (source && !listSources().includes(source)) return bad('시작 파일을 찾을 수 없습니다.');
  const spaFramework = parseSpaFramework(mode, str('spaFramework'));
  if (spaFramework === 'bad') return bad('SPA 프레임워크는 react·vue·next 중 하나입니다.');
  const modeErr = checkModeTarget(mode, target, source, spaFramework);
  // 계획 단계(12-26): usePlan=on 이면 확인한 명세(최대 4000자)를 붙여 만듦
  const planRaw = str('usePlan') === 'on' ? String(fd.get('planText') ?? '').replace(/\r\n/g, '\n').trim() : '';
  if (planRaw.length > 4000) return bad('명세는 4000자 이하여야 합니다.');
  if (str('usePlan') === 'on' && !planRaw) return bad('명세를 만들거나 직접 써 넣으세요 (명세 없이 하려면 "만들기 전에 명세 정리" 체크를 끄세요).');
  if (modeErr) return bad(modeErr);
  const javaTest = parseJavaTest(mode, target, (k) => (k === 'javaTest' ? String(fd.get(k) ?? '') : str(k)));
  if (typeof javaTest === 'string') return bad(javaTest);

  const b = createBatch({
    task, target, mode, maxIters, editFormat: (ef || null) as 'whole' | 'diff' | 'udiff' | null, aiderTimeout,
    source, sourcePath: source ? path.join(VIZ_ROOT, source) : null, dryRun: str('dryRun') === 'on',
    models, repeats, order, temperatures, javaTest, createdBy: me, spaFramework, spaMulti: mode === 'spa' && str('spaMulti') === 'on', multiPage: mode === 'html' && str('multiPage') === 'on', noQuality: str('qualityShown') === '1' && str('quality') !== 'on', plan: planRaw || null,
  });
  return NextResponse.json({ id: b.id }, { status: 201 });
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}
