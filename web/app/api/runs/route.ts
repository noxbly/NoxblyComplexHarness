import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { cloudError } from '@/lib/ollama-http';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { LIMITS, VIZ_ROOT } from '@/lib/config';
import { DESIGN_ID_RE, designInput } from '@/lib/design-jobs';
import { checkModeTarget, parseJavaTest, parseSpaFramework, parseTemperature } from '@/lib/run-input';
import { parseAssets } from '@/lib/run-assets';
import { presetById } from '@/lib/design-presets';
import { runOpenable, runVisible, viewer } from '@/lib/run-access';
import { CreateInput, ID_RE, listSources, runs } from '@/lib/runs';
import type { RunMode } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MODEL_RE = /^[A-Za-z0-9_.:/\-]{1,120}$/;
const MAX_LADDER = 10;
const IMAGE_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/** 12-28: 관리자별로 자기 실행만, 실행한 사람이 없는 기록은 전체 관리자만(lib/run-access.ts) */
export async function GET(req: NextRequest) {
  const v = await viewer(req);
  if (!v) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  return NextResponse.json({ runs: await runs.listFor((m) => runVisible(m, v)), sources: listSources() });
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
  const maxIters = Number(str('maxIters') || 4);
  if (!Number.isInteger(maxIters) || maxIters < 1 || maxIters > LIMITS.maxIters) return bad(`검증 횟수는 1~${LIMITS.maxIters} 입니다.`);
  const ef = str('editFormat');
  if (ef && !['whole', 'diff', 'udiff'].includes(ef)) return bad('편집 형식은 whole·diff·udiff 중 하나입니다.');
  const at = str('aiderTimeout');
  const aiderTimeout = at ? Number(at) : null;
  if (aiderTimeout !== null && (!Number.isInteger(aiderTimeout) || aiderTimeout < 30 || aiderTimeout > 7200)) return bad('aider 제한 시간은 30~7200초입니다.');

  const vt = str('visionTimeout');
  const visionTimeout = vt ? Number(vt) : null;
  if (visionTimeout !== null && (!Number.isInteger(visionTimeout) || visionTimeout < 60 || visionTimeout > 7200)) return bad('비전 모델 제한 시간은 60~7200초입니다.');

  const temperature = parseTemperature(str('temperature'));
  if (temperature === 'bad') return bad('temperature 는 0~2 사이 숫자여야 합니다.');

  const ladder = str('ladder').split(',').map((s) => s.trim()).filter(Boolean);
  if (ladder.length > MAX_LADDER || ladder.some((m) => !MODEL_RE.test(m))) return bad(`모델 순서는 ${MAX_LADDER}개까지, 이름은 영문·숫자·_.:/- 만 됩니다.`);
  for (const m of ladder) { const c = m.startsWith('ollama') ? await cloudError(m) : null; if (c) return bad(`${m}: ${c}`); }

  const rerunOfRaw = str('rerunOf');
  let rerunOf = rerunOfRaw && ID_RE.test(rerunOfRaw) ? rerunOfRaw : null;
  // 12-28: 볼 수 없는 실행은 다시 실행의 원본으로 못 씀
  if (rerunOf) {
    const v = await viewer(req);
    const src = await runs.getAny(rerunOf);
    if (!v || !src || !runOpenable(src, v)) rerunOf = null;
  }
  const reuseInitial = str('reuseInitial') === 'on';
  const reuseImage = str('reuseImage') === 'on';
  const rr = rerunOf ? runs.rerunInput(rerunOf) : null;
  if (reuseInitial && rerunOf && !rr) return bad('원래 실행을 찾을 수 없어 시작 파일을 다시 쓸 수 없습니다.');

  let source: string | null = null;
  let sourcePath: string | null = null;
  if (reuseInitial && rr) {
    source = rr.source;
    sourcePath = rr.sourcePath;
  } else {
    const s = str('source');
    if (s) {
      if (!listSources().includes(s)) return bad('시작 파일을 찾을 수 없습니다.');
      source = s;
      sourcePath = path.join(VIZ_ROOT, s);
    }
  }

  const spaFramework = parseSpaFramework(mode, str('spaFramework'));
  if (spaFramework === 'bad') return bad('SPA 프레임워크는 react·vue·next 중 하나입니다.');
  const modeErr = checkModeTarget(mode, target, source, spaFramework);
  // 계획 단계(12-26): usePlan=on 이면 확인한 명세(최대 4000자)를 붙여 만듦
  const planRaw = str('usePlan') === 'on' ? String(fd.get('planText') ?? '').replace(/\r\n/g, '\n').trim() : '';
  if (planRaw.length > 4000) return bad('명세는 4000자 이하여야 합니다.');
  if (str('usePlan') === 'on' && !planRaw) return bad('명세를 만들거나 직접 써 넣으세요 (명세 없이 하려면 "만들기 전에 명세 정리" 체크를 끄세요).');
  if (modeErr) return bad(modeErr);
  // JUnit 테스트는 줄바꿈·공백을 그대로 받아야 하므로 trim 하지 않음
  const javaTest = parseJavaTest(mode, target, (k) => (k === 'javaTest' ? String(fd.get(k) ?? '') : str(k)));
  if (typeof javaTest === 'string') return bad(javaTest);

  let image: CreateInput['image'] = null;
  const file = fd.get('image');
  if (file instanceof File && file.size > 0) {
    const ext = IMAGE_EXT[file.type];
    if (!ext) return bad('참고 이미지는 PNG·JPG·WEBP 만 됩니다.');
    if (file.size > LIMITS.imageMaxBytes) return bad(`참고 이미지는 ${Math.round(LIMITS.imageMaxBytes / 1024 / 1024)}MB 이하여야 합니다.`);
    image = { buf: Buffer.from(await file.arrayBuffer()), ext };
  } else if (reuseImage && rr?.image) {
    image = rr.image;
  }

  // 참고 디자인 (12-25 디자인 참고 수정 3-5): 고급 설정에서 추출·확인한 값, 또는 다시 실행 때 원래 실행의 값
  const designText = str('designText');
  if (designText.length > 4000) return bad('디자인 값은 4000자 이하여야 합니다.');
  const designJobId = str('designJobId');
  const design = designText
    ? designInput(designText, DESIGN_ID_RE.test(designJobId) ? designJobId : null)
    : str('reuseDesign') === 'on' && rr?.design ? rr.design : null;
  // 12-27 D4: 디자인 프리셋 — 참고 디자인이 없을 때만 (참고 디자인이 먼저)
  const preset = presetById(str('designPreset'));
  const designFinal = design ?? (preset ? { text: preset.text, preset: preset.id, image: null, jobId: null, source: null } : null);

  // 12-27 D2: 결과에 넣을 이미지 (html·시각화만) — 파일 assets(여러 개) + assetRoles(JSON 배열, 같은 순서). 안 올렸으면 다시 실행은 원래 이미지
  let assets: CreateInput['assets'] = null;
  const assetFiles = fd.getAll('assets').filter((f): f is File => f instanceof File && f.size > 0);
  if (assetFiles.length && mode !== 'html' && mode !== 'viz') return bad('결과에 넣을 이미지는 웹 페이지·시각화에서만 쓸 수 있습니다.');
  if (assetFiles.length) {
    let roles: unknown[] = [];
    try { const r = JSON.parse(str('assetRoles') || '[]'); roles = Array.isArray(r) ? r : []; } catch { roles = []; }
    const parsed = parseAssets(await Promise.all(assetFiles.map(async (f) => ({ name: f.name, type: f.type, buf: Buffer.from(await f.arrayBuffer()) }))), roles);
    if (typeof parsed === 'string') return bad(parsed);
    assets = parsed;
  } else if (rr?.assets?.length && str('reuseAssets') !== 'off') {
    assets = rr.assets;
  }

  const m = runs.create({
    task, target, mode, assets, ladder, maxIters, dryRun: str('dryRun') === 'on',
    editFormat: (ef || null) as 'whole' | 'diff' | 'udiff' | null, aiderTimeout, visionTimeout, temperature, javaTest,
    // java 모드는 참고 이미지·디자인을 쓰지 않음 (화면 결과물이 아니므로)
    createdBy: me, spaFramework, spaMulti: mode === 'spa' && str('spaMulti') === 'on', multiPage: mode === 'html' && str('multiPage') === 'on', noQuality: str('qualityShown') === '1' && str('quality') !== 'on', plan: planRaw || null,
    // java 모드는 참고 이미지·디자인을 쓰지 않음 (화면이 없으므로). SPA 는 12-26 3단계부터 씀
    source, sourcePath, image: mode === 'java' ? null : image, rerunOf, design: mode === 'java' ? null : designFinal,
    // 이어서 수정한 실행을 시작 파일 그대로 다시 돌리면 수정 모드·지시 이력도 이어 감
    ...(reuseInitial && rr?.continueOf ? { continueOf: rr.continueOf, editRound: rr.editRound, context: rr.context } : {}),
  });
  return NextResponse.json({ id: m.id }, { status: 201 });
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}
