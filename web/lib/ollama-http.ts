/**
 * Ollama 호출 (2027-01-01) — 내장 fetch 대신 node:http.
 * 이유: Node 의 fetch(undici)는 응답 머리글을 기본 300초까지만 기다림(headersTimeout). CPU 전용 PC 에서 긴 소스를 읽는
 * 코드 어시스턴트 질문(스트림이라도 첫 글자 전까지 머리글이 안 옴)·명세/테스트 생성·디자인 추출(stream:false 라 답이 끝나야 머리글)이
 * 300초를 넘기면 "fetch failed" 로 끊겨 "Ollama 에 연결하지 못했습니다"처럼 보였음(01-01 사용자 캡처, 325초에 실패).
 * 여기서는 시간 제한을 두지 않음 — 각 작업의 AbortSignal(15분 등)이 상한.
 */
import http from 'http';
import https from 'https';
import { OLLAMA_URL } from './config';
import { CLOUD_BLOCKED, isCloudName } from './model-catalog';

export class OllamaError extends Error {
  constructor(message: string, public kind: 'connect' | 'http' | 'model' | 'aborted') { super(message); }
}

function request(path: string, body: unknown, signal: AbortSignal | undefined, onData: (chunk: string) => void): Promise<number> {
  return new Promise((resolve, reject) => {
    const u = new URL(path, OLLAMA_URL);
    const lib = u.protocol === 'https:' ? https : http;
    const data = Buffer.from(JSON.stringify(body));
    const req = lib.request(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length }, signal }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c: string) => { try { onData(c); } catch (e) { req.destroy(e as Error); } });
      res.on('end', () => resolve(res.statusCode ?? 0));
      res.on('error', reject);
    });
    req.on('error', (e: NodeJS.ErrnoException) => {
      if (signal?.aborted) return reject(new OllamaError('중단했습니다.', 'aborted'));
      if (e instanceof OllamaError) return reject(e);
      if (['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET'].includes(e.code ?? '')) return reject(new OllamaError(`Ollama 에 연결하지 못했습니다(${e.code}) — Ollama 가 실행 중인지 확인하세요.`, 'connect'));
      reject(new OllamaError(e.message || String(e), 'http'));
    });
    req.end(data);
  });
}

/**
 * 클라우드 모델이면 안내 문구, 아니면 null — 이름 또는 Ollama 가 목록에 적는 원격 표시(remote_host·remote_model, 이름을 바꿔도 남음)로 확인.
 * 목록을 못 읽으면 null(Ollama 가 꺼진 것 — 본 호출이 연결 오류를 알려 줌)
 */
export async function cloudError(model: string): Promise<string | null> {
  const m = model.replace(/^ollama(_chat)?\//, '');
  if (isCloudName(m)) return CLOUD_BLOCKED;
  try {
    const r = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(4000), cache: 'no-store' });
    const key = (x: string) => (x.includes(':') ? x : `${x}:latest`).toLowerCase();
    const hit = ((await r.json()) as { models?: OllamaTag[] }).models?.find((x) => key(x.name) === key(m));
    return hit && isCloudTag(hit) ? CLOUD_BLOCKED : null;
  } catch { return null; }
}
export interface OllamaTag { name: string; size?: number; remote_host?: string; remote_model?: string }
export const isCloudTag = (x: OllamaTag): boolean => isCloudName(x.name) || !!x.remote_host || !!x.remote_model;

/**
 * 모든 호출에 공통: 클라우드 모델은 거절(소스가 밖으로 나가지 않게), 생각 모드는 끔.
 * 생각 모드를 켜 두면 qwen3.5:9b 가 3,000토큰을 생각만 하다 답이 비었음(2027-01-01 실측). 생각 기능이 없는 모델도 think:false 는 받음
 */
async function prepare(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const err = await cloudError(String(body.model ?? ''));
  if (err) throw new OllamaError(err, 'model');
  return { think: false, ...body };
}

/** stream:false 호출 — 응답 JSON. 상태 코드가 200 이 아니거나 error 가 있으면 OllamaError */
export async function ollamaJson<T = Record<string, unknown>>(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  let text = '';
  const status = await request(path, { ...(await prepare(body)), stream: false }, signal, (c) => { text += c; });
  let j: Record<string, unknown> = {};
  try { j = JSON.parse(text); } catch { /* 아래 */ }
  if (status !== 200 || j.error) throw new OllamaError(String(j.error || `Ollama 응답 ${status} ${text.slice(0, 300)}`), j.error ? 'model' : 'http');
  return j as T;
}

/** 스트림 호출 — 줄마다(NDJSON) onLine. error 줄이 오면 OllamaError */
export async function ollamaStream(path: string, body: Record<string, unknown>, signal: AbortSignal | undefined, onLine: (j: Record<string, unknown>) => void): Promise<void> {
  let buf = '', errText = '';
  const status = await request(path, { ...(await prepare(body)), stream: true }, signal, (c) => {
    buf += c;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let j: Record<string, unknown>;
      try { j = JSON.parse(line); } catch { errText += line; continue; }
      if (j.error) throw new OllamaError(String(j.error), 'model');
      onLine(j);
    }
  });
  if (status !== 200) throw new OllamaError(`Ollama 응답 ${status} ${(errText || buf).slice(0, 300)}`, 'http');
}
