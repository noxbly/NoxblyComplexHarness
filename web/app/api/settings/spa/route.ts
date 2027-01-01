import { execFile } from 'child_process';
import { NextRequest, NextResponse } from 'next/server';
import { requireFullAdmin } from '@/lib/admin-guard';
import { HARNESS, PYTHON, VIZ_ROOT } from '@/lib/config';
import { SPA_FRAMEWORKS, type SpaFramework } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** SPA 템플릿 의존성 (12-26) — 상태·설치는 harness.py 가 함. 결과는 JSON 한 줄 */
function harness(args: string[], timeout: number): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    execFile(PYTHON, [HARNESS, ...args], { cwd: VIZ_ROOT, timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }, (err, stdout) => {
      const line = String(stdout).trim().split('\n').pop() ?? '';
      try { resolve(JSON.parse(line)); } catch { resolve({ ok: false, error: err?.message || line || '하네스 응답을 읽지 못했습니다.' }); }
    });
  });
}

/** 상태: { node, runtime, frameworks: { react|vue|next: { installed, target, label, sandbox?, reason? } } } */
export async function GET() {
  return NextResponse.json(await harness(['--spa-status'], 60000));
}

/** 설치 — 전체 관리자만. 본문 { frameworks: ['react', …] } (npm ci --ignore-scripts, Next.js 는 약 360MB·1분 이상) */
export async function POST(req: NextRequest) {
  const g = await requireFullAdmin(req, 'SPA 템플릿 설치');
  if (g instanceof NextResponse) return g;
  let body: { frameworks?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  const fws = Array.isArray(body.frameworks) ? body.frameworks.filter((f): f is SpaFramework => SPA_FRAMEWORKS.includes(f as SpaFramework)) : [];
  if (!fws.length) return NextResponse.json({ error: '설치할 프레임워크(react·vue·next)를 고르세요.' }, { status: 400 });
  const r = await harness(['--install-spa', fws.join(',')], 2400000);
  if (!r.ok) return NextResponse.json({ error: `설치하지 못했습니다: ${JSON.stringify(r.frameworks ?? r.error ?? '').slice(0, 400)}` }, { status: 502 });
  return NextResponse.json(await harness(['--spa-status'], 60000));
}
