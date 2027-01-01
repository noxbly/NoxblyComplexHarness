import { NextRequest, NextResponse } from 'next/server';
import { requireFullAdmin } from '@/lib/admin-guard';
import { DEFAULT_DESIGN_PORTS, designPorts, readHarnessConfig, writeDesignPorts } from '@/lib/harness-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 사이트 주소 참고 허용 포트 (이 PC, .viz-harness.json 의 designPorts) */
export async function GET() {
  const c = readHarnessConfig();
  return NextResponse.json({ ports: designPorts(), defaults: DEFAULT_DESIGN_PORTS, custom: !!c.designPorts });
}

/** 바꾸기 — 전체 관리자만. 본문 { ports: number[] }(1~20개, 1~65535) 또는 { ports: null }(기본값으로). 포트를 열어도 내부 주소 차단은 그대로 */
export async function PUT(req: NextRequest) {
  const g = await requireFullAdmin(req, '허용 포트 변경');
  if (g instanceof NextResponse) return g;
  let body: { ports?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  if (body.ports === null) writeDesignPorts(null, g.me);
  else {
    const list = Array.isArray(body.ports) ? body.ports : [];
    if (list.length < 1 || list.length > 20) return NextResponse.json({ error: '포트는 1~20개여야 합니다.' }, { status: 400 });
    if (list.some((p) => typeof p !== 'number' || !Number.isInteger(p) || p < 1 || p > 65535)) return NextResponse.json({ error: '포트는 1~65535 사이 숫자만 됩니다.' }, { status: 400 });
    writeDesignPorts(list as number[], g.me);
  }
  return NextResponse.json({ ports: designPorts(), defaults: DEFAULT_DESIGN_PORTS, custom: !!readHarnessConfig().designPorts });
}
