/**
 * 코드 어시스턴트 대화를 다른 PC 에서도 보기 (2027-01-01, 사용자 요청·결정: 대화를 DB 에도 저장, 본인 것만, 보기 전용)
 *
 * 원본은 지금처럼 assist/<id>/chats/*.json 이고, PostgreSQL 이 설정돼 있으면 nch_assist_chats 표에 사본을 둔다
 * (표는 lib/schema.ts). 올린 압축·소스 파일은 DB 로 보내지 않지만,
 * 답과 근거 인용에 들어 있는 소스 일부는 대화와 함께 저장된다.
 *
 * - 저장·삭제는 뒤에서 차례로(묻기를 늦추지 않음). 실패하면 dirty 로 두고, 다음에 목록을 볼 때 이 PC 의 대화와 DB 를 다시 맞춘다.
 *   그래서 이 기능 전에 만든 대화·DB 가 꺼진 동안의 대화와 삭제도 따라잡는다.
 * - '이 PC' 는 assist/.device.json 의 아이디. 폴더째 다른 PC 로 복사하면 컴퓨터 이름이 달라 새 아이디를 받는다
 *   (그대로 쓰면 서로의 대화를 '지운 대화'로 보고 DB 에서 지움).
 * - HARNESS_ASSIST_DIR(회귀 시험용 임시 폴더)이면 아무것도 안 함 — 시험 대화가 함께 쓰는 DB 에 올라가지 않게.
 */
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Chat } from './assist';
import * as db from './db';

export interface OtherChat { projectId: string; projectName: string; id: string; title: string; updatedAt: string; count: number; device: string }

const MAX_BYTES = 8 * 1024 * 1024;
const PROJECT_RE = /^\d{8}-\d{6}-[a-z0-9]{4}$/;
const FILE_RE = /^(c-[a-z0-9]{10})\.json$/;

interface State { chain: Promise<void>; dirty: boolean; ready: string }
// 라우트마다 모듈이 따로 묶여도 저장·삭제 순서가 뒤바뀌지 않게 하나만
const g = globalThis as unknown as { __vizAssistShare1?: State };
const st: State = g.__vizAssistShare1 ?? (g.__vizAssistShare1 = { chain: Promise.resolve(), dirty: true, ready: '' });

export const shareEnabled = () => !process.env.HARNESS_ASSIST_DIR && db.configured();

const readJson = <T>(p: string): T | null => { try { return JSON.parse(fs.readFileSync(p, 'utf8')) as T; } catch { return null; } };

function device(dir: string): { id: string; name: string } {
  const name = os.hostname().replace(/\.local$/, '').slice(0, 100);
  const p = path.join(dir, '.device.json');
  const d = readJson<{ id: string; name: string }>(p);
  if (d?.id && d.name === name) return d;
  const n = { id: crypto.randomBytes(8).toString('hex'), name };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(p, JSON.stringify(n));
  return n;
}

type Conn = db.Conn;
/** 접속 대상이 바뀌면(환경설정 화면) 처음부터 다시 맞춤(표는 db.withConnection 이 만듦) */
async function ensure(_conn: Conn): Promise<void> {
  const key = db.targetKey();
  if (st.ready === key) return;
  st.ready = key;
  st.dirty = true;
}

const chatPath = (dir: string, pid: string, cid: string) => path.join(dir, pid, 'chats', `${cid}.json`);
const projectName = (dir: string, pid: string) => (readJson<{ name?: string }>(path.join(dir, pid, 'meta.json'))?.name ?? pid).slice(0, 200);
function load(dir: string, pid: string, cid: string): { chat: Chat; text: string; hash: string } | null {
  const chat = readJson<Chat>(chatPath(dir, pid, cid));
  if (!chat?.messages) return null;
  const text = JSON.stringify(chat);
  if (Buffer.byteLength(text) > MAX_BYTES) return null;
  return { chat, text, hash: crypto.createHash('sha1').update(text).digest('hex') };
}

async function put(conn: Conn, dir: string, pid: string, cid: string): Promise<void> {
  const x = load(dir, pid, cid);   // 차례가 왔을 때의 파일 — 그 사이 지웠으면 안 올림
  if (!x) return;
  const d = device(dir);
  await conn.exec(
    `INSERT INTO nch_assist_chats (project_id, chat_id, project_name, title, created_by, updated_at, msg_count, device_id, device_name, hash, content)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (project_id, chat_id) DO UPDATE SET project_name = EXCLUDED.project_name, title = EXCLUDED.title,
       created_by = EXCLUDED.created_by, updated_at = EXCLUDED.updated_at, msg_count = EXCLUDED.msg_count,
       device_id = EXCLUDED.device_id, device_name = EXCLUDED.device_name, hash = EXCLUDED.hash, content = EXCLUDED.content`,
    [pid, cid, projectName(dir, pid), x.chat.title.slice(0, 200), x.chat.by, x.chat.updatedAt, x.chat.messages.length, d.id, d.name, x.hash, x.text]);
}

/** 뒤에서 차례로. 실패하면 다음 목록 때 다시 맞춤(묻기·지우기는 그대로 됨) */
function enqueue(fn: (conn: Conn) => Promise<void>): void {
  if (!shareEnabled()) return;
  st.chain = st.chain.then(() => db.withConnection(async (conn) => { await ensure(conn); await fn(conn); })).catch((e) => {
    st.dirty = true;
    console.warn('[assist-share] 대화를 DB 에 맞추지 못함(다음에 다시):', (e as Error).message);
  });
}

export const shareSaved = (dir: string, pid: string, cid: string) => enqueue((conn) => put(conn, dir, pid, cid));
export const shareRemoved = (pid: string, cids: string[]) => {
  if (cids.length) enqueue(async (conn) => { await conn.exec('DELETE FROM nch_assist_chats WHERE project_id = $1 AND chat_id = ANY($2::text[])', [pid, cids]); });
};

function localChats(dir: string): { pid: string; cid: string }[] {
  let ids: string[] = [];
  try { ids = fs.readdirSync(dir).filter((x) => PROJECT_RE.test(x)); } catch { return []; }
  return ids.flatMap((pid) => {
    try { return fs.readdirSync(path.join(dir, pid, 'chats')).flatMap((f) => { const m = FILE_RE.exec(f); return m ? [{ pid, cid: m[1] }] : []; }); } catch { return []; }
  });
}

/** 이 PC 의 대화와 DB 맞추기 — 없거나 달라진 것은 올리고, 이 PC 가 올렸는데 파일이 없는 것은 지움 */
async function syncLocal(conn: Conn, dir: string): Promise<void> {
  const d = device(dir);
  const rows = await conn.query<Record<string, string>>('SELECT project_id, chat_id, device_id, hash, updated_at FROM nch_assist_chats');
  const inDb = new Map(rows.map((r) => [`${r.project_id}/${r.chat_id}`, r]));
  for (const { pid, cid } of localChats(dir)) {
    const r = inDb.get(`${pid}/${cid}`);
    inDb.delete(`${pid}/${cid}`);
    const x = load(dir, pid, cid);
    if (!x || r?.hash === x.hash) continue;
    if (r && r.device_id !== d.id && r.updated_at >= x.chat.updatedAt) continue;   // 복사해 온 옛 대화가 새 것을 덮지 않게
    await put(conn, dir, pid, cid);
  }
  for (const r of inDb.values()) {
    if (r.device_id !== d.id || fs.existsSync(chatPath(dir, r.project_id, r.chat_id))) continue;
    await conn.exec('DELETE FROM nch_assist_chats WHERE project_id = $1 AND chat_id = $2 AND device_id = $3', [r.project_id, r.chat_id, d.id]);
  }
}

/** 이 사용자가 다른 PC 에서 나눈 대화 목록(최근 것부터) — 이 PC 에 있는 대화는 뺌 */
export async function otherChats(dir: string, user: string): Promise<OtherChat[]> {
  let out: OtherChat[] = [];
  let err: unknown = null;
  // 저장·삭제와 같은 줄에서 — 방금 지운 대화를 다시 올리지 않게
  const run = st.chain.then(() => db.withConnection(async (conn) => {
    await ensure(conn);
    if (st.dirty) { st.dirty = false; try { await syncLocal(conn, dir); } catch (e) { st.dirty = true; throw e; } }
    const rows = await conn.query(
      'SELECT project_id, chat_id, project_name, title, updated_at, msg_count, device_id, device_name FROM nch_assist_chats WHERE created_by = $1 ORDER BY updated_at DESC LIMIT 500', [user]);
    const me = device(dir).id;
    out = rows
      .filter((r) => r.device_id !== me && !fs.existsSync(chatPath(dir, String(r.project_id), String(r.chat_id))))
      .map((r) => ({ projectId: String(r.project_id), projectName: String(r.project_name), id: String(r.chat_id), title: String(r.title), updatedAt: String(r.updated_at), count: Number(r.msg_count), device: String(r.device_name) }));
  })).catch((e) => { err = e; });
  st.chain = run;
  await run;
  if (err) throw err;
  return out;
}

/** 대화 하나 — 본인 것만 */
export async function otherChat(user: string, pid: string, cid: string): Promise<Chat | null> {
  return db.withConnection(async (conn) => {
    await ensure(conn);
    const rows = await conn.query<{ content: string }>('SELECT content FROM nch_assist_chats WHERE project_id = $1 AND chat_id = $2 AND created_by = $3', [pid, cid, user]);
    const r = rows[0];
    return r ? (JSON.parse(r.content) as Chat) : null;
  });
}
