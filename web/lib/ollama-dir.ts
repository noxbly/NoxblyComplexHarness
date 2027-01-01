/**
 * Ollama 모델 폴더 (2026-12-25) — 디스크 남은 공간 확인·"Ollama 가 쓰는 폴더가 맞는지" 확인용.
 *
 * NCH 가 폴더를 "보는" 위치일 뿐, Ollama 가 모델을 저장하는 위치는 Ollama 쪽 설정(OLLAMA_MODELS 환경변수, Windows 앱의
 * Model location)으로 정해진다 — 여기서 바꿔도 모델 파일이 옮겨지지 않는다.
 *
 * 찾는 순서: ① 환경설정에서 정한 경로(.viz-harness.json, 이 PC 전용) ② 웹 서버 프로세스의 OLLAMA_MODELS
 *   ③ (Windows) 사용자 환경변수(레지스트리 — 서버가 환경변수 설정 전에 켜졌어도 읽히게) ④ 기본 ~/.ollama/models.
 *   ②~④ 중에서는 실제 모델(manifests)이 들어 있는 곳을 우선(이 PC 는 C: 기본 폴더가 옮긴 뒤 빈 폴더로 남아 있음).
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readHarnessConfig } from './harness-config';

let regCache: string | null | undefined;
function userEnvFromRegistry(): string | null {
  if (process.platform !== 'win32') return null;
  if (regCache !== undefined) return regCache;
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', 'OLLAMA_MODELS'], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
    regCache = out.match(/OLLAMA_MODELS\s+REG_(?:EXPAND_)?SZ\s+(.+)/)?.[1]?.trim() ?? null;
  } catch {
    regCache = null;
  }
  return regCache;
}

/** manifests 폴더에서 모델 이름 목록 (Ollama 표기: 이름:태그, 네임스페이스/이름:태그, 호스트/…) */
export function modelsInDir(dir: string): string[] {
  const root = path.join(dir, 'manifests');
  const out: string[] = [];
  const walk = (d: string, parts: string[]) => {
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.isDirectory()) walk(path.join(d, e.name), [...parts, e.name]);
      else if (e.isFile() && parts.length >= 3) {
        const [host, ns, ...rest] = parts; // host/ns/name(…) + 파일 이름 = 태그
        const name = rest.join('/');
        const base = host === 'registry.ollama.ai' ? (ns === 'library' ? name : `${ns}/${name}`) : `${host}/${ns}/${name}`;
        out.push(`${base}:${e.name}`);
      }
    }
  };
  walk(root, []);
  return out.sort();
}

const hasModels = (d: string) => modelsInDir(d).length > 0;

export type DirSource = 'config' | 'env' | 'user-env' | 'default';

/** 자동으로 찾은 폴더 (설정값 무시) */
export function detectModelsDir(): { path: string; source: Exclude<DirSource, 'config'> } {
  const cands: { path: string; source: Exclude<DirSource, 'config'> }[] = [];
  if (process.env.OLLAMA_MODELS) cands.push({ path: process.env.OLLAMA_MODELS, source: 'env' });
  const reg = userEnvFromRegistry();
  if (reg) cands.push({ path: reg, source: 'user-env' });
  cands.push({ path: path.join(os.homedir(), '.ollama', 'models'), source: 'default' });
  return cands.find((c) => hasModels(c.path)) ?? cands.find((c) => fs.existsSync(c.path)) ?? cands[0];
}

export function ollamaModelsDir(): { path: string; source: DirSource } {
  const cfg = readHarnessConfig().ollamaModelsDir;
  return cfg ? { path: cfg, source: 'config' } : detectModelsDir();
}

export function diskInfo(): { path: string; source: DirSource; free: number; total: number } | null {
  const d = ollamaModelsDir();
  try {
    const st = fs.statfsSync(fs.existsSync(d.path) ? d.path : os.homedir());
    return { ...d, free: st.bavail * st.bsize, total: st.blocks * st.bsize };
  } catch {
    return null;
  }
}

const norm = (s: string) => (s.includes(':') ? s : `${s}:latest`);

/**
 * 폴더 점검: 있는지, 모델이 몇 개인지, Ollama 가 보고하는 모델(/api/tags)과 같은지.
 * ollamaNames 가 null 이면(Ollama 연결 안 됨) 일치 여부는 판단하지 않음.
 */
export function inspectDir(dir: string, ollamaNames: string[] | null) {
  const exists = (() => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } })();
  const found = exists ? modelsInDir(dir) : [];
  let match: 'same' | 'partial' | 'none' | 'unknown' = 'unknown';
  if (ollamaNames) {
    const a = new Set(found.map(norm));
    const b = ollamaNames.map(norm);
    const common = b.filter((x) => a.has(x)).length;
    match = b.length === 0 ? (found.length === 0 ? 'same' : 'none') : common === b.length && a.size === b.length ? 'same' : common > 0 ? 'partial' : 'none';
  }
  return { path: dir, exists, models: found, match };
}
