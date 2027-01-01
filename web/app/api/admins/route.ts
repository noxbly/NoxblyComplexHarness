import { NextRequest, NextResponse } from 'next/server';
import { createUser, hashPassword, isFullAdmin, loadUsers, passwordProblem, Role, USERNAME_RE } from '@/lib/auth';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 계정 목록 — 로그인한 누구나 볼 수 있음(등급 포함). fixed = 마지막 남은 전체 관리자(지우거나 낮출 수 없음) */
export async function GET() {
  const users = await loadUsers();
  const fulls = Object.values(users).filter((u) => u.role === 'full').length;
  const admins = Object.entries(users)
    .map(([username, info]) => ({ username, createdAt: info.createdAt, role: info.role, fixed: info.role === 'full' && fulls === 1 }))
    // 전체 관리자를 맨 위에, 나머지는 아이디 순
    .sort((a, b) => (a.role === b.role ? a.username.localeCompare(b.username) : a.role === 'full' ? -1 : 1));
  return NextResponse.json({ admins });
}

/** 계정 추가 — 전체 관리자만. 등급(role: full|normal, 기본 normal)을 고름 */
export async function POST(req: NextRequest) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!(await isFullAdmin(me))) return NextResponse.json({ error: '계정 추가는 전체 관리자만 할 수 있습니다.' }, { status: 403 });

  let body: { username?: string; password?: string; passwordConfirm?: string; role?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 });
  }
  const username = String(body.username ?? '').trim().toLowerCase();
  const password = String(body.password ?? '');
  if (!USERNAME_RE.test(username)) return NextResponse.json({ error: '아이디는 영문 소문자·숫자·._@- 로 3~64자여야 합니다.' }, { status: 400 });
  const problem = passwordProblem(password);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  if (password !== String(body.passwordConfirm ?? '')) return NextResponse.json({ error: '비밀번호 확인이 일치하지 않습니다.' }, { status: 400 });

  const reqRole = body.role ?? 'normal';
  if (reqRole !== 'full' && reqRole !== 'normal') return NextResponse.json({ error: '등급은 전체 관리자(full) 또는 관리자(normal)입니다.' }, { status: 400 });
  const role: Role = reqRole;

  const created = await createUser(username, hashPassword(password), role);
  if (!created) return NextResponse.json({ error: '이미 있는 아이디입니다.' }, { status: 409 });
  return NextResponse.json({ username, role }, { status: 201 });
}
