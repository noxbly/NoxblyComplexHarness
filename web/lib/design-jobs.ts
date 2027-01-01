/**
 * 디자인 값 추출 작업 (2026-12-25, 디자인 참고 수정 1단계) — "추출 → 확인·수정 → 실행" 흐름의 첫 단계.
 * 참고 이미지를 비전 모델에 보내 디자인 값(색 #RRGGBB·글꼴·크기·간격·모서리·레이아웃)만 받는다. 실행과 분리된 작업이라
 * 이 PC(CPU)에서 수 분 걸려도 실행 대기열을 막지 않고, 사람이 결과를 고친 뒤 이어서 수정에 넘긴다.
 * 프롬프트는 harness.py 와 같은 prompts/vision-design.txt. 브라우저가 픽셀에서 잰 주요 색을 힌트로 같이 보낸다.
 * 보관: RUNS_DIR/design/<id>/ (input.<ext>, job.json, design.txt) — 실행 목록에는 안 섞임(ID 형식 다름).
 */
import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { RUNS_DIR, VIZ_ROOT } from './config';
import { isMemoryError, unloadOthers, VISION_KEEP_ALIVE } from './ollama-mem';
import { ollamaJson } from './ollama-http';
import { runs } from './runs';

export interface DesignJob {
  id: string;
  by: string;
  model: string;
  state: 'running' | 'done' | 'error' | 'canceled';
  startedAt: string;
  endedAt?: string;
  sec?: number;
  image: string; // 파일 이름 (input.png 등)
  palette: string; // 픽셀에서 잰 주요 색 (힌트 원문)
  text?: string;
  error?: string;
  timeout: number;
  /** 2단계(12-25): 'url' 이면 사이트 주소에서 뽑은 것 — image 는 1280px 캡처(shot-desktop.png) */
  kind?: 'image' | 'url';
  url?: string;
  finalUrl?: string;
  ip?: string;
  shots?: string[];
  stats?: { requests: number; bytes: number; blocked: number; blockedSample?: string[]; sec: number };
  /** 12-25 메모리 부족 대응: 추출 전에 메모리에서 내린 다른 모델, 실패 종류(memory), 그때 하네스 실행 중이었는지 */
  freed?: string[];
  errorKind?: 'memory';
  busyRun?: boolean;
  /** 12-27: 사이트 주소가 이미지였음(또는 화면이 거의 이미지 한 장) — 그 이미지를 비전 모델로 추출. image 는 input.<ext> */
  imageFromUrl?: { type: string; size: [number, number] | null; cover: number };
}

/** 사이트 주소 추출: 계정당 횟수 제한 (12-25 결정 — 관리자 전원 사용 가능하므로 남용 대비) */
export const URL_RATE = { max: 5, windowMin: 10 };
const URL_LOG = () => path.join(DESIGN_DIR, 'url-log.ndjson');
export interface UrlLogEntry { at: string; by: string; url: string; jobId?: string; result: string; ip?: string; }

export const DESIGN_DIR = path.join(RUNS_DIR, 'design');
export const DESIGN_ID_RE = /^d-\d{8}-\d{6}-[a-z0-9]{4}$/;
const jobDir = (id: string) => path.join(DESIGN_DIR, id);

export function designPrompt(palette: string): string {
  let tpl = '';
  try { tpl = fs.readFileSync(path.join(VIZ_ROOT, 'prompts', 'vision-design.txt'), 'utf8'); } catch { tpl = '이 UI 화면의 디자인 값(색 #RRGGBB·글꼴·글자 크기·간격·모서리·그림자·레이아웃)만 20줄 이내로 써줘.\n{palette}'; }
  const hint = palette.trim() ? `[픽셀에서 잰 실제 주요 색]\n${palette.trim()}` : '';
  return tpl.replace('{palette}', hint);
}

function newId() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `d-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${crypto.randomBytes(2).toString('hex')}`;
}

class DesignJobs {
  private running: { id: string; ctrl: AbortController } | null = null;
  private runningUrl: { id: string; kill: () => void } | null = null;

  get(id: string): DesignJob | null {
    if (!DESIGN_ID_RE.test(id)) return null;
    try { return JSON.parse(fs.readFileSync(path.join(jobDir(id), 'job.json'), 'utf8')); } catch { return null; }
  }

  private save(j: DesignJob) {
    fs.writeFileSync(path.join(jobDir(j.id), 'job.json'), JSON.stringify(j, null, 2), 'utf8');
    if (j.text !== undefined) fs.writeFileSync(path.join(jobDir(j.id), 'design.txt'), j.text, 'utf8');
  }

  start(input: { by: string; model: string; image: { buf: Buffer; ext: string }; palette: string; timeout: number }): DesignJob | string {
    if (this.running) return '다른 디자인 추출이 진행 중입니다. 끝난 뒤에 다시 하세요.';
    const id = newId();
    fs.mkdirSync(jobDir(id), { recursive: true });
    const image = `input.${input.image.ext}`;
    fs.writeFileSync(path.join(jobDir(id), image), input.image.buf);
    const job: DesignJob = { id, by: input.by, model: input.model, state: 'running', startedAt: new Date().toISOString(), image, palette: input.palette, timeout: input.timeout };
    this.save(job);
    const ctrl = new AbortController();
    this.running = { id, ctrl };
    void this.run(job, input.image.buf, ctrl);
    return job;
  }

  cancel(id: string): boolean {
    if (this.runningUrl?.id === id) { this.runningUrl.kill(); return true; }
    if (this.running?.id !== id) return false;
    this.running.ctrl.abort();
    return true;
  }

  // ---------- 2단계: 사이트 주소 ----------
  /** 추출 기록 (누가·언제·어느 주소·결과) — 최근 것부터 */
  urlLog(limit = 50): UrlLogEntry[] {
    try {
      const lines = fs.readFileSync(URL_LOG(), 'utf8').trim().split('\n').filter(Boolean);
      return lines.slice(-limit).reverse().map((l) => JSON.parse(l));
    } catch { return []; }
  }

  private logUrl(e: UrlLogEntry) {
    fs.mkdirSync(DESIGN_DIR, { recursive: true });
    fs.appendFileSync(URL_LOG(), JSON.stringify(e) + '\n', 'utf8');
  }

  /** 남은 횟수 — 최근 windowMin 분 동안 이 계정이 시작한 추출 수 기준 (거부된 시도도 셈) */
  urlQuota(by: string): { left: number; resetSec: number } {
    const since = Date.now() - URL_RATE.windowMin * 60_000;
    const mine = this.urlLog(500).filter((e) => e.by === by && new Date(e.at).getTime() > since && e.result !== 'rate-limited');
    const oldest = mine.length ? Math.min(...mine.map((e) => new Date(e.at).getTime())) : Date.now();
    return { left: Math.max(0, URL_RATE.max - mine.length), resetSec: mine.length ? Math.max(0, Math.ceil((oldest + URL_RATE.windowMin * 60_000 - Date.now()) / 1000)) : 0 };
  }

  startUrl(input: { by: string; url: string; ports: number[]; deny: string[]; visionModel?: string | null; visionTimeout?: number }): DesignJob | string {
    const q = this.urlQuota(input.by);
    if (q.left <= 0) {
      this.logUrl({ at: new Date().toISOString(), by: input.by, url: input.url, result: 'rate-limited' });
      return `사이트 주소 추출은 ${URL_RATE.windowMin}분에 ${URL_RATE.max}번까지입니다. ${Math.ceil(q.resetSec / 60)}분 뒤에 다시 하세요.`;
    }
    if (this.runningUrl) return '다른 사이트 주소 추출이 진행 중입니다. 잠시 뒤에 다시 하세요.';
    const id = newId();
    const dir = jobDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const job: DesignJob = { id, by: input.by, model: 'playwright', state: 'running', startedAt: new Date().toISOString(), image: 'shot-desktop.png', palette: '', timeout: 40, kind: 'url', url: input.url };
    this.save(job);
    const child = spawn(process.execPath, [path.join(VIZ_ROOT, 'design-url.js'), input.url, '--out', dir, '--ports', input.ports.join(','), '--deny', input.deny.join(','), '--timeout', '20'], {
      cwd: VIZ_ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '', killed = false;
    child.stdout.on('data', (c) => { if (stdout.length < 2_000_000) stdout += c; });
    child.stderr.on('data', (c) => { if (stderr.length < 20_000) stderr += c; });
    const timer = setTimeout(() => { killed = true; child.kill(); }, job.timeout * 1000);
    this.runningUrl = { id, kill: () => { killed = true; child.kill(); } };
    const t0 = Date.now();
    const finish = (code: number | null) => {
      clearTimeout(timer);
      this.runningUrl = null;
      job.sec = Math.round((Date.now() - t0) / 1000);
      job.endedAt = new Date().toISOString();
      const line = stdout.split('\n').reverse().find((l) => l.startsWith('DESIGN_URL_RESULT '));
      let r: { ok?: boolean; error?: string; code?: string; text?: string; finalUrl?: string; ip?: string; shots?: string[]; stats?: DesignJob['stats'];
        kind?: 'image'; image?: string; imageType?: string; size?: [number, number] | null; cover?: number; palette?: string } | null = null;
      try { r = line ? JSON.parse(line.slice('DESIGN_URL_RESULT '.length)) : null; } catch { r = null; }
      if (r?.ok && r.kind === 'image' && r.image && /^input\.(png|jpg|webp)$/.test(r.image)) {
        // 12-27 이미지 주소 → 이미지 탭과 같은 비전 모델 추출로 이어 감 (브라우저 이미지 보기 화면의 검은 바탕을 재지 않게)
        job.finalUrl = r.finalUrl; job.ip = r.ip; job.shots = r.shots; job.stats = r.stats;
        job.image = r.image; job.palette = String(r.palette ?? '');
        job.imageFromUrl = { type: String(r.imageType ?? ''), size: r.size ?? null, cover: Number(r.cover ?? 100) };
        this.logUrl({ at: job.startedAt, by: job.by, url: job.url!, jobId: id, result: 'image', ip: job.ip });
        if (!input.visionModel) { job.state = 'error'; job.error = '이미지 주소입니다. 비전 모델 이름을 읽지 못해 분석하지 못했습니다 — 이미지를 내려받아 "이미지" 탭에 넣어 주세요.'; this.save(job); return; }
        if (this.running) { job.state = 'error'; job.error = '이미지 주소입니다. 다른 이미지 추출이 진행 중이라 지금은 분석하지 못했습니다 — 잠시 뒤 다시 추출하세요.'; this.save(job); return; }
        let buf: Buffer;
        try { buf = fs.readFileSync(path.join(dir, r.image)); } catch { job.state = 'error'; job.error = '내려받은 이미지를 읽지 못했습니다.'; this.save(job); return; }
        job.model = input.visionModel;
        job.timeout = input.visionTimeout ?? 900;
        job.startedAt = new Date().toISOString(); // 화면 경과 시간은 비전 추출부터
        this.save(job);
        const ctrl = new AbortController();
        this.running = { id, ctrl };
        void this.run(job, buf, ctrl);
        return;
      }
      if (r?.ok) {
        job.state = 'done';
        job.text = r.text ?? '';
        job.finalUrl = r.finalUrl;
        job.ip = r.ip;
        job.shots = r.shots;
        job.stats = r.stats;
      } else if (killed && !r) {
        job.state = job.sec >= job.timeout ? 'error' : 'canceled';
        if (job.state === 'error') job.error = `시간 초과 (${job.timeout}초)`;
      } else {
        job.state = 'error';
        job.error = r?.error || `추출 스크립트 오류 (종료 ${code}) ${stderr.split('\n').find((l) => l.trim())?.slice(0, 200) ?? ''}`.trim();
      }
      this.save(job);
      this.logUrl({ at: job.startedAt, by: job.by, url: job.url!, jobId: id, result: job.state === 'done' ? 'ok' : `${job.state}${r?.code ? ':' + r.code : ''}`, ip: job.ip });
    };
    child.on('close', finish);
    child.on('error', (e) => { stderr += e.message; });
    return job;
  }

  /** 사이트 캡처 파일 (shot-desktop.png / shot-mobile.png) */
  shotPath(job: DesignJob, which: 'desktop' | 'mobile'): string {
    return path.join(jobDir(job.id), `shot-${which}.png`);
  }

  private async run(job: DesignJob, buf: Buffer, ctrl: AbortController) {
    const t0 = Date.now();
    const timer = setTimeout(() => ctrl.abort(new Error('timeout')), job.timeout * 1000);
    // 개선 1: 하네스 실행이 없을 때만 다른 모델(직전 실행의 코딩 모델 등)을 메모리에서 내림 — 실행 중이면 그 모델을 쓰고 있으므로 둠
    job.busyRun = runs.busy();
    if (!job.busyRun) {
      job.freed = await unloadOthers(job.model);
      this.save(job);
    }
    try {
      // 개선 2: 추출 뒤 비전 모델을 오래 붙잡지 않게 (기본 5분 → VISION_KEEP_ALIVE). 01-01: 300초 머리글 제한 없는 node:http
      const j = await ollamaJson<{ response?: string }>('/api/generate', { model: job.model, prompt: designPrompt(job.palette), images: [buf.toString('base64')], keep_alive: VISION_KEEP_ALIVE }, ctrl.signal);
      job.text = String(j.response ?? '').split('\n').map((l) => l.trimEnd()).join('\n').trim();
      job.state = 'done';
    } catch (e) {
      const reason = (ctrl.signal.reason as Error | undefined)?.message;
      if (reason === 'timeout') { job.state = 'error'; job.error = `시간 초과 (${job.timeout}초) — 이미지를 작게 하거나 제한 시간을 늘리세요.`; }
      else if (ctrl.signal.aborted) job.state = 'canceled';
      else {
        job.state = 'error';
        const msg = (e as Error).message;
        // 개선 3: 메모리 부족은 원문 대신 할 일을 알려 줌 (화면은 errorKind 로 번역 문구를 씀, 원문은 괄호로 남김)
        if (isMemoryError(msg)) {
          job.errorKind = 'memory';
          job.error = `메모리 부족으로 비전 모델이 이미지를 처리하지 못했습니다. 잠시 뒤 다시 추출하거나 다른 프로그램을 닫으세요.${job.busyRun ? ' 실행이 진행 중이라 코딩 모델을 내리지 못했습니다 — 실행이 끝난 뒤 다시 하세요.' : ''} (${msg})`;
        } else job.error = msg;
      }
    } finally {
      clearTimeout(timer);
      job.sec = Math.round((Date.now() - t0) / 1000);
      job.endedAt = new Date().toISOString();
      this.running = null;
      this.save(job);
    }
  }

  /** 실행에 넘길 때: 추출 결과의 이미지 경로 */
  imagePath(job: DesignJob): string {
    return path.join(jobDir(job.id), job.image);
  }
}

const g = globalThis as unknown as { __vizDesign?: DesignJobs };
export const designJobs: DesignJobs = (g.__vizDesign ??= new DesignJobs());
if (Object.getPrototypeOf(designJobs) !== DesignJobs.prototype) Object.setPrototypeOf(designJobs, DesignJobs.prototype);

/**
 * 실행에 넘길 참고 디자인 입력 — 이어서 수정·새 실행 공용 (12-25). 글은 사람이 고친 값(최대 4000자),
 * 추출 작업이 있으면 그 이미지(사이트면 1280 캡처)·390 캡처·주소를 함께 실행 폴더로 복사.
 */
export function designInput(text: string, jobId: string | null): { text: string; image: { buf: Buffer; ext: string } | null; jobId: string | null; source: { url: string; finalUrl?: string; fetchedAt?: string; mobile?: Buffer | null } | null } {
  const job = jobId ? designJobs.get(jobId) : null;
  let image: { buf: Buffer; ext: string } | null = null;
  let source: { url: string; finalUrl?: string; fetchedAt?: string; mobile?: Buffer | null } | null = null;
  if (job) {
    try { image = { buf: fs.readFileSync(designJobs.imagePath(job)), ext: path.extname(job.image).slice(1) }; } catch { image = null; }
    if (job.kind === 'url' && job.url) {
      let mobile: Buffer | null = null;
      try { mobile = fs.readFileSync(designJobs.shotPath(job, 'mobile')); } catch { mobile = null; }
      source = { url: job.url, finalUrl: job.finalUrl, fetchedAt: job.endedAt, mobile };
    }
  }
  return { text, image, jobId: job?.id ?? null, source };
}
