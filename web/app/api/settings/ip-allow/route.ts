import { NextRequest, NextResponse } from 'next/server';
import { isFullAdmin } from '@/lib/auth';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { isLocalRequest } from '@/lib/host-edge';
import { addEntry, envEntries, InvalidEntry, listEntries, normalizeCidr, removeEntry } from '@/lib/ip-allow';
import { clientIpFrom, publicHosts } from '@/lib/ipgate-edge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 환경설정 — 외부 주소(VIZ_PUBLIC_HOSTS)로 들어오는 접속의 허용 IP(lib/ip-allow.ts). 전체 관리자만(보기·바꾸기 모두).
 * 이 PC(localhost) 접속은 목록과 상관없이 늘 된다. 추가는 10초, 삭제는 1분 안에 반영(미들웨어 캐시).
 */
async function guard(req: NextRequest): Promise<{ me: string } | NextResponse> {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me || !(await isFullAdmin(me))) return NextResponse.json({ error: '접속 허용 IP 는 전체 관리자만 보고 바꿀 수 있습니다.' }, { status: 403 });
  return { me };
}

function state(req: NextRequest) {
  return {
    entries: listEntries(),
    envEntries: envEntries(),
    publicHosts: [...publicHosts()],
    // 지금 이 화면을 연 곳 — 외부 주소로 열었으면 nginx 가 넘긴 IP(등록 도움용), 이 PC 면 null
    myIp: isLocalRequest(req.headers) ? null : clientIpFrom(req.headers),
  };
}

export async function GET(req: NextRequest) {
  const g = await guard(req);
  if (g instanceof NextResponse) return g;
  return NextResponse.json(state(req));
}

export async function POST(req: NextRequest) {
  const g = await guard(req);
  if (g instanceof NextResponse) return g;
  let body: { cidr?: string; note?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 });
  }
  try {
    addEntry(String(body.cidr ?? '').slice(0, 60), String(body.note ?? ''), g.me);
  } catch (e) {
    if (e instanceof InvalidEntry) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
  return NextResponse.json(state(req), { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const g = await guard(req);
  if (g instanceof NextResponse) return g;
  let cidr: string;
  try {
    cidr = normalizeCidr(req.nextUrl.searchParams.get('cidr') ?? '');
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
  if (!removeEntry(cidr)) return NextResponse.json({ error: '없는 항목입니다.' }, { status: 404 });
  return NextResponse.json(state(req));
}
