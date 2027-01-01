import { execFile } from 'child_process';
import { NextRequest, NextResponse } from 'next/server';
import { requireFullAdmin } from '@/lib/admin-guard';
import { HARNESS, PYTHON, VIZ_ROOT } from '@/lib/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** harness.py 로 JUnit 콘솔 jar 위치 확인·받기 (12-25 java 2단계). 결과는 JSON 한 줄 */
function harness(args: string[], timeout: number): Promise<{ ok: boolean; path?: string; error?: string; already?: boolean }> {
  return new Promise((resolve) => {
    execFile(PYTHON, [HARNESS, ...args], { cwd: VIZ_ROOT, timeout, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }, (err, stdout) => {
      const line = String(stdout).trim().split('\n').pop() ?? '';
      try { resolve(JSON.parse(line)); } catch { resolve({ ok: false, error: err?.message || line || '하네스 응답을 읽지 못했습니다.' }); }
    });
  });
}

/** 설치 여부 */
export async function GET() {
  const r = await harness(['--find-junit'], 30000);
  return NextResponse.json({ installed: r.ok, path: r.path ?? null });
}

/** 받기 — 전체 관리자만 (Maven Central 에서 약 2.7MB, SHA-1 확인 후 NCH/tools/) */
export async function POST(req: NextRequest) {
  const g = await requireFullAdmin(req, 'JUnit 받기');
  if (g instanceof NextResponse) return g;
  const r = await harness(['--install-junit'], 180000);
  if (!r.ok) return NextResponse.json({ error: `JUnit 을 받지 못했습니다: ${r.error ?? ''}` }, { status: 502 });
  return NextResponse.json({ installed: true, path: r.path ?? null });
}
