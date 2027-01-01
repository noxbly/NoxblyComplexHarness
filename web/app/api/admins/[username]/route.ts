import { NextRequest, NextResponse } from 'next/server';
import { countFullAdmins, deleteUser, isFullAdmin, loadUsers, updateUserRole } from '@/lib/auth';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 계정 삭제 — 전체 관리자만. 자기 자신과 마지막 남은 전체 관리자는 삭제 불가 */
export async function DELETE(req: NextRequest, { params }: { params: { username: string } }) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!(await isFullAdmin(me))) return NextResponse.json({ error: '계정 삭제는 전체 관리자만 할 수 있습니다.' }, { status: 403 });
  const name = params.username.trim().toLowerCase();
  if (name === me) return NextResponse.json({ error: '로그인한 계정은 삭제할 수 없습니다.' }, { status: 400 });
  const target = (await loadUsers())[name];
  if (target?.role === 'full' && (await countFullAdmins()) <= 1) {
    return NextResponse.json({ error: '마지막 남은 전체 관리자는 삭제할 수 없습니다.' }, { status: 400 });
  }
  const removed = await deleteUser(name);
  if (!removed) return NextResponse.json({ error: '없는 계정입니다.' }, { status: 404 });
  return NextResponse.json({ ok: true });
}

/** 등급 변경 — 전체 관리자만. 자기 자신과 마지막 남은 전체 관리자는 못 바꿈(전체 관리자가 사라지는 사고 방지) */
export async function PATCH(req: NextRequest, { params }: { params: { username: string } }) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!(await isFullAdmin(me))) return NextResponse.json({ error: '등급 변경은 전체 관리자만 할 수 있습니다.' }, { status: 403 });
  let body: { role?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 });
  }
  const role = body.role;
  if (role !== 'full' && role !== 'normal') return NextResponse.json({ error: '등급은 전체 관리자(full) 또는 관리자(normal)입니다.' }, { status: 400 });
  const name = params.username.trim().toLowerCase();
  if (name === me) return NextResponse.json({ error: '자기 계정의 등급은 바꿀 수 없습니다.' }, { status: 400 });
  if (role === 'normal' && (await loadUsers())[name]?.role === 'full' && (await countFullAdmins()) <= 1) {
    return NextResponse.json({ error: '마지막 남은 전체 관리자는 낮출 수 없습니다.' }, { status: 400 });
  }
  const ok = await updateUserRole(name, role);
  if (!ok) return NextResponse.json({ error: '없는 계정입니다.' }, { status: 404 });
  return NextResponse.json({ username: name, role });
}
