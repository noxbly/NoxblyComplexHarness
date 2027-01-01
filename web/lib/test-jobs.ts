/**
 * java 모드 2단계(2026-12-25): JUnit 테스트 자동 생성 작업 — "생성 → 사람이 확인·수정 → 실행" 의 첫 단계.
 * 코딩 모델에 작업 지시를 주고 <클래스>Test.java 를 받음. 테스트가 정답 기준이므로 실행 전에 사람이 확인하게 하고,
 * 실행 중에는 모델에게 읽기 전용으로만 줌(harness.py --test-file → aider --read).
 * 보관: RUNS_DIR/tests/<id>/job.json — 디자인 추출 작업과 같은 방식(화면을 떠나도 계속, 한 번에 하나).
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { RUNS_DIR, VIZ_ROOT } from './config';
import { presetById } from './design-presets';
import { unloadOthers } from './ollama-mem';
import { ollamaJson } from './ollama-http';
import { runs } from './runs';

export interface TestJob {
  id: string;
  by: string;
  model: string;
  cls: string;
  /** 'junit'(java) 또는 'spa'(Playwright 동작 테스트, 12-26) */
  kind?: 'junit' | 'spa' | 'plan';
  /** 계획 단계(12-26): 만들 것 이름(웹 페이지·여러 페이지 사이트·SPA·Java) */
  planKind?: string;
  /** 12-27 D2: 결과에 넣을 이미지(이름·용도) — 명세가 그 이미지를 어디에 쓸지 정하게 */
  planAssets?: { name: string; role: string }[];
  /** 12-27 D4: 디자인 프리셋 id — 명세의 '## 디자인' 절이 이 값을 따르게 */
  planPreset?: string;
  multiPage?: boolean;
  spaFramework?: string | null;
  state: 'running' | 'done' | 'error' | 'canceled';
  startedAt: string;
  endedAt?: string;
  sec?: number;
  code?: string;
  error?: string;
}

export const TEST_JOB_RE = /^t-\d{8}-\d{6}-[a-z0-9]{4}$/;
const TEST_DIR = path.join(RUNS_DIR, 'tests');
const jobDir = (id: string) => path.join(TEST_DIR, id);
const TIMEOUT_SEC = 900;

function newId() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `t-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${crypto.randomBytes(2).toString('hex')}`;
}

const SPA_NAME: Record<string, string> = { react: 'React', vue: 'Vue.js', next: 'Next.js', html: '웹 페이지(HTML·JS)', viz: '시각화 웹 페이지(HTML·JS)' };

/** SPA 동작 테스트 프롬프트 (12-26 SPA 2단계) */
export function spaTestPrompt(task: string, fw: string): string {
  let tpl = '';
  try { tpl = fs.readFileSync(path.join(VIZ_ROOT, 'prompts', 'spa-test.txt'), 'utf8'); } catch { tpl = "아래 요청의 {fw} 앱을 확인하는 test('이름', async ({ page, assert }) => {}) 형식 동작 테스트를 ```js 블록 하나로 써줘.\n[요청]\n{task}"; }
  return tpl.split('{fw}').join(SPA_NAME[fw] ?? fw).replace('{task}', () => task);
}

/** 모델 답에서 SPA 동작 테스트만: 첫 ```js 블록(없으면 전체), test( 가 있어야 함 */
export function extractSpaTest(text: string): string | null {
  const m = text.match(/```(?:js|javascript|ts)?\s*\n([\s\S]*?)```/);
  const code = (m ? m[1] : text).trim();
  return /(^|\n)\s*test\s*\(/.test(code) ? code + '\n' : null;
}

/** SPA 동작 테스트 검사 — 문제 없으면 null (실행 때 spa-test.js 가 낱말·대괄호를 한 번 더 검사) */
export function checkSpaTestCode(code: string): string | null {
  if (code.length > 30000) return '동작 테스트는 30000자 이하여야 합니다.';
  if (!/(^|\n)\s*test\s*\(/.test(code)) return "동작 테스트에 test('이름', async ({ page, assert }) => { … }) 가 하나 이상 있어야 합니다.";
  const bare = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').replace(/`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, '""');
  const bad = bare.match(/\b(require|process|import|eval|Function|constructor|globalThis|__proto__|prototype|child_process|module|exports|Buffer)\b/);
  if (bad) return `동작 테스트에 쓸 수 없는 낱말이 있습니다: ${bad[1]} (page·assert 만 쓰세요)`;
  return null;
}

/**
 * 12-27 D1: 화면이 있는 종류(Java 콘솔 제외)는 명세에 '## 디자인'·'## 내용' 절을 더함 — 짧은 지시("커피숍 메뉴판")에
 * 작은 모델이 가장 평범한 답(카드 3개·이름·가격)을 내던 것. 디자인 절은 따옴표를 쓰지 않게 해 결과 문구 대조(plan_phrases)에서 빠지고,
 * 내용 절의 "따옴표 문구"(상호·분류·항목 이름)는 결과에 들어갔는지 대조된다. assets: D2 결과에 넣을 이미지(이름·용도)
 */
export const PLAN_DESIGN = `
## 디자인
- 분위기·콘셉트 한 줄 (예: 밝은 해변 카페, 반투명 유리 카드)
- 배경: 단색·그라데이션 색(#RRGGBB)·사진 중 무엇을 어떻게{assetHint}
- 면(카드·패널) 모양: 색·투명도·흐림·테두리·모서리·그림자
- 글꼴·글자: 제목 크기·굵기·자간·대문자 여부, 본문 크기, 글자색과 배경 대비
- 주요 색 3~4개(#RRGGBB)와 쓰는 곳, 간격·최대 폭
## 내용
- 화면에 실제로 들어갈 내용 — 제목·부제, 분류와 항목(이름·가격·설명 등), 맺음 문구를 따옴표로 정확히`;
const PLAN_DESIGN_RULES = `
- 요청이 짧아 내용이 정해져 있지 않으면 요청의 주제·분위기에 맞는 그럴듯한 예시 내용(상호·분류 3개 안팎·항목 2~4개씩 등)을 지어 '## 내용'에 써. 요청에 적힌 내용·분위기가 있으면 그것이 먼저야.
- '## 디자인' 절에는 따옴표를 쓰지 마(글꼴 이름도 따옴표 없이). 색은 #RRGGBB 로.
- 없는 이미지 파일·외부 이미지 주소는 쓰지 마. 사진이 필요하면 CSS 그라데이션·도형으로 대신해.{assetRule}
- 글자는 배경과 충분히 대비되게(본문 4.5:1 이상) — 사진·반투명 면 위의 흰 글자는 그림자나 어두운 덧칠을 함께.`;

/** 계획 단계 프롬프트 (12-26) — prompts/plan.txt */
export function planPrompt(task: string, kind: string, multiPage: boolean, opts: { design?: boolean; assets?: { name: string; role: string }[]; preset?: string } = {}): string {
  let tpl = '';
  try { tpl = fs.readFileSync(path.join(VIZ_ROOT, 'prompts', 'plan.txt'), 'utf8'); } catch { tpl = '아래 요청을 작은 코딩 모델이 그대로 만들 수 있게 15~30줄 명세로 정리해. 만들 것: {kind}\n[요청]\n{task}{pages}{design}'; }
  const pages = multiPage ? '\n- 여러 페이지 사이트: 페이지 목록(파일 이름 index.html·about.html 처럼)과 페이지마다 들어갈 내용, 모든 페이지에 같은 메뉴' : '';
  const design = opts.design !== false && !/Java/.test(kind);
  const assets = (opts.assets ?? []).filter((x) => x.name);
  const list = assets.map((x) => `${x.name}(${x.role})`).join(', ');
  const assetHint = assets.length ? ` — 올린 이미지 ${list} 를 어디에 쓸지 파일 이름으로` : '';
  const p = presetById(opts.preset);
  const presetRule = p ? `\n- '${p.name}' 디자인 프리셋을 골랐어 — '## 디자인' 절은 아래 값을 따라 써(색은 그대로):\n${p.text.split('\n').map((l) => '  ' + l).join('\n')}` : '';
  const assetRule = assets.length ? `\n- 올린 이미지(${list})는 assets/파일이름 경로로 쓸 수 있어 — 용도대로 써.` : '';
  return tpl.split('{kind}').join(kind)
    .replace('{pages}', () => pages)
    .replace('{design}', () => (design ? PLAN_DESIGN.replace('{assetHint}', assetHint) : ''))
    .replace('{designLines}', () => (design ? '(디자인·내용 절 포함 25~40줄)' : ''))
    .replace('{designRules}', () => (design ? PLAN_DESIGN_RULES.replace('{assetRule}', assetRule) + presetRule : ''))
    .replace('{task}', () => task);
}

/** 모델 답에서 명세만 — 코드 블록 표시 제거, 4000자까지 */
export function extractPlan(text: string): string | null {
  const t = text.replace(/^```[a-z]*\s*\n?/gim, '').replace(/```\s*$/gm, '').trim();
  return t.length >= 20 ? t.slice(0, 4000) : null;
}

export function testPrompt(task: string, cls: string): string {
  let tpl = '';
  try { tpl = fs.readFileSync(path.join(VIZ_ROOT, 'prompts', 'java-test.txt'), 'utf8'); } catch { tpl = '아래 요청의 Java 프로그램 {cls}.java 를 검사하는 JUnit 5 테스트 클래스 {cls}Test 를 ```java 블록 하나로 써줘.\n[요청]\n{task}'; }
  return tpl.split('{cls}').join(cls).replace('{task}', () => task);
}

/** 모델 답에서 테스트 코드만: 첫 ```java 블록(없으면 전체), 클래스 이름은 <cls>Test 로 맞춤 */
export function extractTest(text: string, cls: string): string | null {
  const m = text.match(/```(?:java)?\s*\n([\s\S]*?)```/);
  let code = (m ? m[1] : text).trim();
  if (!/@Test\b/.test(code) || !/\bclass\s+\w+/.test(code)) return null;
  code = code.replace(/^\s*package\s+[\w.]+\s*;\s*$/m, '');
  if (!new RegExp(`\\bclass\\s+${cls}Test\\b`).test(code)) code = code.replace(/\b((?:public\s+)?(?:final\s+)?class\s+)\w+/, `$1${cls}Test`);
  return code.trim() + '\n';
}

/** 실행 양식에서 받은 테스트 코드 검사 — 문제 없으면 null */
export function checkTestCode(code: string, target: string): string | null {
  const cls = target.replace(/\.java$/, '');
  if (code.length > 30000) return 'JUnit 테스트는 30000자 이하여야 합니다.';
  if (!new RegExp(`\\bclass\\s+${cls}Test\\b`).test(code)) return `JUnit 테스트의 클래스 이름은 ${cls}Test 여야 합니다 (대상 파일 ${target} 기준).`;
  if (!/@Test\b/.test(code)) return 'JUnit 테스트에 @Test 메서드가 하나 이상 있어야 합니다.';
  if (/^\s*package\s+/m.test(code)) return 'JUnit 테스트에 package 선언을 넣지 마세요.';
  return null;
}

class TestJobs {
  private running: { id: string; ctrl: AbortController } | null = null;

  get(id: string): TestJob | null {
    if (!TEST_JOB_RE.test(id)) return null;
    try { return JSON.parse(fs.readFileSync(path.join(jobDir(id), 'job.json'), 'utf8')); } catch { return null; }
  }

  private save(j: TestJob) {
    fs.writeFileSync(path.join(jobDir(j.id), 'job.json'), JSON.stringify(j, null, 2), 'utf8');
  }

  start(input: { by: string; model: string; task: string; cls: string; kind?: 'junit' | 'spa' | 'plan'; spaFramework?: string | null; planKind?: string; multiPage?: boolean; planAssets?: { name: string; role: string }[]; planPreset?: string }): TestJob | string {
    if (this.running) return input.kind === 'plan' ? '다른 명세·테스트 생성이 진행 중입니다. 끝난 뒤에 다시 하세요.' : '다른 테스트 생성이 진행 중입니다. 끝난 뒤에 다시 하세요.';
    const id = newId();
    fs.mkdirSync(jobDir(id), { recursive: true });
    const job: TestJob = { id, by: input.by, model: input.model, cls: input.cls, kind: input.kind ?? 'junit', spaFramework: input.spaFramework ?? null, planKind: input.planKind, planAssets: input.planAssets?.length ? input.planAssets : undefined, planPreset: input.planPreset || undefined, multiPage: !!input.multiPage, state: 'running', startedAt: new Date().toISOString() };
    this.save(job);
    const ctrl = new AbortController();
    this.running = { id, ctrl };
    void this.run(job, input.task, ctrl);
    return job;
  }

  cancel(id: string): boolean {
    if (this.running?.id !== id) return false;
    this.running.ctrl.abort();
    return true;
  }

  private async run(job: TestJob, task: string, ctrl: AbortController) {
    const t0 = Date.now();
    const timer = setTimeout(() => ctrl.abort(new Error('timeout')), TIMEOUT_SEC * 1000);
    try {
      // 실행이 없으면 다른 모델(비전 등)을 내려 메모리 확보 — 12-25 bad_alloc 대응과 같은 방식
      if (!runs.busy()) await unloadOthers(job.model);
      // 곧 같은 모델로 실행할 가능성이 높아 keep_alive 는 기본값(5분) 그대로.
      // 01-01: 내장 fetch 는 머리글을 300초까지만 기다려(stream:false 는 답이 끝나야 머리글) CPU 에서 긴 명세가 끊겼음 → node:http
      const j = await ollamaJson<{ response?: string }>('/api/generate', {
        model: job.model, options: { temperature: 0.2 },
        prompt: job.kind === 'plan' ? planPrompt(task, job.planKind ?? '웹 페이지', !!job.multiPage, { assets: job.planAssets, preset: job.planPreset }) : job.kind === 'spa' ? spaTestPrompt(task, job.spaFramework ?? 'react') : testPrompt(task, job.cls),
      }, ctrl.signal);
      const code = job.kind === 'plan' ? extractPlan(String(j.response ?? '')) : job.kind === 'spa' ? extractSpaTest(String(j.response ?? '')) : extractTest(String(j.response ?? ''), job.cls);
      if (!code) throw new Error(job.kind === 'plan' ? '모델 답에서 명세를 찾지 못했습니다. 다시 만들어 보거나 직접 쓰세요.' : job.kind === 'spa'
        ? "모델 답에서 동작 테스트(test('…', async ({ page, assert }) => …))를 찾지 못했습니다. 다시 만들어 보거나 직접 작성하세요."
        : '모델 답에서 JUnit 테스트(@Test 가 있는 클래스)를 찾지 못했습니다. 다시 만들어 보거나 직접 작성하세요.');
      job.code = code;
      job.state = 'done';
    } catch (e) {
      const reason = (ctrl.signal.reason as Error | undefined)?.message;
      if (reason === 'timeout') { job.state = 'error'; job.error = `시간 초과 (${TIMEOUT_SEC}초)`; }
      else if (ctrl.signal.aborted) job.state = 'canceled';
      else { job.state = 'error'; job.error = (e as Error).message; }
    } finally {
      clearTimeout(timer);
      job.sec = Math.round((Date.now() - t0) / 1000);
      job.endedAt = new Date().toISOString();
      this.running = null;
      this.save(job);
    }
  }
}

const g = globalThis as unknown as { __vizTests?: TestJobs };
export const testJobs: TestJobs = (g.__vizTests ??= new TestJobs());
if (Object.getPrototypeOf(testJobs) !== TestJobs.prototype) Object.setPrototypeOf(testJobs, TestJobs.prototype);
