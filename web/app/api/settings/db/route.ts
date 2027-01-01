import { NextRequest, NextResponse } from 'next/server';
import { isFullAdmin } from '@/lib/auth';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import * as db from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 환경설정 — DB(PostgreSQL) 접속 정보.
 *  · 전체 관리자만(보기·바꾸기 모두)
 *  · 비밀번호는 평문 대신 설정 여부만 내려줌
 *  · 환경 변수(VIZ_DB_*, .env.local 포함)로 설정돼 있으면 화면에서 못 바꿈(409)
 *  · 저장 전에 실제로 접속해 보고 성공해야 저장
 *  · 접속 대상(호스트·포트·사용자)이나 암호화 방식을 바꾸면 비밀번호를 다시 받아야 함 — 비워 두면 기존 비밀번호를 쓰는데,
 *    그 상태로 대상을 바꾸면 지금 DB 비밀번호를 임의의 서버나 암호화 없는 연결로 보내게 되므로(유출 방지)
 */
async function guard(req: NextRequest) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  return (await isFullAdmin(me)) ? null : NextResponse.json({ error: 'DB 접속 정보는 전체 관리자만 보고 바꿀 수 있습니다.' }, { status: 403 });
}

export async function GET(req: NextRequest) {
  const denied = await guard(req);
  if (denied) return denied;
  return NextResponse.json(db.publicSettings());
}

export async function POST(req: NextRequest) {
  const denied = await guard(req);
  if (denied) return denied;
  if (db.fromEnv()) {
    return NextResponse.json({ error: '환경 변수(VIZ_DB_HOST 등)로 설정돼 있어 화면에서는 바꿀 수 없습니다.' }, { status: 409 });
  }
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 });
  }
  const str = (k: string, max: number) => String(body[k] ?? '').trim().slice(0, max);
  const host = str('host', 255), port = str('port', 10) || db.DEFAULT_PORT, user = str('user', 128), name = str('name', 128) || db.DEFAULT_NAME;
  const ssl = db.asSsl(body.ssl);
  const password = String(body.password ?? '').slice(0, 255);
  if (!host || !user) return NextResponse.json({ error: '호스트와 사용자를 입력하세요.' }, { status: 400 });
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) return NextResponse.json({ error: '포트는 1~65535 숫자여야 합니다.' }, { status: 400 });

  const cur = db.settings();
  const targetChanged = host !== cur.host || port !== (cur.port || db.DEFAULT_PORT) || user !== cur.user || ssl !== cur.ssl;
  if (!password && (targetChanged || !cur.password)) {
    return NextResponse.json({ error: '호스트·포트·사용자·암호화 방식을 바꿀 때(또는 처음 저장할 때)는 비밀번호를 입력하세요.' }, { status: 400 });
  }
  const next = { host, port, user, name, ssl, password: password || cur.password };
  const err = await db.testConnection(next);
  if (err) return NextResponse.json({ error: `DB 접속 실패: ${err}` }, { status: 400 });
  db.saveSettings(next);
  return NextResponse.json(db.publicSettings());
}
