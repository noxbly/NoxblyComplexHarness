import { execFile } from 'child_process';
import { NextRequest, NextResponse } from 'next/server';
import { requireFullAdmin } from '@/lib/admin-guard';
import { HARNESS, PYTHON, VIZ_ROOT } from '@/lib/config';
import { JAVA_SANDBOX_MODES, JavaSandboxMode, writeJavaSandbox } from '@/lib/harness-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** java 실행 격리 (12-26) — 판단은 harness.py 가 함(웹과 하네스가 같은 결과를 보도록). 결과는 JSON 한 줄 */
function harness(args: string[], timeout: number): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    execFile(PYTHON, [HARNESS, ...args], { cwd: VIZ_ROOT, timeout, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }, (err, stdout) => {
      const line = String(stdout).trim().split('\n').pop() ?? '';
      try { resolve(JSON.parse(line)); } catch { resolve({ ok: false, error: err?.message || line || '하네스 응답을 읽지 못했습니다.' }); }
    });
  });
}

/** 상태: { mode, kind(container·securitymanager·unsafe·none), reason, jdk, runtime, image, imageReady } */
export async function GET() {
  return NextResponse.json(await harness(['--java-sandbox-status'], 60000));
}

/** 방식 바꾸기 — 전체 관리자만. 본문 { mode: auto|container|securitymanager|unsafe } */
export async function PUT(req: NextRequest) {
  const g = await requireFullAdmin(req, 'java 실행 격리 변경');
  if (g instanceof NextResponse) return g;
  let body: { mode?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  if (!JAVA_SANDBOX_MODES.includes(body.mode as JavaSandboxMode)) return NextResponse.json({ error: '격리 방식은 auto·container·securitymanager·unsafe 중 하나입니다.' }, { status: 400 });
  writeJavaSandbox(body.mode as JavaSandboxMode, g.me);
  return NextResponse.json(await harness(['--java-sandbox-status'], 60000));
}

/** 컨테이너용 Java 이미지 받기 — 전체 관리자만 (수백 MB, 최대 15분) */
export async function POST(req: NextRequest) {
  const g = await requireFullAdmin(req, 'java 컨테이너 이미지 받기');
  if (g instanceof NextResponse) return g;
  const r = await harness(['--prepare-java-sandbox'], 960000);
  if (!r.ok) return NextResponse.json({ error: `이미지를 받지 못했습니다: ${r.error ?? ''}` }, { status: 502 });
  return NextResponse.json(await harness(['--java-sandbox-status'], 60000));
}
