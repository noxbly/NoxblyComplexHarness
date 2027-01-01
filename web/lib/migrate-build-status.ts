import { execFile } from 'child_process';
import path from 'path';
import { PYTHON, VIZ_ROOT } from './config';

/** migrate-build.py --status — 방식(auto·container·local)·실제로 쓸 방식(kind)·JDK 21·Maven·컨테이너 */
export interface MigrateBuildStatus { ok: boolean; mode: 'auto' | 'container' | 'local'; kind: 'container' | 'local' | 'none'; reason: string; container: string | null; jdk21: string | null; maven: string | null; image: string; error?: string }

export function migrateBuildStatus(): Promise<MigrateBuildStatus> {
  return new Promise((resolve) => {
    execFile(PYTHON, [path.join(VIZ_ROOT, 'migrate-build.py'), '--status'], { cwd: VIZ_ROOT, timeout: 90000, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }, (err, stdout) => {
      const line = String(stdout).trim().split('\n').pop() ?? '';
      try { resolve(JSON.parse(line)); } catch {
        resolve({ ok: false, mode: 'auto', kind: 'none', reason: '빌드 확인 상태를 읽지 못했습니다.', container: null, jdk21: null, maven: null, image: '', error: err?.message || line });
      }
    });
  });
}

/** migrate-repair.py --status — aider 가 있는지, 사다리 모델(로컬·클라우드) (3단계) */
export interface MigrateRepairStatus { ok: boolean; aider: boolean; models: { id: string; local: boolean }[]; error?: string }

export function migrateRepairStatus(): Promise<MigrateRepairStatus> {
  return new Promise((resolve) => {
    execFile(PYTHON, [path.join(VIZ_ROOT, 'migrate-repair.py'), '--status'], { cwd: VIZ_ROOT, timeout: 60000, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }, (err, stdout) => {
      const line = String(stdout).trim().split('\n').pop() ?? '';
      try { resolve(JSON.parse(line)); } catch { resolve({ ok: false, aider: false, models: [], error: err?.message || line }); }
    });
  });
}
