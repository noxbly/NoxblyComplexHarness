/**
 * 웹 화면 로그인 — NCH 자체 계정.
 *
 * - 계정은 비밀번호 해시만(PBKDF2-SHA256, 60만 회) 저장. PostgreSQL 이 설정돼 있으면 ``nch_users`` 표,
 *   아니면 로컬 파일(``VIZ_ROOT/.viz-users.json``).
 * - 계정이 하나도 없으면 처음 읽을 때 기본 계정 ``root`` / ``root1234!`` 를 전체 관리자로 만든다.
 *   이 계정은 "비밀번호를 바꿔야 함"(mustChange) 상태로 시작하고, 바꾸기 전에는
 *   비밀번호 변경 화면만 쓸 수 있으며 이 PC(localhost)에서만 로그인할 수 있다(middleware.ts·api/auth/login).
 * - 등급: ``full``(전체 관리자)·``normal``(관리자). 전체 관리자만 계정 추가·삭제·등급 변경·다른 계정 비밀번호 변경.
 *   마지막 남은 전체 관리자는 지우거나 낮출 수 없다(아무도 관리할 수 없게 되는 사고 방지).
 * - 비밀번호를 잊으면 서버에서 ``node scripts/useradd.js <아이디>`` 로 다시 정한다.
 * - 같은 IP·아이디로 10분 안에 5번 틀리면 10분 동안 막는다.
 * - 세션 토큰 서명·검증은 lib/auth-edge.ts(미들웨어도 같이 씀).
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import * as db from './db';
import { VIZ_ROOT } from './config';

export { issueToken, readToken, SESSION_COOKIE, SESSION_SECONDS } from './auth-edge';

const ITERATIONS = 600_000;
const MAX_FAILS = 5;
const LOCK_SECONDS = 600;
/** 영문 소문자·숫자·._@- , 3~64자 — 이메일을 아이디로 써도 됨 */
export const USERNAME_RE = /^[a-z0-9._@-]{3,64}$/;
export const MIN_PASSWORD_LENGTH = 12;

/** 계정이 하나도 없을 때 만드는 기본 계정 — 첫 로그인 때 비밀번호를 바꿔야 함 */
export const DEFAULT_USERNAME = 'root';
export const DEFAULT_PASSWORD = 'root1234!';

const USERS_FILE = path.join(VIZ_ROOT, '.viz-users.json');

// ── 등급 ──────────────────────────────────────────────────────────────
export type Role = 'full' | 'normal';
export const asRole = (stored: unknown): Role => (stored === 'full' ? 'full' : 'normal');

export interface UserRecord {
  passwordHash: string;
  createdAt: string;
  role: Role;
  /** 기본 비밀번호 그대로 — 바꾸기 전에는 비밀번호 변경만 가능 */
  mustChange: boolean;
}

/** 로그인한 아이디의 등급 — 계정이 없어졌거나 계정 저장소에 닿지 않으면 null */
export async function roleOfUser(username: string | null | undefined): Promise<Role | null> {
  if (!username) return null;
  try {
    const u = (await loadUsers())[username];
    return u ? u.role : null;
  } catch {
    return null;
  }
}
export const isFullAdmin = async (username: string | null | undefined): Promise<boolean> => (await roleOfUser(username)) === 'full';

export class LockedOut extends Error {}

// ── 비밀번호 ───────────────────────────────────────────────────────────

export function hashPassword(password: string, iterations = ITERATIONS): string {
  const salt = crypto.randomBytes(16);
  const dk = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  return `pbkdf2_sha256$${iterations}$${salt.toString('base64')}$${dk.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const [algo, itersStr, saltB64, hashB64] = stored.split('$');
    if (algo !== 'pbkdf2_sha256') return false;
    const dk = crypto.pbkdf2Sync(password, Buffer.from(saltB64, 'base64'), Number(itersStr), 32, 'sha256');
    const expected = Buffer.from(hashB64, 'base64');
    return dk.length === expected.length && crypto.timingSafeEqual(dk, expected);
  } catch {
    return false;
  }
}

/** 새 비밀번호 규칙 — 맞으면 null, 아니면 이유 */
export function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다.`;
  if (password === DEFAULT_PASSWORD) return '기본 비밀번호는 쓸 수 없습니다.';
  return null;
}

// 아이디가 없을 때도 같은 시간이 걸리게 비교할 가짜 해시
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

// ── 계정 파일(DB 미설정 시) ───────────────────────────────────────────────

type StoredUser = Partial<UserRecord> & { passwordHash: string };

function readFileUsers(): Record<string, StoredUser> {
  try {
    const data = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
    return data.users ?? {};
  } catch {
    return {};
  }
}

function writeFileUsers(users: Record<string, StoredUser>): void {
  const tmp = `${USERS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ users }, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, USERS_FILE);
}

const fromStored = (u: StoredUser): UserRecord => ({
  passwordHash: u.passwordHash,
  createdAt: u.createdAt ?? new Date(0).toISOString(),
  role: asRole(u.role),
  mustChange: u.mustChange === true,
});

interface UserRow {
  username: string;
  password_hash: string;
  created_at: Date | string;
  role: string | null;
  must_change: boolean;
}

// ── 기본 계정 ──────────────────────────────────────────────────────────

/** 계정이 하나도 없으면 root 를 만든다. 동시에 여러 요청이 와도 한 번만(DB 는 ON CONFLICT 로 한 번 더 막음). */
async function ensureDefaultUser(count: number): Promise<boolean> {
  if (count > 0) return false;
  const hash = hashPassword(DEFAULT_PASSWORD);
  if (!db.configured()) {
    const users = readFileUsers();
    if (Object.keys(users).length > 0) return false;
    users[DEFAULT_USERNAME] = { passwordHash: hash, createdAt: new Date().toISOString(), role: 'full', mustChange: true };
    writeFileUsers(users);
  } else {
    await db.exec(
      `INSERT INTO nch_users (username, password_hash, role, must_change)
       SELECT $1, $2, 'full', TRUE WHERE NOT EXISTS (SELECT 1 FROM nch_users) ON CONFLICT (username) DO NOTHING`,
      [DEFAULT_USERNAME, hash],
    );
  }
  console.warn(`[auth] 계정이 없어 기본 계정(${DEFAULT_USERNAME})을 만들었습니다 — 첫 로그인 때 비밀번호를 바꿔야 합니다.`);
  return true;
}

async function readUsers(): Promise<Record<string, UserRecord>> {
  const users: Record<string, UserRecord> = {};
  if (!db.configured()) {
    for (const [name, u] of Object.entries(readFileUsers())) users[name] = fromStored(u);
    return users;
  }
  const rows = await db.query<UserRow>('SELECT username, password_hash, created_at, role, must_change FROM nch_users');
  for (const r of rows) {
    users[r.username] = {
      passwordHash: r.password_hash,
      createdAt: new Date(r.created_at).toISOString(),
      role: asRole(r.role),
      mustChange: r.must_change === true,
    };
  }
  return users;
}

/** 전체 계정 — 목록 화면(/admins)·로그인에서 씀. 계정이 없으면 기본 계정을 만들고 다시 읽음. */
export async function loadUsers(): Promise<Record<string, UserRecord>> {
  const users = await readUsers();
  if (await ensureDefaultUser(Object.keys(users).length)) return readUsers();
  return users;
}

/** 전체 관리자 수 */
export async function countFullAdmins(): Promise<number> {
  return Object.values(await loadUsers()).filter((u) => u.role === 'full').length;
}

/** 새 계정 — 이미 있으면 false(API 라우트가 409로 응답) */
export async function createUser(username: string, passwordHash: string, role: Role = 'normal'): Promise<boolean> {
  if (!db.configured()) {
    const users = readFileUsers();
    if (users[username]) return false;
    users[username] = { passwordHash, createdAt: new Date().toISOString(), role, mustChange: false };
    writeFileUsers(users);
    return true;
  }
  const n = await db.exec(
    'INSERT INTO nch_users (username, password_hash, role) VALUES ($1, $2, $3) ON CONFLICT (username) DO NOTHING',
    [username, passwordHash, role],
  );
  return n > 0;
}

/** 비밀번호 재설정 — 없는 아이디면 false. 바꾸면 "바꿔야 함" 표시도 지움. */
export async function updateUserPassword(username: string, passwordHash: string): Promise<boolean> {
  if (!db.configured()) {
    const users = readFileUsers();
    if (!users[username]) return false;
    users[username] = { ...users[username], passwordHash, mustChange: false };
    writeFileUsers(users);
    return true;
  }
  return (await db.exec('UPDATE nch_users SET password_hash = $1, must_change = FALSE WHERE username = $2', [passwordHash, username])) > 0;
}

/** 등급 변경 — 없는 아이디면 false (마지막 전체 관리자 보호는 호출하는 쪽에서) */
export async function updateUserRole(username: string, role: Role): Promise<boolean> {
  if (!db.configured()) {
    const users = readFileUsers();
    if (!users[username]) return false;
    users[username] = { ...users[username], role };
    writeFileUsers(users);
    return true;
  }
  return (await db.exec('UPDATE nch_users SET role = $1 WHERE username = $2', [role, username])) > 0;
}

/** 계정 삭제 — 없는 아이디면 false */
export async function deleteUser(username: string): Promise<boolean> {
  if (!db.configured()) {
    const users = readFileUsers();
    if (!users[username]) return false;
    delete users[username];
    writeFileUsers(users);
    return true;
  }
  return (await db.exec('DELETE FROM nch_users WHERE username = $1', [username])) > 0;
}

// ── 로그인 시도 제한 (프로세스 메모리 — 서버 재시작하면 풀림) ────────────
const fails = new Map<string, number[]>();

function failKey(ip: string | null, username: string): string {
  return `${ip || '-'}|${username.toLowerCase()}`;
}

export function isLocked(ip: string | null, username: string, now = Date.now()): boolean {
  const key = failKey(ip, username);
  const recent = (fails.get(key) ?? []).filter((t) => now - t < LOCK_SECONDS * 1000);
  fails.set(key, recent);
  return recent.length >= MAX_FAILS;
}

function recordFail(ip: string | null, username: string, now: number): void {
  const key = failKey(ip, username);
  const list = fails.get(key) ?? [];
  list.push(now);
  fails.set(key, list);
}

export interface AuthResult { username: string; mustChange: boolean }

/** 맞으면 정리된 아이디와 "비밀번호를 바꿔야 함" 여부, 아니면 null. 잠겨 있으면 LockedOut 예외. */
export async function authenticate(username: string, password: string, ip: string | null, now = Date.now()): Promise<AuthResult | null> {
  const name = (username || '').trim().toLowerCase();
  if (isLocked(ip, name, now)) throw new LockedOut();
  const record = (await loadUsers())[name];
  const ok = verifyPassword(password || '', record?.passwordHash || DUMMY_HASH) && !!record;
  if (!ok) {
    recordFail(ip, name, now);
    return null;
  }
  fails.delete(failKey(ip, name));
  return { username: name, mustChange: record.mustChange };
}
