#!/usr/bin/env node
'use strict';
/**
 * 웹 화면 로그인 계정 추가·삭제·비밀번호 재설정 — 서버 PC 에서 직접 실행.
 * 계정이 하나도 없으면 NCH 가 처음 시작할 때 기본 계정(root / root1234!)을 만들어 주므로 보통은 필요 없고,
 * 비밀번호를 잊었을 때 다시 정하는 용도로 쓴다.
 *
 *   node scripts/useradd.js <아이디>                        계정 추가(이미 있으면 비밀번호만 바꿈) — 두 번 가려 입력
 *   node scripts/useradd.js <아이디> --password <비번>      위와 같지만 확인 없이 바로(스크립트용)
 *   node scripts/useradd.js <아이디> --full                 새로 만들 때 전체 관리자로(기존 계정은 전체 관리자로 올림)
 *   node scripts/useradd.js <아이디> --delete               계정 삭제(마지막 전체 관리자는 못 지움)
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Next 는 web/.env.local 을 자동으로 읽지만 이 스크립트는 node 로 바로 돌므로 직접 읽는다.
// 그래야 서버(DB 사용)와 이 스크립트(파일 사용)가 서로 다른 곳에 계정을 만드는 일이 없다.
// 이미 설정된 환경변수가 있으면 그쪽이 우선.
(function loadEnvLocal() {
  const file = path.join(__dirname, '..', '.env.local');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    process.env[m[1]] = v;
  }
})();

const VIZ_ROOT = process.env.VIZ_ROOT || path.resolve(__dirname, '..', '..');
const DATA_DIR = process.env.VIZ_DATA_DIR || VIZ_ROOT;
const USERS_FILE = path.join(DATA_DIR, '.viz-users.json');

// 환경 변수에 DB 접속 정보가 없으면 환경설정 화면에서 저장한 파일을 쓴다(lib/db.ts 와 같은 규칙)
if (!(process.env.VIZ_DB_HOST && process.env.VIZ_DB_USER && process.env.VIZ_DB_PASSWORD)) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(DATA_DIR, '.viz-db-config.json'), 'utf8'));
    const map = { host: 'VIZ_DB_HOST', port: 'VIZ_DB_PORT', user: 'VIZ_DB_USER', password: 'VIZ_DB_PASSWORD', name: 'VIZ_DB_NAME', ssl: 'VIZ_DB_SSL' };
    for (const [k, env] of Object.entries(map)) if (!process.env[env] && c[k]) process.env[env] = String(c[k]);
  } catch {
    // 파일 없음 — 계정 파일(.viz-users.json) 모드
  }
}
const USERNAME_RE = /^[a-z0-9._@-]{3,64}$/;
const MIN_PASSWORD_LENGTH = 12;
const DEFAULT_PASSWORD = 'root1234!';
const ITERATIONS = 600_000;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const dk = crypto.pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256');
  return `pbkdf2_sha256$${ITERATIONS}$${salt.toString('base64')}$${dk.toString('base64')}`;
}

function dbConfigured() {
  return !!(process.env.VIZ_DB_HOST && process.env.VIZ_DB_USER && process.env.VIZ_DB_PASSWORD);
}

async function withDb(fn) {
  const { Client } = require('pg');
  const ssl = process.env.VIZ_DB_SSL || 'off';
  const client = new Client({
    host: process.env.VIZ_DB_HOST,
    port: Number(process.env.VIZ_DB_PORT || '5432'),
    user: process.env.VIZ_DB_USER,
    password: process.env.VIZ_DB_PASSWORD,
    database: process.env.VIZ_DB_NAME || 'nch',
    ssl: ssl === 'off' ? false : { rejectUnauthorized: ssl === 'verify' },
    connectionTimeoutMillis: 10_000,
  });
  await client.connect();
  try {
    // 서버가 아직 한 번도 안 떴으면 표가 없을 수 있음 — lib/schema.ts 의 nch_users 와 같은 정의
    await client.query(`CREATE TABLE IF NOT EXISTS nch_users (
      username VARCHAR(64) PRIMARY KEY, password_hash TEXT NOT NULL, role VARCHAR(10) NOT NULL DEFAULT 'normal',
      must_change BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    return await fn(client);
  } finally {
    await client.end();
  }
}

function loadUsersFile() {
  try {
    return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')).users || {};
  } catch {
    return {};
  }
}

function saveUsersFile(users) {
  const tmp = `${USERS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ users }, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, USERS_FILE);
}

/** { username: role } */
async function listUsers() {
  if (!dbConfigured()) return Object.fromEntries(Object.entries(loadUsersFile()).map(([k, v]) => [k, v.role === 'full' ? 'full' : 'normal']));
  return withDb(async (c) => Object.fromEntries((await c.query('SELECT username, role FROM nch_users')).rows.map((r) => [r.username, r.role === 'full' ? 'full' : 'normal'])));
}

/**
 * 새 계정 추가 또는 비밀번호 재설정. 기존 계정은 등급을 그대로 두되 --full 이면 전체 관리자로 올림.
 * 새 계정은 계정이 하나도 없거나 --full 이면 전체 관리자, 아니면 관리자. 비밀번호를 정했으니 "바꿔야 함"은 지움.
 */
async function upsertUser(username, passwordHash, role, promote) {
  if (!dbConfigured()) {
    const users = loadUsersFile();
    const prev = users[username];
    users[username] = {
      passwordHash,
      createdAt: (prev && prev.createdAt) || new Date().toISOString(),
      role: promote ? 'full' : (prev && prev.role) || role,
      mustChange: false,
    };
    saveUsersFile(users);
    return;
  }
  await withDb((c) =>
    c.query(
      `INSERT INTO nch_users (username, password_hash, role, must_change) VALUES ($1, $2, $3, FALSE)
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, must_change = FALSE${promote ? ", role = 'full'" : ''}`,
      [username, passwordHash, role],
    ),
  );
}

async function removeUser(username) {
  if (!dbConfigured()) {
    const users = loadUsersFile();
    delete users[username];
    saveUsersFile(users);
    return;
  }
  await withDb((c) => c.query('DELETE FROM nch_users WHERE username = $1', [username]));
}

/**
 * 터미널에 그대로 찍히지 않도록 글자마다 *로 가려 입력받는다(의존성 없이).
 * stdin 리스너를 한 번만 달아 두고(파이프로 들어오면 두 줄이 한 청크로 올 수 있어 호출마다 새로
 * 달면 뒤 호출이 앞 호출 몫까지 먹어버림), readPassword() 를 부를 때마다 "다음 한 줄"을 꺼내 쓴다.
 */
const _stdin = process.stdin;
let _buf = '';
const _waiters = [];
let _stdinReady = false;

function _ensureStdinReader() {
  if (_stdinReady) return;
  _stdinReady = true;
  _stdin.setEncoding('utf8');
  if (_stdin.isTTY) _stdin.setRawMode(true);
  _stdin.resume();
  _stdin.on('data', (chunkRaw) => {
    for (const ch of String(chunkRaw)) {
      if (ch === '\u0003') { process.stdout.write('\n'); process.exit(1); } // Ctrl+C
      if (ch === '\n' || ch === '\r' || ch === '\u0004') {
        process.stdout.write('\n');
        const line = _buf;
        _buf = '';
        const w = _waiters.shift();
        if (w) w(line);
        continue;
      }
      if (ch === '\u007f' || ch === '\b') {
        if (_buf.length) { _buf = _buf.slice(0, -1); process.stdout.write('\b \b'); }
        continue;
      }
      _buf += ch;
      process.stdout.write('*');
    }
  });
}

function _closeStdinReader() {
  if (_stdin.isTTY) _stdin.setRawMode(false);
  _stdin.pause();
}

function readPassword(prompt) {
  _ensureStdinReader();
  process.stdout.write(prompt);
  return new Promise((resolve) => _waiters.push(resolve));
}

async function main() {
  const args = process.argv.slice(2);
  const del = args.includes('--delete');
  const promote = args.includes('--full');
  const flagIdx = args.indexOf('--password');
  const username = (args.find((a, i) => !a.startsWith('--') && !(flagIdx >= 0 && i === flagIdx + 1)) || '').trim().toLowerCase();
  if (!username) {
    console.error('사용법: node scripts/useradd.js <아이디> [--password <비번>] [--full] [--delete]');
    process.exit(2);
  }
  const users = await listUsers();
  if (del) {
    if (!users[username]) {
      console.error(`없는 계정입니다: ${username}`);
      process.exit(1);
    }
    if (users[username] === 'full' && Object.values(users).filter((r) => r === 'full').length <= 1) {
      console.error('마지막 남은 전체 관리자는 지울 수 없습니다. 다른 계정을 먼저 전체 관리자로 만드세요(--full).');
      process.exit(1);
    }
    await removeUser(username);
    console.log(`삭제됨: ${username}`);
    return;
  }

  if (!USERNAME_RE.test(username)) {
    console.error('아이디는 영문 소문자·숫자·._@- 로 3~64자여야 합니다.');
    process.exit(2);
  }
  // --password 는 스크립트·테스트용(확인 입력 없이 바로 씀). 사람이 칠 땐 두 번 물어서 가려 받는다.
  let password, password2;
  if (flagIdx >= 0 && args[flagIdx + 1] !== undefined) {
    password = password2 = args[flagIdx + 1];
  } else {
    password = await readPassword('비밀번호: ');
    password2 = await readPassword('비밀번호 확인: ');
    _closeStdinReader();
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    console.error(`비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다.`);
    process.exit(2);
  }
  if (password === DEFAULT_PASSWORD) {
    console.error('기본 비밀번호는 쓸 수 없습니다.');
    process.exit(2);
  }
  if (password !== password2) {
    console.error('두 비밀번호가 다릅니다.');
    process.exit(2);
  }
  const existed = !!users[username];
  const role = promote || Object.keys(users).length === 0 ? 'full' : 'normal';
  await upsertUser(username, hashPassword(password), role, promote);
  const where = dbConfigured() ? `PostgreSQL ${process.env.VIZ_DB_NAME || 'nch'}.nch_users` : USERS_FILE;
  console.log(`${existed ? '비밀번호 변경됨' : `추가됨(${role === 'full' ? '전체 관리자' : '관리자'})`}: ${username}${promote && existed ? ' — 전체 관리자로 올림' : ''} (${where})`);
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
