/**
 * 마이그레이션 단계 결과 → 원본 대비 git 패치 (2026-12-26 patch route 에서 옮김, 12-27 GitHub 브랜치 내보내기와 같이 씀)
 * 만든 패치는 <마이그레이션>/patches/<단계>.patch 에 두고, 결과 압축이 더 새로우면 다시 만든다.
 */
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { PYTHON, VIZ_ROOT } from './config';
import {
  MigrationMeta, boot35ZipPath, boot4ZipPath, convertedPath, encodedZipPath, linuxZipPath, repairedPath, sourceArchive, springZipPath,
} from './migrations';

export const STAGES: Record<string, { label: string; zip: (id: string) => string; done: (m: MigrationMeta) => boolean }> = {
  fix: { label: '자동 변환', zip: convertedPath, done: (m) => m.fix?.status === 'done' },
  spring: { label: 'Spring 판 올리기', zip: springZipPath, done: (m) => m.spring?.status === 'done' },
  boot35: { label: 'Boot 3.5 올리기', zip: boot35ZipPath, done: (m) => m.boot35?.status === 'done' },
  boot4: { label: 'Boot 4.2 올리기', zip: boot4ZipPath, done: (m) => m.boot4?.status === 'done' },
  repair: { label: '남은 오류 고치기', zip: repairedPath, done: (m) => m.repair?.status === 'done' },
  linux: { label: 'Linux 전환', zip: linuxZipPath, done: (m) => m.linux?.status === 'done' },
  encoding: { label: '인코딩 변환', zip: encodedZipPath, done: (m) => m.encoding?.status === 'done' },
};

function makePatch(original: string, result: string, out: string, label: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(PYTHON, [path.join(VIZ_ROOT, 'migrate-patch.py'), original, result, '--out', out, '--label', label],
      { cwd: VIZ_ROOT, windowsHide: true, timeout: 120_000, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } },
      (err, _stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().slice(-300))) : resolve()));
  });
}

export class PatchError extends Error { constructor(msg: string, public status: number) { super(msg); } }

/** 단계 패치 파일 경로 — 없거나 오래됐으면 만듦 */
export async function stagePatch(m: MigrationMeta, stage: string): Promise<{ file: string; label: string }> {
  const s = STAGES[stage];
  if (!s) throw new PatchError('알 수 없는 단계입니다.', 400);
  const zip = s.zip(m.id);
  const original = sourceArchive(m, 'original');
  if (!s.done(m) || !fs.existsSync(zip)) throw new PatchError('이 단계의 결과가 없습니다.', 404);
  if (!original || !fs.existsSync(original)) throw new PatchError('원본 압축 파일이 없습니다.', 404);

  // <마이그레이션>/fix/converted.zip → <마이그레이션>/patches/<단계>.patch
  const dir = path.join(path.dirname(path.dirname(convertedPath(m.id))), 'patches');
  const out = path.join(dir, `${stage}.patch`);
  try {
    const fresh = fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(zip).mtimeMs;
    if (!fresh) {
      fs.mkdirSync(dir, { recursive: true });
      await makePatch(original, zip, out, s.label);
    }
  } catch (e) {
    throw new PatchError(`패치를 만들지 못했습니다: ${(e as Error).message}`, 500);
  }
  return { file: out, label: s.label };
}
