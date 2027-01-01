/**
 * 코드 어시스턴트 ① 묻기 (2026-12-31) — 기존 프로젝트를 올려(또는 마이그레이션 진단의 결과를 골라) 질문하면
 * 관련 파일을 골라 로컬 Ollama 모델이 답한다. 코드는 실행하지 않음(읽기 전용). ② 고치기는 다음 단계.
 *
 * 보관: <VIZ_ROOT>/assist/<id>/ (git 제외)
 *   meta.json            프로젝트 정보·상태(preparing → ready | failed)
 *   source.<ext>         올린 압축(마이그레이션에서 가져온 경우 그 결과 압축의 사본)
 *   tree/ · index.json   assist-extract.py 가 푼 소스 파일과 목록
 *   chats/<chatId>.json  대화(질문·답·참고한 파일·모델·걸린 시간) — DB 가 있으면 사본도 저장해 다른 PC 에서 봄(lib/assist-share.ts)
 * 고객 소스일 수 있으므로 마이그레이션과 같이 전체 관리자만(lib/assist-access.ts).
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { PYTHON, VIZ_ROOT } from './config';
import { newId } from './runs';
import { projectCard, ProjectCard } from './assist-card';
import { forget, learn, Learned, learnedBoost, LearnSource, loadLearned } from './assist-learn';
import { addNote, loadNotes, matchNotes, Note, removeNote, staleFiles } from './assist-notes';
import { approvedMap, loadGlossary } from './assist-glossary';
import { aggregate, classify, ModelStat, QType, Sample } from './assist-models';
import { shareRemoved, shareSaved } from './assist-share';

export const ASSIST_DIR = process.env.HARNESS_ASSIST_DIR || path.join(VIZ_ROOT, 'assist');
export const ASSIST_ID_RE = /^\d{8}-\d{6}-[a-z0-9]{4}$/;
export const CHAT_ID_RE = /^c-[a-z0-9]{10}$/;
export const ASSIST_MAX_BYTES = 200 * 1024 * 1024;
const EXTRACT_TIMEOUT_MS = 5 * 60 * 1000;
/**
 * 질문 하나에 모델에게 줄 소스 글자 수 — 읽을 양(적게·보통·많이). 코드 1토큰≈3.4글자(12-31 실측: 17,600자 → 5,193토큰).
 * CPU 전용 PC 의 7b 는 프롬프트를 초당 약 22토큰 읽어 많이(22,000자)면 답 시작까지 4~5분 — 기본은 적게.
 */
export const CONTEXT_SIZES = { small: 8000, medium: 14000, large: 22000 } as const;
export type ContextSize = keyof typeof CONTEXT_SIZES;
export const CONTEXT_CHARS = CONTEXT_SIZES.large;
export const NUM_CTX = 8192;
export const MAX_PICK = 8;
/** 자동으로 더 고를 때 합계(읽을 양별) — 작은 모델은 파일이 적을수록 덜 헷갈리고, 파일당 글자도 넉넉해짐 */
export const AUTO_TOTAL = { small: 3, medium: 5, large: 6 } as const;
export const QUESTION_MAX = 4000;

export interface AssistMeta {
  id: string;
  name: string;
  origin: { kind: 'upload' } | { kind: 'migration'; migrationId: string; source: string };
  size: number;
  ext: string;
  createdBy: string;
  createdAt: string;
  status: 'preparing' | 'ready' | 'failed';
  error?: string;
  files?: number;
  bytes?: number;
  truncated?: boolean;
  skipped?: Record<string, number>;
}
export interface AssistFile { path: string; size: number; lines: number }
export interface ChatMsg {
  role: 'user' | 'assistant';
  content: string;
  at: string;
  /** 지속 교정 A ②: 근거 인용 확인 결과 — true 확인됨, false 확인 안 됨(지어낸 답일 수 있음), 없으면 확인 안 함 */
  verified?: boolean;
  evidence?: { path: string; line: number | null; text: string; ok: boolean }[];
  /** 지속 교정 A ①: 이 답에 넣은 확인된 사실(정정 메모) id · 이 답을 고친 정정 메모 id */
  notes?: string[];
  corrected?: string;
  /** ② 고치기 작업 id — 이 메시지는 고치기 결과 카드로 보임(lib/assist-edits.ts) */
  edit?: string;
  /** 자체 보강 ①: 모델이 더 읽기를 요청해(또는 모른다며 파일을 말해) 그 파일을 넣고 다시 답한 기록 */
  retried?: { files: string[]; how: 'request' | 'cant' | 'auto' | 'verify' }[];
  /** C ⑤ '🤖 자동' 으로 고른 모델 — 질문 종류·이유(best 가장 잘함 / faster 충분히 좋고 더 빠름 / nodata 자료 부족이라 기본 모델)·근거 성적 */
  autoPick?: { type: string; reason: string; rate?: number; n?: number; avgSec?: number };
  /** ⑤ 사람이 남긴 평가 — up 은 답이 근거로 댄 파일을 배움, down 은 읽은 파일을 '도움 안 됨'으로 */
  vote?: 'up' | 'down';
  /** assistant: 참고한 파일(자동으로 고른 것은 auto) */
  files?: { path: string; auto: boolean; clipped?: boolean }[];
  model?: string;
  sec?: number;
  stopped?: boolean;
  error?: string;
}
export interface Chat { id: string; title: string; createdAt: string; updatedAt: string; by: string; messages: ChatMsg[] }
export type ChatSummary = Omit<Chat, 'messages'> & { count: number };

const dirOf = (id: string) => path.join(ASSIST_DIR, id);
const metaPath = (id: string) => path.join(dirOf(id), 'meta.json');
const chatDir = (id: string) => path.join(dirOf(id), 'chats');

function writeJson(p: string, v: unknown) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p + '.tmp', JSON.stringify(v, null, 1));
  fs.renameSync(p + '.tmp', p);
}
function readJson<T>(p: string): T | null {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) as T; } catch { return null; }
}

/** UTF-8 이 아니면 한국 레거시 소스(MS949·EUC-KR)로 읽음 */
export function decodeSource(buf: Buffer): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, ''); } catch { /* 아래 */ }
  try { return new TextDecoder('euc-kr').decode(buf); } catch { return buf.toString('latin1'); }
}

/** 질문에서 찾을 낱말 — 영문 식별자(카멜 표기는 쪼갬)·한글 명사(조사·어미 뗌), 흔한 낱말은 뺌 */
const STOP = new Set(['the', 'and', 'for', 'this', 'that', 'with', 'what', 'how', 'why', 'where', 'does', 'is', 'are', 'in', 'of', 'to', 'a', 'an', 'can', 'you', 'explain', 'code', 'file', 'files',
  '어디', '어디서', '무엇', '무슨', '어떻게', '어떤', '왜', '설명', '알려', '코드', '파일', '부분', '내용', '이것', '그것', '저것', '여기', '거기', '대해', '대해서', '관련', '혹시', '지금', '정도', '방법', '경우', '때문', '하는', '되는', '있는', '없는', '일을', '해야', '보내', '나오', '하나',
  '어느', '몇', '얼마', '언제', '누가', '누구', '어디로', '어디에', '무엇을', '뭐가', '뭔가', '이동', '사용', '처리']);
/** 한국어 개발 용어 → 코드에 쓰이는 영어 낱말 (한국어로 묻고 코드는 영어인 경우가 대부분이라) */
const GLOSSARY: Record<string, string[]> = {
  // 01-01: 'jdk 버전'·'java 버젼' 질문이 pom.xml(<java.version>)을 못 찾던 것 — 빌드 파일에 실제로 쓰이는 낱말로
  버전: ['version'], 버젼: ['version'], 라이브러리: ['dependency', 'dependencies'], 플러그인: ['plugin'],
  포트: ['port', 'server.port'], 서버: ['server'], 프로필: ['profile', 'profiles'], 디비: ['datasource', 'jdbc'], 접속: ['url', 'datasource'],
  자바: ['java'], 스프링부트: ['spring-boot'], 부트: ['spring-boot'], 메이븐: ['maven', 'pom'], 그레이들: ['gradle'], 노드: ['node', 'engines'],
  로그인: ['login', 'signin', 'auth'], 로그아웃: ['logout'], 인증: ['auth', 'authentication'], 권한: ['role', 'permission', 'authority'], 세션: ['session'],
  설정: ['config', 'configuration', 'properties'], 환경설정: ['config', 'settings'], 결제: ['payment', 'pay'], 환불: ['refund'], 구독: ['subscription'],
  회원: ['member', 'user'], 사용자: ['user'], 관리자: ['admin'], 비밀번호: ['password'], 메일: ['mail', 'email'], 이메일: ['email', 'mail'],
  알림: ['notify', 'notification', 'alert'], 스케줄러: ['scheduler', 'scheduled'], 배치: ['batch', 'scheduler'], 데이터베이스: ['database', 'datasource', 'mapper'],
  쿼리: ['query', 'mapper', 'select'], 테이블: ['table'], 화면: ['html', 'view', 'template', 'page'], 컨트롤러: ['controller'], 서비스: ['service'],
  패치노트: ['patch', 'patchnote'], 업로드: ['upload', 'multipart'], 다운로드: ['download'], 오류: ['error', 'exception'], 에러: ['error', 'exception'],
  예외: ['exception'], 로그: ['log', 'logger'], 캐시: ['cache'], 보안: ['security'], 토큰: ['token', 'jwt'], 쿠키: ['cookie'], 검색: ['search'],
  목록: ['list'], 상세: ['detail'], 등록: ['register', 'create', 'insert'], 수정: ['update', 'edit'], 삭제: ['delete', 'remove'], 테스트: ['test'],
  빌드: ['build', 'pom', 'gradle'], 의존성: ['dependency', 'dependencies'], 시작: ['main', 'application'], 주문: ['order'], 상품: ['product'],
  장바구니: ['cart'], 게시판: ['board', 'post'], 댓글: ['comment'], 다국어: ['i18n', 'locale', 'lang'], 번역: ['i18n', 'translate', 'lang'],
  레디스: ['redis'], 웹소켓: ['websocket'], 큐: ['queue'], 필터: ['filter'], 인터셉터: ['interceptor'], 스프링: ['spring'], 암호화: ['encrypt', 'crypto'],
  페이지: ['page', 'html'], 메뉴: ['menu', 'nav'], 요청: ['request'], 응답: ['response'], 엔티티: ['entity'], 매퍼: ['mapper'], 배포: ['deploy'], 정산: ['settlement'],
};
/** 조사·어미 떼기: "설정은" → 설정, "컨트롤러가" → 컨트롤러, "처리하나요" → 처리 */
const KO_TAIL = /(입니까|인가요|하나요|합니까|하는지|되는지|되어|되나요|했나요|해줘|해죠|해주세요|해요|하는|하고|에서는|에서|으로|에게|까지|부터|처럼|이나|이랑|은|는|이|가|을|를|의|에|로|와|과|도|만|요)$/;
const KO_VERBISH = /(나요|까요|해|어|아|죠|줘|다|니|냐|지|게|고|며|면|서|나)$/;
/** 낱말 하나가 더 구체적인 낱말들을 부름 — jdk 는 빌드 파일에서 java.version·release·sourceCompatibility 로 쓰임 */
const EXPAND: Record<string, string[]> = {
  jdk: ['java.version', 'maven.compiler', 'release', 'sourcecompatibility', 'targetcompatibility', 'toolchain', 'languageversion'],
  java: ['java.version', 'maven.compiler'],
  node: ['engines'],
  db: ['datasource', 'jdbc'],
};
/** 실행 설정 질문 — 포트·DB·프로필·접속 정보는 application.yml·properties·.env 에 있음(01-01 평가에서 '서버 포트' 를 못 찾던 것) */
export const CONFIG_Q = /포트|port|\bdb\b|디비|데이터베이스|datasource|접속|연결\s*정보|프로필|profile|환경\s*변수|\burl\b|계정|비밀번호|password/i;
const CONFIG_FILES = /(^|\/)(application(-[\w]+)?\.(ya?ml|properties)|\.env(\.[\w]+)?|config\.(ya?ml|json))$/;
/** 빌드 파일을 꼭 봐야 하는 질문 — 버전·의존성·빌드·플러그인 */
export const BUILD_Q = /버전|버젼|version|jdk|의존성|dependenc|라이브러리|library|빌드|build|플러그인|plugin|메이븐|maven|그레이들|gradle|스프링\s*부트|spring\s*boot|npm|패키지|package/i;
export const BUILD_FILES = /^(?:[^/]+\/)?(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|gradle\.properties|package\.json|\.nvmrc|\.java-version|\.tool-versions)$/;

export function keywords(q: string): string[] {
  const out = new Set<string>();
  const add = (w: string) => { const l = w.toLowerCase(); if (l.length >= 2 && !STOP.has(l)) out.add(l); };
  for (const m of q.match(/[A-Za-z_$][A-Za-z0-9_$.\-/]*|[가-힣]{2,}/g) ?? []) {
    const w = m.replace(/[.\-/]+$/, '');
    if (/^[가-힣]+$/.test(w)) {
      let n = w;
      for (let i = 0; i < 2 && n.length > 2 && KO_TAIL.test(n); i++) n = n.replace(KO_TAIL, '');
      if (n.length < 2 || STOP.has(n) || (n === w && KO_VERBISH.test(n) && !GLOSSARY[n])) continue;
      add(n);
      // 같은 낱말이거나, 3글자 이상 용어로 시작할 때만(로그인 ≠ 로그)
      for (const [ko, en] of Object.entries(GLOSSARY)) if (n === ko || (ko.length >= 3 && n.startsWith(ko))) en.forEach(add);
      // 01-01 B ③ 승인한 용어 자동 사전(사람이 승인한 짝만)
      for (const [ko, en] of Object.entries(approvedMap())) if (n === ko || (ko.length >= 3 && n.startsWith(ko))) en.forEach(add);
      continue;
    }
    add(w);
    // 카멜·파스칼 표기 쪼개기: UserService → user, service
    for (const p of w.split(/(?=[A-Z][a-z])|[_.\-/]/)) if (p.length >= 3) add(p);
  }
  for (const w of [...out]) for (const x of EXPAND[w] ?? []) out.add(x);
  return [...out].slice(0, 30);
}

/** 자동 고르기에서 뺄 파일 — 그림·잠금 파일·압축본·아주 큰 데이터(사람이 고르는 것은 됨) */
const NO_AUTO = /\.(svg|map|lock|min\.js|min\.css|csv|tsv|log)$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i;
interface Doc { path: string; text: string; low: string; lines: number }

/** 이미지를 그리는 중인지(lib/image-jobs.ts 가 등록) */
export const imageBusy = () => !!(globalThis as unknown as { __vizImageBusy?: () => boolean }).__vizImageBusy?.();

class Assist {
  /** 답하는 중인 질문 — text 는 지금까지 받은 답(새로고침해도 이어서 보이게, 01-01) */
  private asking: { key: string; ctrl: AbortController; text: string; startedAt: string; model: string; files: { path: string; auto: boolean; clipped?: boolean }[]; question: string; waitImage?: boolean } | null = null;

  list(): AssistMeta[] {
    if (!fs.existsSync(ASSIST_DIR)) return [];
    return fs.readdirSync(ASSIST_DIR).filter((d) => ASSIST_ID_RE.test(d))
      .map((d) => this.get(d)).filter((m): m is AssistMeta => !!m)
      .sort((a, b) => b.id.localeCompare(a.id));
  }

  get(id: string): AssistMeta | null {
    if (!ASSIST_ID_RE.test(id)) return null;
    const m = readJson<AssistMeta>(metaPath(id));
    // 풀던 중 서버가 다시 시작됐으면 실패로
    if (m && m.status === 'preparing' && !this.preparing.has(id) && Date.now() - new Date(m.createdAt).getTime() > EXTRACT_TIMEOUT_MS) {
      m.status = 'failed'; m.error = '압축을 푸는 중 서버가 다시 시작되었습니다. 지우고 다시 올리세요.';
      writeJson(metaPath(id), m);
    }
    return m;
  }

  private preparing = new Set<string>();

  /** 압축(데이터 또는 이미 있는 파일 경로)으로 새 프로젝트 — 바로 돌려주고 압축 풀기는 뒤에서 */
  create(input: { name: string; ext: string; data?: Buffer; copyFrom?: string; createdBy: string; origin: AssistMeta['origin'] }): AssistMeta {
    const id = newId();
    fs.mkdirSync(dirOf(id), { recursive: true });
    const src = path.join(dirOf(id), `source${input.ext}`);
    if (input.data) fs.writeFileSync(src, input.data); else fs.copyFileSync(input.copyFrom!, src);
    const m: AssistMeta = {
      id, name: input.name.slice(0, 200), origin: input.origin, size: fs.statSync(src).size, ext: input.ext,
      createdBy: input.createdBy, createdAt: new Date().toISOString(), status: 'preparing',
    };
    writeJson(metaPath(id), m);
    this.extract(m, src);
    return m;
  }

  private extract(m: AssistMeta, src: string) {
    this.preparing.add(m.id);
    const child = spawn(PYTHON, [path.join(VIZ_ROOT, 'assist-extract.py'), src, dirOf(m.id)], {
      cwd: VIZ_ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }, windowsHide: true,
    });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill(), EXTRACT_TIMEOUT_MS);
    const finish = (code: number | null, why?: string) => {
      clearTimeout(timer);
      this.preparing.delete(m.id);
      const cur = this.get(m.id);
      if (!cur) return; // 그 사이 지움
      if (code === 0) {
        try {
          const s = JSON.parse(out.trim().split('\n').pop() || '{}');
          Object.assign(cur, { status: 'ready', files: s.files, bytes: s.bytes, skipped: s.skipped, truncated: !!s.truncated });
        } catch { Object.assign(cur, { status: 'failed', error: '압축 풀기 결과를 읽지 못했습니다.' }); }
      } else {
        Object.assign(cur, { status: 'failed', error: why || err.trim().split('\n').pop() || `압축 풀기 실패 (종료 코드 ${code})` });
      }
      writeJson(metaPath(m.id), cur);
    };
    child.on('close', (code) => finish(code));
    child.on('error', (e) => finish(null, `파이썬을 실행하지 못했습니다: ${e.message}`));
  }

  remove(id: string): 'ok' | 'missing' | 'busy' {
    if (!this.get(id)) return 'missing';
    if (this.preparing.has(id) || this.asking?.key.startsWith(id + '/') || this.editing?.key.startsWith(id + '/')) return 'busy';
    const cids = this.chats(id).map((c) => c.id);
    fs.rmSync(dirOf(id), { recursive: true, force: true });
    shareRemoved(id, cids);
    return 'ok';
  }

  files(id: string): AssistFile[] {
    return readJson<{ files: AssistFile[] }>(path.join(dirOf(id), 'index.json'))?.files ?? [];
  }

  /** 목록에 있는 경로만 읽음(경로 조작 차단) */
  readFile(id: string, rel: string): string | null {
    if (!this.files(id).some((f) => f.path === rel)) return null;
    try { return decodeSource(fs.readFileSync(path.join(dirOf(id), 'tree', ...rel.split('/')))); } catch { return null; }
  }

  /** 이름·내용 검색 — 내용은 대소문자 무시, 결과 최대 200줄 */
  search(id: string, q: string): { path: string; line: number; text: string }[] {
    const k = q.toLowerCase();
    const hits: { path: string; line: number; text: string }[] = [];
    for (const d of this.docs(id)) {
      if (!d.low.includes(k)) continue;
      const lines = d.text.split('\n');
      for (let i = 0; i < lines.length && hits.length < 200; i++) {
        if (lines[i].toLowerCase().includes(k)) hits.push({ path: d.path, line: i + 1, text: lines[i].trim().slice(0, 200) });
      }
      if (hits.length >= 200) break;
    }
    return hits;
  }

  /** 소스 전체를 메모리에 — 질문마다 다시 읽지 않게(최근 2개 프로젝트) */
  private docsCache = new Map<string, { at: number; docs: Doc[]; card?: ProjectCard }>();
  /** 프로젝트 요약 카드(01-01 자체 보강 ②) — 소스가 바뀌면(index.json) 다시 만듦 */
  card(id: string): ProjectCard {
    const docs = this.docs(id);
    const c = this.docsCache.get(id);
    if (c?.card) return c.card;
    const card = projectCard(docs);
    if (c) c.card = card;
    return card;
  }
  private docs(id: string): Doc[] {
    const idx = path.join(dirOf(id), 'index.json');
    let at = 0;
    try { at = fs.statSync(idx).mtimeMs; } catch { return []; }
    const c = this.docsCache.get(id);
    if (c && c.at === at) return c.docs;
    const docs: Doc[] = [];
    for (const f of this.files(id)) {
      const text = this.readFile(id, f.path);
      if (text != null) docs.push({ path: f.path, text, low: text.toLowerCase(), lines: f.lines });
    }
    this.docsCache.delete(id);
    this.docsCache.set(id, { at, docs });
    while (this.docsCache.size > 2) this.docsCache.delete(this.docsCache.keys().next().value as string);
    return docs;
  }

  /**
   * 질문에 맞는 파일 고르기(임베딩 없이) — 경로·파일 이름에 낱말이 있으면 크게, 내용은 낱말 드묾(idf) × 나온 횟수(로그).
   * 여러 파일에 흔한 낱말(주석의 한국어 등)은 점수가 작아 큰 파일이 독차지하지 않음. 이미 고른 파일(exclude)은 빼고 최대 n개.
   */
  pick(id: string, question: string, exclude: string[], n: number, opts: { learn?: boolean; mark?: boolean } = {}): string[] {
    const kw = keywords(question);
    let all = this.docs(id).filter((d) => !exclude.includes(d.path) && !NO_AUTO.test(d.path) && d.text.length <= 300_000);
    // 01-01 ⑤ 실패에서 배우기 — 비슷한 질문에서 답이 있던 파일은 먼저, 👎 받은 파일은 뺌
    const boost = opts.learn === false ? new Map<string, number>() : learnedBoost(dirOf(id), kw, new Set(all.map((d) => d.path)), opts.mark !== false);
    const learnedFirst = [...boost].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([f]) => f);
    const down = new Set([...boost].filter(([, v]) => v < 0).map(([f]) => f));
    all = all.filter((d) => !down.has(d.path));
    // 01-01: 버전·의존성·빌드 질문은 맨 위(또는 한 단계 아래) 빌드 파일을 먼저 — 'jdk 버전' 이 pom.xml 을 못 읽어 '확인할 수 없음'으로 답하던 것
    const build = BUILD_Q.test(question) ? all.filter((d) => BUILD_FILES.test(d.path)).sort((a, b) => a.path.split('/').length - b.path.split('/').length).slice(0, 2).map((d) => d.path) : [];
    const conf = CONFIG_Q.test(question) ? all.filter((d) => CONFIG_FILES.test(d.path) && !/\/test\//.test(d.path)).sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.length - b.path.length).slice(0, 1).map((d) => d.path) : [];
    const first = [...new Set([...build, ...conf, ...learnedFirst])].slice(0, n);
    const rest = this.score(all.filter((d) => !first.includes(d.path)), kw).slice(0, Math.max(0, n - first.length));
    const picked = [...first, ...rest];
    // 아무것도 못 고르면 프로젝트 개요(맨 위 README·빌드 파일)라도 — 모델이 빈손으로 '확인할 수 없음'만 답하지 않게
    if (!picked.length) return all.filter((d) => !d.path.includes('/') && (BUILD_FILES.test(d.path) || /^readme/i.test(d.path))).slice(0, n).map((d) => d.path);
    return picked;
  }

  /**
   * 더 읽기 후보(01-01) — 지금 읽지 않은 파일을 질문 점수 순으로. 작은 프로젝트(40개 이하)는 전부(점수 순 뒤에 나머지).
   * 모델에게 "[더 읽을 수 있는 파일]" 로 보여 주고, 모델이 모른다고만 하면 앞에서부터 자동으로 더 읽음
   */
  candidates(id: string, question: string, exclude: string[], n = 20): string[] {
    const all = this.docs(id).filter((d) => !exclude.includes(d.path) && !NO_AUTO.test(d.path));
    const ranked = this.score(all, keywords(question));
    const extra = [...all.filter((d) => BUILD_FILES.test(d.path) || CONFIG_FILES.test(d.path)).map((d) => d.path)];
    const rest = all.length <= 40 ? all.map((d) => d.path) : [];
    return [...new Set([...ranked, ...extra, ...rest])].slice(0, n);
  }

  private score(docs: Doc[], kw: string[]): string[] {
    if (!kw.length) return [];
    const N = docs.length || 1;
    const count = (low: string, w: string) => { let c = 0, i = low.indexOf(w); while (i >= 0 && c < 60) { c++; i = low.indexOf(w, i + w.length); } return c; };
    const tf = docs.map((d) => kw.map((w) => count(d.low, w)));
    const idf = kw.map((_, k) => Math.log((N + 1) / (1 + tf.filter((r) => r[k] > 0).length)));
    // 경로에도 드묾 반영 — 'java' 는 Java 프로젝트의 거의 모든 경로에 있어 경로 점수로 아무 파일이나 고르던 것(01-01)
    const pidf = kw.map((w) => Math.log((N + 1) / (1 + docs.filter((d) => d.path.toLowerCase().includes(w)).length)));
    const scored = docs.map((d, i) => {
      const p = d.path.toLowerCase();
      const base = p.split('/').pop()!.replace(/\.[^.]+$/, '');
      let name = 0, body = 0, hit = 0;
      kw.forEach((w, k) => {
        const wt = 0.2 + pidf[k];
        if (base === w) name += 6 * wt; else if (base.includes(w)) name += 3.5 * wt; else if (p.includes(w)) name += 1.5 * wt;
        if (tf[i][k]) { hit++; body += idf[k] * Math.log2(1 + tf[i][k]); }
      });
      const score = name + (body + (hit >= 2 ? hit * 0.8 : 0)) / (1 + Math.log10(1 + d.lines / 300));
      return { path: d.path, score };
    }).filter((x) => x.score > 0.5);
    return scored.sort((a, b) => b.score - a.score).map((s) => s.path);
  }

  /**
   * 모델에게 줄 파일 묶음(줄 번호 붙임). 직접 고른 파일(mine)에 글자를 먼저 넉넉히, 나머지는 고르게 나눔.
   * 예산보다 긴 파일은 앞부분(선언·import) + 질문 낱말이 나온 줄 앞뒤만 넣고 사이는 "… (n~m줄 생략)" — clipped 표시.
   */
  context(id: string, paths: string[], question = '', mine: string[] = [], budget: number = CONTEXT_CHARS): { text: string; used: { path: string; clipped: boolean }[] } {
    const kw = keywords(question);
    const docs = new Map(this.docs(id).map((d) => [d.path, d]));
    const list = paths.map((p) => docs.get(p)).filter((d): d is Doc => !!d);
    let left = budget;
    let text = '';
    const used: { path: string; clipped: boolean }[] = [];
    list.forEach((d, i) => {
      if (left < 500) return;
      const rest = list.length - i;
      const share = mine.includes(d.path) ? Math.max(left / rest, Math.min(left, budget / 2)) : left / rest;
      const { body, clipped } = excerpt(d.text, kw, Math.floor(share) - d.path.length - 20);
      text += `\n=== 파일: ${d.path} ===\n${body}\n`;
      left -= body.length + d.path.length + 20;
      used.push({ path: d.path, clipped });
    });
    return { text, used };
  }

  /* ───────── 대화 ───────── */
  chats(id: string): ChatSummary[] {
    const d = chatDir(id);
    if (!fs.existsSync(d)) return [];
    return fs.readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => readJson<Chat>(path.join(d, f)))
      .filter((c): c is Chat => !!c).map(({ messages, ...c }) => ({ ...c, count: messages.length }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  chat(id: string, chatId: string): Chat | null {
    return CHAT_ID_RE.test(chatId) ? readJson<Chat>(path.join(chatDir(id), `${chatId}.json`)) : null;
  }
  saveChat(id: string, c: Chat) { writeJson(path.join(chatDir(id), `${c.id}.json`), c); shareSaved(ASSIST_DIR, id, c.id); }
  newChat(id: string, by: string, title: string): Chat {
    const now = new Date().toISOString();
    return { id: `c-${crypto.randomBytes(8).toString('hex').slice(0, 10)}`, title: title.replace(/\s+/g, ' ').slice(0, 60), createdAt: now, updatedAt: now, by, messages: [] };
  }
  removeChat(id: string, chatId: string): boolean {
    if (!CHAT_ID_RE.test(chatId) || this.asking?.key === `${id}/${chatId}` || this.editing?.key.startsWith(`${id}/${chatId}/`)) return false;
    try { fs.unlinkSync(path.join(chatDir(id), `${chatId}.json`)); } catch { return false; }
    shareRemoved(id, [chatId]);
    return true;
  }

  /** ② 고치기 진행 중인 작업(서버 전체 하나) — 묻기와 함께 돌지 않게 begin() 이 봄 */
  editing: { key: string; kill: () => void } | null = null;

  /** 한 번에 질문 하나(CPU 전용 PC 에서 모델 두 개를 같이 돌리지 않게) — 잡으면 AbortController. 고치기 중이면 null */
  begin(key: string): AbortController | null {
    if (this.asking || this.editing) return null;
    const ctrl = new AbortController();
    this.asking = { key, ctrl, text: '', startedAt: new Date().toISOString(), model: '', files: [], question: '' };
    return ctrl;
  }
  /**
   * 이미지를 그리는 중이면 그 그림이 끝날 때까지 기다림(2027-01-01). begin() 으로 자리를 잡은 뒤라 줄 선 다음 이미지는 시작하지 않고 이 질문이 먼저.
   * 기다렸으면 true. 멈추면 바로 돌아옴
   */
  async waitImage(key: string, signal: AbortSignal, onWait: () => void): Promise<boolean> {
    if (!imageBusy()) return false;
    if (this.asking?.key === key) this.asking.waitImage = true;
    for (let i = 0; imageBusy() && !signal.aborted; i++) {
      if (i % 20 === 0) onWait();   // 10초마다 다시 알림 — 중간 프록시가 조용한 연결을 끊지 않게
      await new Promise<void>((r) => { const h = setTimeout(r, 500); signal.addEventListener('abort', () => { clearTimeout(h); r(); }, { once: true }); });   // 멈추면 바로
    }
    if (this.asking?.key === key) { this.asking.waitImage = undefined; this.asking.startedAt = new Date().toISOString(); }
    return true;
  }
  /** 답 진행 정보(모델·읽은 파일·질문)와 받은 글자 */
  setLive(key: string, info: { model: string; files: { path: string; auto: boolean; clipped?: boolean }[]; question: string }) { if (this.asking?.key === key) Object.assign(this.asking, info); }
  appendLive(key: string, piece: string) { if (this.asking?.key === key) this.asking.text += piece; }
  /** 더 읽기로 다시 답할 때 — 받은 글자를 비우고 읽은 파일을 바꿈 */
  resetLive(key: string, files: { path: string; auto: boolean; clipped?: boolean }[]) { if (this.asking?.key === key) { this.asking.text = ''; this.asking.files = files; } }
  /* ───────── ⑤ 실패에서 배우기(lib/assist-learn.ts) ───────── */
  learned(id: string): Learned[] { return loadLearned(dirOf(id)); }
  learn(id: string, q: string, files: string[], weight: 1 | -1, source: LearnSource) {
    const known = new Set(this.files(id).map((f) => f.path));
    return learn(dirOf(id), { q, terms: keywords(q), files: files.filter((f) => known.has(f)), weight, source });
  }
  forget(id: string, lid: string | 'all') { return forget(dirOf(id), lid); }

  /* ───────── 정정 메모(확인된 사실, lib/assist-notes.ts) ───────── */
  notes(id: string): (Note & { stale: string[] })[] { const tree = this.treeDir(id); return loadNotes(dirOf(id)).map((n) => ({ ...n, stale: staleFiles(n, tree) })); }
  addNote(id: string, x: { q: string; text: string; wrong?: string; by: string }) {
    const files = citedFiles(x.text, this.files(id).map((f) => f.path));
    const n = addNote(dirOf(id), this.treeDir(id), { ...x, terms: keywords(x.q), files });
    // 정정에 근거 파일이 적혀 있으면 '질문 → 파일'도 같이 배움(⑤)
    if (files.length) this.learn(id, x.q, files, 1, 'manual');
    return n;
  }
  removeNote(id: string, nid: string | 'all') { return removeNote(dirOf(id), nid); }
  matchNotes(id: string, question: string, mark = true) { const tree = this.treeDir(id); return matchNotes(dirOf(id), keywords(question), mark).map((n) => ({ ...n, stale: staleFiles(n, tree) })); }

  /* ───────── C ⑤ 모델 고르기 — 기록에서 질문 종류 × 모델 성적(lib/assist-models.ts) ───────── */
  private statsCache: { at: number; samples: Sample[] } | null = null;
  /**
   * 성적 표본 — 대화(👍·인용 확인·정정·👎·'확인할 수 없음' 이 있는 답만, 알 수 없는 답은 뺌) + 재평가 결과(프로젝트 reeval.json·regress/results/assist-real-*.json).
   * 1분 동안 캐시. resultsDir: 저장소 regress/results(기본 web 의 한 단계 위)
   */
  modelSamples(resultsDir = path.resolve(process.cwd(), '..', 'regress', 'results')): Sample[] {
    if (this.statsCache && Date.now() - this.statsCache.at < 60_000) return this.statsCache.samples;
    const out: Sample[] = [];
    const fromReeval = (j: { at?: string; finishedAt?: string; model?: string; results?: Record<string, { rows?: { q: string; model?: string; answerHit?: boolean | null; verified?: boolean | null; sec: number }[] }> } | null) => {
      for (const r of Object.values(j?.results ?? {})) for (const row of r.rows ?? []) {
        const model = row.model ?? j?.model;
        const ok = row.answerHit ?? row.verified;
        if (model && ok !== null && ok !== undefined) out.push({ type: classify(row.q), model, ok, sec: row.sec, src: 'reeval', at: j?.finishedAt ?? j?.at });
      }
    };
    for (const m of this.list().filter((x) => x.status === 'ready')) {
      for (const c of this.chats(m.id)) {
        const chat = this.chat(m.id, c.id);
        chat?.messages.forEach((x, i) => {
          if (x.role !== 'assistant' || x.edit || !x.model || x.stopped || x.error) return;
          const q = chat.messages[i - 1];
          if (q?.role !== 'user') return;
          const bad = x.vote === 'down' || !!x.corrected || CANT_RE.test(x.content) || !x.content.trim();
          const good = x.vote === 'up' || (x.verified === true && !bad);
          if (!good && !bad && x.verified !== false) return;   // 알 수 없음(표·확인 없음)
          out.push({ type: classify(q.content), model: x.model.replace(/^ollama\//, ''), ok: good, sec: x.sec ?? 0, src: 'chat', at: x.at });
        });
      }
      fromReeval(readJson(path.join(dirOf(m.id), 'reeval.json')));
    }
    try { for (const f of fs.readdirSync(resultsDir).filter((x) => /^assist-real-.*\.json$/.test(x))) fromReeval(readJson(path.join(resultsDir, f))); } catch { /* 폴더 없음 */ }
    this.statsCache = { at: Date.now(), samples: out };
    return out;
  }
  modelStats(resultsDir?: string): Record<QType, ModelStat[]> { return aggregate(this.modelSamples(resultsDir)); }
  resetModelStats() { this.statsCache = null; }

  /* ───────── B ③ 용어 자동 사전 후보(lib/assist-glossary.ts) ───────── */
  /**
   * 모든 프로젝트의 확인된 근거에서 '한국어 질문 낱말 ↔ 코드 영어 낱말' 짝을 셈:
   *  정정 메모의 근거 줄(무게 2) · 👍 받은 답의 인용 확인된 근거 줄(2) · 인용 확인된 답(정정·👎 없음)의 근거 줄(1) · 배운 파일 이름(1)
   * 점수 2 이상, 이미 GLOSSARY·승인·거절에 있는 짝은 뺌. 한국어 낱말마다 점수 순 최대 3개
   */
  glossaryCandidates(): { ko: string; en: string; score: number; projects: number; examples: string[] }[] {
    const g = loadGlossary();
    const decided = new Set([...g.approved, ...g.rejected].map((e) => `${e.ko}\t${e.en}`));
    const acc = new Map<string, { score: number; projects: Set<string>; examples: Set<string>; qs: Set<string>; sound: boolean }>();
    const addPairs = (pid: string, q: string, lines: string[], w: number) => {
      const ko = keywords(q).filter((t) => /^[가-힣]+$/.test(t));
      const qLow = q.toLowerCase();
      const en = [...new Set(lines.flatMap(enTokens))].filter((t) => !qLow.includes(t));
      for (const k of ko) {
        const known = new Set([...(GLOSSARY[k] ?? []), ...(approvedMap()[k] ?? [])]);
        for (const e of en) {
          if (known.has(e) || decided.has(`${k}\t${e}`)) continue;
          const key = `${k}\t${e}`;
          const a = acc.get(key) ?? { score: 0, projects: new Set<string>(), examples: new Set<string>(), qs: new Set<string>(), sound: soundsLike(k, e) };
          // 외래어(시리얼↔serial·토큰↔token)는 소리 골격이 같음 — 처음 한 번만 더함
          if (!acc.has(key) && a.sound) a.score += 2;
          a.score += w; a.projects.add(pid); a.qs.add(q); if (a.examples.size < 3) a.examples.add(q.slice(0, 80));
          acc.set(key, a);
        }
      }
    };
    for (const m of this.list().filter((x) => x.status === 'ready')) {
      const lineOf = (f: string, ln: number) => (this.readFile(m.id, f) ?? '').split('\n')[ln - 1] ?? '';
      for (const n of loadNotes(dirOf(m.id))) {
        const refs = [...n.text.matchAll(/([\w$@.\-/]+\.[A-Za-z0-9]{1,8}):(\d+)/g)];
        const files = this.files(m.id).map((f) => f.path);
        const lines = refs.map((r) => { const hit = files.find((f) => f === r[1] || f.endsWith('/' + r[1])); return hit ? lineOf(hit, Number(r[2])) : ''; }).filter(Boolean);
        addPairs(m.id, n.q, [...lines, n.text], 2);
      }
      // 배운 파일 이름은 근거 줄보다 약한 단서(0.5)
      for (const e of loadLearned(dirOf(m.id))) if (e.weight > 0) addPairs(m.id, e.q, e.files.map((f) => f.split('/').pop()!.replace(/\.[^.]+$/, '')), 0.5);
      for (const c of this.chats(m.id)) {
        const chat = this.chat(m.id, c.id);
        chat?.messages.forEach((x, i) => {
          if (x.role !== 'assistant' || !x.verified || x.corrected || x.vote === 'down') return;
          const q = chat.messages[i - 1];
          if (q?.role !== 'user') return;
          addPairs(m.id, q.content, (x.evidence ?? []).filter((e) => e.ok).map((e) => e.text), x.vote === 'up' ? 2 : 1);
        });
      }
    }
    // 질문 하나에서만 나온 짝은 그 질문의 다른 낱말과 섞인 잡음이 많음(01-01 확인: '어느 → securityconfig') — 질문 2개 이상, 외래어 소리가 맞으면 1개도
    const out = [...acc].filter(([, v]) => v.score >= 2 && (v.qs.size >= 2 || v.sound))
      .map(([k, v]) => ({ ko: k.split('\t')[0], en: k.split('\t')[1], score: v.score, projects: v.projects.size, examples: [...v.examples] }));
    const per: Record<string, number> = {};
    return out.sort((a, b) => b.score - a.score || b.projects - a.projects).filter((x) => (per[x.ko] = (per[x.ko] ?? 0) + 1) <= 3).slice(0, 100);
  }

  /** 평가 후보(01-01 자체 보강 ⑥) — 더 읽기로 답을 얻은 질문은 "이 질문엔 이 파일" 정답으로 모음(regress/assist-eval.js --project 로 잼) */
  addEvalCase(id: string, c: { q: string; expect: string[]; how: string }) {
    const p = path.join(dirOf(id), 'eval-cases.json');
    const list = readJson<{ q: string; expect: string[] }[]>(p) ?? [];
    if (list.some((x) => x.q === c.q)) return;
    list.push({ ...c, at: new Date().toISOString() } as { q: string; expect: string[] });
    writeJson(p, list.slice(-300));
  }
  /** 이 대화가 답하는 중이면 지금까지의 답 */
  live(id: string, chatId: string) {
    const a = this.asking;
    return a && a.key === `${id}/${chatId}` ? { text: a.text, startedAt: a.startedAt, model: a.model, files: a.files, question: a.question, waitImage: a.waitImage } : null;
  }
  /** 이 프로젝트에서 답하는 중인 질문 멈추기 */
  stopAsk(id: string): boolean {
    if (!this.asking || !this.asking.key.startsWith(id + '/')) return false;
    this.asking.ctrl.abort();
    return true;
  }
  end(key: string) { if (this.asking?.key === key) this.asking = null; }
  busyKey() { return this.asking?.key ?? this.editing?.key ?? null; }
  /** 질문 중인가(고치기 시작 전 확인) */
  isAsking() { return !!this.asking; }
  /** 풀어 둔 소스 폴더·올린 압축 — 고치기가 씀 */
  treeDir(id: string) { return path.join(dirOf(id), 'tree'); }
  sourcePath(m: AssistMeta) { return path.join(dirOf(m.id), `source${m.ext}`); }
  editsDir(id: string) { return path.join(dirOf(id), 'edits'); }
  /** 반영한 파일의 목록 정보(크기·줄 수) 갱신 — index.json 이 바뀌면 소스 메모리 캐시도 새로 읽음 */
  updateIndex(id: string, changed: { path: string; size: number; lines: number }[]) {
    const p = path.join(dirOf(id), 'index.json');
    const idx = readJson<{ files: AssistFile[] } & Record<string, unknown>>(p);
    if (!idx) return;
    for (const c of changed) { const f = idx.files.find((x) => x.path === c.path); if (f) Object.assign(f, c); }
    writeJson(p, idx);
  }
}

/** 긴 파일 줄이기 — 앞 20줄 + 낱말이 많이 나온 줄 앞뒤 10줄씩, 예산 안에서. 줄 번호는 원래 번호 */
export function excerpt(src: string, kw: string[], budget: number): { body: string; clipped: boolean } {
  const lines = src.split('\n');
  const num = (i: number) => `${i + 1}| ${lines[i]}`;
  const whole = lines.map((_, i) => num(i)).join('\n');
  if (whole.length <= budget) return { body: whole, clipped: false };
  const keep = new Set<number>();
  for (let i = 0; i < Math.min(20, lines.length); i++) keep.add(i);
  const low = lines.map((l) => l.toLowerCase());
  const ranked = low.map((l, i) => ({ i, n: kw.filter((w) => l.includes(w)).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n || a.i - b.i);
  const size = () => [...keep].reduce((s, i) => s + lines[i].length + 8, 0);
  for (const r of ranked) {
    const add: number[] = [];
    for (let j = Math.max(0, r.i - 10); j <= Math.min(lines.length - 1, r.i + 10); j++) if (!keep.has(j)) add.push(j);
    const extra = add.reduce((s, j) => s + lines[j].length + 8, 0);
    if (size() + extra > budget - 200) continue;
    add.forEach((j) => keep.add(j));
  }
  // 낱말이 하나도 안 나오면 앞에서부터 예산만큼
  if (!ranked.length) { let s = size(); for (let i = 20; i < lines.length && s < budget - 200; i++) { keep.add(i); s += lines[i].length + 8; } }
  const idx = [...keep].sort((a, b) => a - b);
  const out: string[] = [];
  let prev = -1;
  for (const i of idx) {
    if (i > prev + 1) out.push(`… (${prev + 2}~${i}줄 생략)`);
    out.push(num(i).slice(0, 400));
    prev = i;
  }
  if (prev < lines.length - 1) out.push(`… (${prev + 2}~${lines.length}줄 생략)`);
  return { body: out.join('\n'), clipped: true };
}

/**
 * 자체 보강 ① 더 읽기 (01-01) — 모델 답에서 더 읽을 파일을 찾음:
 *  · 명시 요청 "[더 읽기: a, b]" (프롬프트로 안내)
 *  · 안내를 안 따른 경우: "확인할 수 없습니다 … pom.xml 을 확인해 보세요" 처럼 모른다고 하면서 파일 이름을 말한 답(01-01 실제 사례)
 *  · 모른다고만 하고 파일을 말하지 않음 → 질문 점수가 다음으로 높은 후보 2개(auto)
 * 이름은 프로젝트 파일 목록에 있는 것만(경로 끝이 같으면 가장 얕은 것), 이미 읽은 파일은 뺌, 최대 3개.
 */
export const MORE_RE = /\[\s*더\s*읽기\s*[:：]\s*([^\]\n]+)\]/;
export const CANT_RE = /확인할\s*수\s*없|알\s*수\s*없|찾을\s*수\s*없|나와\s*있지\s*않|포함되어\s*있지\s*않|cannot (?:be )?determine|not (?:included|provided|available|found) in/i;
const FILE_TOKEN = /[\w$@.\-/]+\.(?:xml|gradle|kts|json|properties|ya?ml|toml|java|kt|groovy|ts|tsx|js|jsx|mjs|cjs|vue|py|go|cs|sql|html|jsp|md|txt|sh|conf|ini)\b|\b(?:Dockerfile|Makefile|mvnw|gradlew)\b/g;
export function moreRequest(answer: string, files: string[], already: string[], candidates: string[] = []): { files: string[]; how: 'request' | 'cant' | 'auto' } | null {
  const m = MORE_RE.exec(answer.slice(0, 600));
  const how: 'request' | 'cant' | null = m ? 'request' : CANT_RE.test(answer) ? 'cant' : null;
  if (!how) return null;
  const r = pickNamed(answer, m, files, already);
  if (r.length) return { files: r, how };
  // 모른다고만 하고 파일을 말하지 않음 → 질문 점수가 다음으로 높은 후보 2개를 자동으로(01-01 실제 확인: 7b 가 요청 없이 '확인할 수 없습니다'만 답함)
  const next = candidates.filter((c) => !already.includes(c)).slice(0, 2);
  return next.length ? { files: next, how: 'auto' } : null;
}
function pickNamed(answer: string, m: RegExpExecArray | null, files: string[], already: string[]): string[] {
  const names = (m ? m[1].split(/[,，、\s]+/) : answer.match(FILE_TOKEN) ?? []).map((x) => x.replace(/^[`'"(]+|[`'"),.:]+$/g, '').replace(/^\.\//, '')).filter(Boolean);
  const out: string[] = [];
  for (const n of names) {
    const low = n.toLowerCase();
    const hit = files.filter((f) => f.toLowerCase() === low || f.toLowerCase().endsWith('/' + low)).sort((a, b) => a.split('/').length - b.split('/').length)[0];
    if (hit && !already.includes(hit) && !out.includes(hit)) out.push(hit);
    if (out.length >= 3) break;
  }
  return out;
}

/** 답이 근거로 댄 파일(경로·파일 이름이 프로젝트 목록에 있는 것) — 배우기에서 '답이 있던 파일'로 씀 */
export function citedFiles(answer: string, files: string[]): string[] {
  const out: string[] = [];
  for (const x of answer.match(FILE_TOKEN) ?? []) {
    const low = x.replace(/^[`'"(]+|[`'"),.:]+$/g, '').replace(/^\.\//, '').toLowerCase();
    const hit = files.filter((f) => f.toLowerCase() === low || f.toLowerCase().endsWith('/' + low)).sort((a, b) => a.split('/').length - b.split('/').length)[0];
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}

/**
 * 질문 뒤 마지막 안내 — 01-01 비교: '근거를 못 대면 [더 읽기]' 처럼 세게 쓰면 7b 가 답이 있는데도 '확인할 수 없습니다'로 몸을 사림
 * (IssuedCert.serial 질문 3번 모두), 약하게 쓰면 답은 하지만 답이 없을 때 지어냄 — 답이 있는데 못 하는 쪽이 더 나빠 약하게.
 * 지어낸 답은 ⑤(👎 → 파일을 골라 다시 → 배움)로 바로잡음
 */
// 01-01 B ④ 재평가: 'jdk 버전' 에 파일·인용은 맞는데 'pom.xml:13 에서 지정'처럼 위치만 말하고 값(1.8)을 안 말함 → '값부터' 추가
export const ASSIST_REMINDER = '(답할 때: 버전·번호·주소·이름처럼 값을 물으면 그 값부터 말해. 근거마다 `파일이름:줄` 을 꼭 적고, 주어진 줄에 없는 내용은 지어내지 마. 답이 없으면 [더 읽기: 파일] 한 줄만.)';
/** 더 읽기를 다 써서 더 요청할 수 없을 때의 마지막 안내 */
export const ASSIST_REMINDER_LAST = '(답할 때: 버전·번호·주소·이름처럼 값을 물으면 그 값부터 말해. 근거마다 `파일이름:줄` 을 꼭 적고, 주어진 줄에 없는 내용은 지어내지 마.)';

/**
 * 한국어 외래어와 영어 낱말의 소리 골격 비교(01-01 B ③) — 한글 자음을 소리 갈래(K·S·T·P·L·M·N·J·H)로, 영어 자음도 같은 갈래로 바꿔
 * 순서대로 얼마나 같은지(가장 긴 공통 부분열 / 긴 쪽). 0.75 이상이고 3갈래 이상이면 같은 소리로 봄. 예: 시리얼 S·L·L ↔ serial S·L·L
 */
const CHO_MAP = ['K', 'K', 'N', 'T', 'T', 'L', 'M', 'P', 'P', 'S', 'S', '', 'J', 'J', 'J', 'K', 'T', 'P', 'H'];
const JONG_MAP = ['', 'K', 'K', 'K', 'N', 'N', 'N', 'T', 'L', 'L', 'L', 'L', 'L', 'L', 'L', 'L', 'M', 'P', 'P', 'S', 'S', 'NG', 'J', 'J', 'K', 'T', 'P', 'H'];
function koSkeleton(ko: string): string[] {
  const out: string[] = [];
  for (const ch of ko) {
    const c = ch.charCodeAt(0) - 0xac00;
    if (c < 0 || c > 11171) continue;
    const cho = CHO_MAP[Math.floor(c / 588)], jong = JONG_MAP[c % 28];
    if (cho) out.push(cho);
    if (jong === 'NG') out.push('N'); else if (jong) out.push(jong);
  }
  return out;
}
function enSkeleton(en: string): string[] {
  const s = en.toLowerCase().replace(/ph/g, 'f').replace(/ch/g, 'j').replace(/sh/g, 's').replace(/th/g, 't').replace(/ck/g, 'k').replace(/ng/g, 'n').replace(/x/g, 'ks');
  const M: Record<string, string> = { b: 'P', p: 'P', f: 'P', v: 'P', c: 'K', k: 'K', g: 'K', q: 'K', d: 'T', t: 'T', s: 'S', z: 'J', j: 'J', l: 'L', r: 'L', m: 'M', n: 'N', h: 'H' };
  const out: string[] = [];
  for (const ch of s) { const x = M[ch]; if (x && out[out.length - 1] !== x) out.push(x); }
  return out;
}
export function soundsLike(ko: string, en: string): boolean {
  const a = koSkeleton(ko).filter((x, i, arr) => x !== arr[i - 1]), b = enSkeleton(en);
  if (a.length < 2 || b.length < 2) return false;
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  const l = dp[a.length][b.length];
  return l >= 2 && l / Math.max(a.length, b.length) >= 0.75;
}

/** 코드 줄의 영어 낱말 — 식별자를 카멜·밑줄로 쪼갠 3글자 이상(흔한 키워드 제외), 짧은 식별자는 통째로도 */
const EN_STOP = new Set(['public', 'private', 'protected', 'static', 'final', 'void', 'return', 'string', 'class', 'import', 'package', 'new', 'this', 'int', 'long',
  'boolean', 'true', 'false', 'null', 'get', 'set', 'java', 'com', 'org', 'util', 'the', 'and', 'for', 'with', 'from', 'value', 'data', 'var', 'let', 'const', 'function',
  'export', 'default', 'interface', 'extends', 'implements', 'throws', 'exception', 'override', 'list', 'map', 'object', 'example', 'src', 'main', 'test', 'http', 'https', 'www']);
export function enTokens(line: string): string[] {
  const out = new Set<string>();
  for (const id of line.match(/[A-Za-z_][A-Za-z0-9_]{2,}/g) ?? []) {
    const low = id.toLowerCase();
    if (id.length <= 20 && !EN_STOP.has(low) && /[a-z]/.test(id)) out.add(low);
    for (const p of id.split(/(?=[A-Z][a-z])|_/)) { const l = p.toLowerCase(); if (l.length >= 3 && !EN_STOP.has(l)) out.add(l); }
  }
  return [...out];
}

export const ASSIST_SYSTEM = `너는 기존 프로젝트의 코드를 읽고 질문에 답하는 코드 어시스턴트다.
규칙:
- 아래 [프로젝트 요약]과 [파일]에 실제로 있는 내용만 근거로 답한다. 없는 클래스·메서드·설정은 지어내지 않는다.
- [프로젝트 요약]은 빌드 파일 등에서 자동으로 뽑은 사실이다(← 뒤가 근거 위치). 버전·구조 질문은 요약으로 답해도 된다.
- [확인된 사실]은 사람이 직접 확인해 고쳐 준 정답이다. 같은 질문이면 그것을 따르고, 파일 내용과 다르면 둘 다 알려 준다.
- 긴 파일은 일부 줄만 주어진다("… (n~m줄 생략)"). 생략된 부분은 추측하지 않는다.
- 근거가 되는 곳은 \`경로:줄\` 형식(예: \`src/main/java/App.java:42\`, 범위는 \`App.java:42-58\`)으로 반드시 적는다. 줄 번호는 각 줄 앞의 "숫자|" 다.
- 주어진 내용에 답이 정말 없을 때만, 다른 말 없이 첫 줄에 \`[더 읽기: 파일1, 파일2]\` 한 줄을 쓴다([더 읽을 수 있는 파일]에서 최대 3개). 답이 있으면 요청하지 말고 바로 답한다.
- 코드를 고치라는 요청이어도 지금은 설명과 바꿀 방향만 제안한다(파일을 바꾸지 않음). 짧은 코드 예시는 \`\`\` 블록으로.
- 질문한 언어로, 핵심부터 간결하게 답한다.`;

// 개발 서버는 코드가 바뀌어도 프로세스를 다시 켜지 않아, 예전 코드로 만든 객체가 globalThis 에 남음 — 메서드를 더하거나 바꾸면 이 번호를 올릴 것
// (01-01: setLive 등이 없는 예전 객체가 남아 질문이 500 으로 실패했음. 마이그레이션의 __vizMigrations7 과 같은 방식)
const g = globalThis as unknown as { __vizAssist15?: Assist };
export const assist = g.__vizAssist15 ?? (g.__vizAssist15 = new Assist());
// 이미지 작업이 기다릴지 봄(lib/image-jobs.ts pump)
(globalThis as unknown as { __vizAssistBusy?: () => boolean }).__vizAssistBusy = () => assist.busyKey() !== null;
