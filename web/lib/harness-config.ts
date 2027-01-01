/**
 * 이 PC 전용 하네스 설정 (2026-12-25) — VIZ_ROOT/.viz-harness.json (git 제외): 기본 모델 순서(ladder), Ollama 모델 폴더(ollamaModelsDir).
 * 모델은 PC 마다 받은 것이 다르므로 DB 가 아니라 PC 의 파일에 둔다. harness.py 도 같은 파일을 읽어
 * --ladder 없이 실행되면(실행 양식에서 모델 순서를 비운 경우) 이 순서를 쓴다. 파일이 없으면 harness.py 의 CODER_LADDER.
 */
import fs from 'fs';
import path from 'path';
import { VIZ_ROOT } from './config';
import { LADDER_NAME_RE } from './model-catalog';

export const HARNESS_CONFIG_FILE = path.join(VIZ_ROOT, '.viz-harness.json');

/** java 실행 격리 방식 (12-26) — harness.py 의 JAVA_SANDBOX_MODES 와 같음 */
export type JavaSandboxMode = 'auto' | 'container' | 'securitymanager' | 'unsafe';
export const JAVA_SANDBOX_MODES: JavaSandboxMode[] = ['auto', 'container', 'securitymanager', 'unsafe'];

/** 마이그레이션 빌드 확인 방식 (12-26, 마이그레이션 2단계) — migrate-build.py 의 MODES 와 같음 */
export type MigrateBuildMode = 'auto' | 'container' | 'local';
export const MIGRATE_BUILD_MODES: MigrateBuildMode[] = ['auto', 'container', 'local'];

export interface HarnessConfig { ladder?: string[]; ollamaModelsDir?: string; designPorts?: number[]; javaSandbox?: JavaSandboxMode; migrateBuild?: MigrateBuildMode; imageGenDir?: string; updatedAt?: string; updatedBy?: string; }

/** 사이트 주소 참고(디자인 참고 수정 2단계)에서 여는 포트 기본값 — 12-25 사용자 결정으로 8443 포함 */
export const DEFAULT_DESIGN_PORTS = [80, 443, 8443];
const portOk = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 65535;

export function readHarnessConfig(): HarnessConfig {
  try {
    const j = JSON.parse(fs.readFileSync(HARNESS_CONFIG_FILE, 'utf8'));
    const ladder = Array.isArray(j.ladder) ? j.ladder.filter((x: unknown) => typeof x === 'string' && LADDER_NAME_RE.test(x)) : undefined;
    const dir = typeof j.ollamaModelsDir === 'string' && j.ollamaModelsDir.trim() ? j.ollamaModelsDir.trim() : undefined;
    const ports = Array.isArray(j.designPorts) ? Array.from(new Set<number>(j.designPorts.filter(portOk))).sort((a, b) => a - b) : undefined;
    const javaSandbox = JAVA_SANDBOX_MODES.includes(j.javaSandbox) ? (j.javaSandbox as JavaSandboxMode) : undefined;
    const migrateBuild = MIGRATE_BUILD_MODES.includes(j.migrateBuild) ? (j.migrateBuild as MigrateBuildMode) : undefined;
    const imageGenDir = typeof j.imageGenDir === 'string' && j.imageGenDir.trim() ? j.imageGenDir.trim() : undefined;
    return { ladder: ladder?.length ? ladder : undefined, ollamaModelsDir: dir, designPorts: ports?.length ? ports : undefined, javaSandbox, migrateBuild, imageGenDir, updatedAt: j.updatedAt, updatedBy: j.updatedBy };
  } catch {
    return {};
  }
}

/** 일부 항목만 바꿔 저장 (undefined = 그대로, null = 지움). 남은 항목이 없으면 파일 삭제 */
function saveConfig(patch: { ladder?: string[] | null; ollamaModelsDir?: string | null; designPorts?: number[] | null; javaSandbox?: JavaSandboxMode | null; migrateBuild?: MigrateBuildMode | null; imageGenDir?: string | null }, by: string): void {
  let raw: Record<string, unknown> = {};
  try { raw = JSON.parse(fs.readFileSync(HARNESS_CONFIG_FILE, 'utf8')); } catch { /* 없음 */ }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v === null) delete raw[k];
    else raw[k] = v;
  }
  delete raw.updatedAt;
  delete raw.updatedBy;
  if (!Object.keys(raw).length) {
    try { fs.unlinkSync(HARNESS_CONFIG_FILE); } catch { /* 없음 */ }
    return;
  }
  const tmp = `${HARNESS_CONFIG_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...raw, updatedAt: new Date().toISOString(), updatedBy: by }, null, 2), 'utf8');
  fs.renameSync(tmp, HARNESS_CONFIG_FILE);
}

/** ladder 가 null 이면 설정을 지워 harness.py 기본값으로 돌아감 */
export function writeHarnessLadder(ladder: string[] | null, by: string): void {
  saveConfig({ ladder }, by);
}

/** Ollama 모델 폴더(이 PC) — null 이면 자동 찾기로 */
export function writeOllamaModelsDir(dir: string | null, by: string): void {
  saveConfig({ ollamaModelsDir: dir }, by);
}

/** 사이트 주소 참고 허용 포트(이 PC) — 설정이 없으면 DEFAULT_DESIGN_PORTS */
export function designPorts(): number[] {
  return readHarnessConfig().designPorts ?? DEFAULT_DESIGN_PORTS;
}

/** null 이면 기본값(80·443·8443)으로 */
export function writeDesignPorts(ports: number[] | null, by: string): void {
  saveConfig({ designPorts: ports ? Array.from(new Set(ports.filter(portOk))).sort((a, b) => a - b) : null }, by);
}

/** java 실행 격리 방식(이 PC) — null 이면 기본(auto) */
export function writeJavaSandbox(mode: JavaSandboxMode | null, by: string): void {
  saveConfig({ javaSandbox: mode === 'auto' ? null : mode }, by);
}

/** 마이그레이션 빌드 확인 방식(이 PC) — null·auto 면 기본(컨테이너가 있을 때만) */
export function writeMigrateBuild(mode: MigrateBuildMode | null, by: string): void {
  saveConfig({ migrateBuild: mode === 'auto' ? null : mode }, by);
}

/** 12-28 디자인 메뉴: 이미지 생성 엔진(stable-diffusion.cpp)·모델 폴더(이 PC) — null 이면 기본(VIZ_ROOT/tools/sd) */
export function writeImageGenDir(dir: string | null, by: string): void {
  saveConfig({ imageGenDir: dir }, by);
}
