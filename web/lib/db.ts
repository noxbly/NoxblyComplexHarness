/**
 * PostgreSQL 저장소(선택) — 여럿이 함께 쓰는 서버에서 계정·실행 기록·대화를 한곳에 모을 때.
 *
 * 접속 정보(``VIZ_DB_HOST`` 등)가 없으면 ``configured()`` 가 false 이고, 모든 기능이 파일 저장
 * (``VIZ_ROOT`` 아래 ``.viz-*.json``·``runs/``·``assist/``)으로 동작한다. 설치 파일·PC 한 대는 이쪽이 기본.
 *
 * 표는 NCH 전용(``nch_*``)이며 처음 접속할 때 ``CREATE TABLE IF NOT EXISTS`` 로 스스로 만든다(lib/schema.ts).
 * 다른 서비스와 같이 쓰는 표는 없다.
 */
import fs from 'fs';
import path from 'path';
import { Pool, type PoolClient } from 'pg';
import { VIZ_ROOT } from './config';
import { SCHEMA_SQL } from './schema';

/**
 * 접속 정보 출처:
 *  1) 환경 변수 VIZ_DB_*(web/.env.local 포함)가 있으면 그것 — 화면에서는 읽기 전용
 *  2) 없으면 환경설정 화면에서 저장한 파일 VIZ_ROOT/.viz-db-config.json (비밀번호 평문 — git 제외, 소유자만 읽기)
 */
export const DB_CONFIG_FILE = path.join(VIZ_ROOT, '.viz-db-config.json');
export const DEFAULT_PORT = '5432';
export const DEFAULT_NAME = 'nch';

/** ssl: off(암호화 안 함, 같은 PC·사내망) · require(암호화, 인증서 확인 안 함) · verify(암호화 + 인증서 확인) */
export type SslMode = 'off' | 'require' | 'verify';
export const SSL_MODES: SslMode[] = ['off', 'require', 'verify'];

export interface DbSettings { host: string; port: string; user: string; password: string; name: string; ssl: SslMode; }

export type Row = Record<string, unknown>;

function fileSettings(): Partial<DbSettings> {
  try {
    const d = JSON.parse(fs.readFileSync(DB_CONFIG_FILE, 'utf8'));
    return d && typeof d === 'object' ? d : {};
  } catch {
    return {};
  }
}

export const asSsl = (v: unknown): SslMode => (SSL_MODES.includes(v as SslMode) ? (v as SslMode) : 'off');

/** 환경 변수로 설정돼 있는가(HOST·USER·PASSWORD 셋 다) — 이때는 화면에서 못 바꿈 */
export function fromEnv(): boolean {
  return !!(process.env.VIZ_DB_HOST && process.env.VIZ_DB_USER && process.env.VIZ_DB_PASSWORD);
}

export function settings(): DbSettings {
  const f = fileSettings();
  const pick = (env: string, key: keyof DbSettings) => process.env[env] || String(f[key] ?? '');
  return {
    host: pick('VIZ_DB_HOST', 'host'),
    port: pick('VIZ_DB_PORT', 'port') || DEFAULT_PORT,
    user: pick('VIZ_DB_USER', 'user'),
    password: pick('VIZ_DB_PASSWORD', 'password'),
    name: pick('VIZ_DB_NAME', 'name') || DEFAULT_NAME,
    ssl: asSsl(process.env.VIZ_DB_SSL || f.ssl),
  };
}

export function configured(): boolean {
  const s = settings();
  return !!(s.host && s.user && s.password);
}

/** 화면에 보여줄 값 — 비밀번호는 평문 대신 설정 여부만 */
export function publicSettings() {
  const s = settings();
  return {
    host: s.host, port: s.port, user: s.user, name: s.name, ssl: s.ssl,
    passwordSet: !!s.password, configured: configured(), source: fromEnv() ? ('env' as const) : ('file' as const),
  };
}

function poolConfig(s: DbSettings) {
  return {
    host: s.host,
    port: Number(s.port || DEFAULT_PORT),
    user: s.user,
    password: s.password,
    database: s.name || DEFAULT_NAME,
    ssl: s.ssl === 'off' ? false : { rejectUnauthorized: s.ssl === 'verify' },
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    max: 5,
  };
}

const keyOf = (s: DbSettings) => JSON.stringify([s.host, s.port, s.user, s.password, s.name, s.ssl]);

// 라우트마다 모듈이 따로 묶여도 풀은 하나만(개발 서버의 다시 읽기에도 접속이 쌓이지 않게)
interface State { key: string; pool: Pool | null; schema: Promise<void> | null }
const g = globalThis as unknown as { __nchDb1?: State };
const st: State = g.__nchDb1 ?? (g.__nchDb1 = { key: '', pool: null, schema: null });

function pool(): Pool {
  const s = settings();
  const key = keyOf(s);
  if (!st.pool || st.key !== key) {
    const old = st.pool;
    st.pool = new Pool(poolConfig(s));
    st.pool.on('error', (e) => console.warn('[db] 쉬고 있던 접속 오류:', e.message));
    st.key = key;
    st.schema = null;
    if (old) old.end().catch(() => {});
  }
  return st.pool;
}

/** 표 만들기 — 접속 대상마다 한 번(실패하면 다음 호출 때 다시) */
function ensureSchema(p: Pool): Promise<void> {
  if (!st.schema) {
    st.schema = p.query(SCHEMA_SQL).then(() => undefined).catch((e) => { st.schema = null; throw e; });
  }
  return st.schema;
}

/** 지금 접속 대상의 이름(대상이 바뀌었는지 알아볼 때) */
export const targetKey = () => { const s = settings(); return `${s.host}:${s.port}/${s.name}`; };

/** 쿼리 도우미 — 자리표시는 $1, $2 … */
export interface Conn {
  query<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  /** 바뀐 행 수 */
  exec(sql: string, params?: unknown[]): Promise<number>;
}

const wrap = (c: PoolClient): Conn => ({
  async query<T = Row>(sql: string, params: unknown[] = []) {
    return (await c.query(sql, params)).rows as T[];
  },
  async exec(sql: string, params: unknown[] = []) {
    return (await c.query(sql, params)).rowCount ?? 0;
  },
});

/** 접속 하나를 빌려 쓰고 돌려준다(표가 없으면 먼저 만든다). */
export async function withConnection<T>(fn: (conn: Conn) => Promise<T>): Promise<T> {
  const p = pool();
  await ensureSchema(p);
  const c = await p.connect();
  try {
    return await fn(wrap(c));
  } finally {
    c.release();
  }
}

/** 한 번에 끝나는 조회 */
export const query = <T = Row>(sql: string, params: unknown[] = []) => withConnection((c) => c.query<T>(sql, params));
/** 한 번에 끝나는 쓰기 — 바뀐 행 수 */
export const exec = (sql: string, params: unknown[] = []) => withConnection((c) => c.exec(sql, params));

/** 주어진 값으로 실제로 접속해 본다(저장 안 함) — 실패하면 이유 문자열 */
export async function testConnection(s: DbSettings): Promise<string | null> {
  const p = new Pool({ ...poolConfig(s), max: 1 });
  try {
    await p.query('SELECT 1');
    return null;
  } catch (e) {
    return (e as Error).message || String(e);
  } finally {
    await p.end().catch(() => {});
  }
}

/** 화면에서 저장 — 파일 권한은 소유자만(가능한 OS 에서). 다음 호출부터 새 접속 정보로 풀을 다시 만든다. */
export function saveSettings(s: DbSettings): void {
  const tmp = `${DB_CONFIG_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, DB_CONFIG_FILE);
}
