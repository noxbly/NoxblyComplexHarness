/**
 * 패치노트 — 읽기 전용. 글은 NCH 를 만드는 쪽이 따로 관리하고, NCH 는 보여 주기만 한다.
 *
 * 어디서 읽나:
 *  1) 온라인 — VIZ_PATCH_NOTES_URL(기본 DEFAULT_URL, 공개 API 목록 주소). "off" 로 끈다.
 *     NCH 서버가 읽고(브라우저가 직접 부르지 않음), 보내는 값은 site·lang·page·size 뿐(설치 번호·판 번호·사용자 정보 없음).
 *  2) 동봉 — 판을 낼 때 넣은 lib/patch-notes-bundled.json(scripts/export-patch-notes.js 로 만듦).
 *     온라인이 꺼져 있거나 닿지 않으면(폐쇄망 등) 이것만 보여 준다.
 *
 * 안전장치: https 만(127.0.0.1·localhost 는 http 허용 — 시험용), 다른 곳으로 넘기기(redirect) 거부, 5초 제한,
 * 응답 크기 제한, 항목 형식 검사(맞지 않는 글은 버림), 글자 그대로만 표시(HTML·링크로 만들지 않음 — components/PatchNotes.tsx).
 * 요청을 줄이려고 목록은 몇 시간 캐시하고, 본문은 제목·요약·판 번호가 바뀐 글만 다시 받는다.
 */
import bundledFile from './patch-notes-bundled.json';
import { APP_VERSION, compareVersions } from './version';

export const DEFAULT_URL = 'https://api.noxbly.com/api/public/patches?site=nch';
export const PATCH_CATEGORIES = ['FEATURE', 'IMPROVE', 'FIX', 'SECURITY'] as const;
export type PatchCategory = (typeof PATCH_CATEGORIES)[number];

/** 글 API 가 주는 언어 — 한국어 외 화면은 영어로 받음(영어가 없으면 API 가 한국어를 줌) */
export type NoteLang = 'ko' | 'en';
export const noteLang = (uiLang: string | null | undefined): NoteLang => (uiLang === 'ko' ? 'ko' : 'en');

export interface PatchNote {
  id: number;
  version: string;
  category: PatchCategory;
  releasedAt: string; // YYYY-MM-DD
  title: string;
  content: string;
  /** 설치된 판보다 새 글 */
  isNew: boolean;
}

export interface PatchNotesResult {
  notes: PatchNote[];
  /** online = 온라인에서 받음(동봉본과 합침), bundled = 동봉본만, none = 둘 다 없음 */
  source: 'online' | 'bundled' | 'none';
  onlineEnabled: boolean;
  installed: string;
  /** 온라인에서 마지막으로 받은 때 */
  fetchedAt: string | null;
  /** 온라인을 켰는데 못 받았을 때의 짧은 이유(화면 안내용) */
  onlineError: string | null;
}

const LIST_TTL_MS = 6 * 3600_000;
const FAIL_TTL_MS = 10 * 60_000;
const TIMEOUT_MS = 5_000;
const MAX_LIST_BYTES = 1024 * 1024;
const MAX_DETAIL_BYTES = 64 * 1024;
const MAX_NOTES = 200;

const VERSION_RE = /^[0-9A-Za-z.+\-]{1,30}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ── 설정 ───────────────────────────────────────────────────────────────

/** 온라인 목록 주소 — 끄면 null. 형식이 틀리면 null(동봉본만) */
export function onlineUrl(): URL | null {
  const raw = (process.env.VIZ_PATCH_NOTES_URL ?? DEFAULT_URL).trim();
  if (!raw || raw.toLowerCase() === 'off') return null;
  try {
    const u = new URL(raw);
    const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return null;
    if (u.username || u.password) return null;
    return u;
  } catch {
    return null;
  }
}

// ── 검사 ───────────────────────────────────────────────────────────────

const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() && v.length <= max ? v : null);

interface ListItem { id: number; version: string; category: PatchCategory; releasedAt: string; title: string; summary: string }

function checkItem(x: unknown): ListItem | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const id = typeof o.id === 'number' && Number.isSafeInteger(o.id) && o.id > 0 ? o.id : null;
  const version = str(o.version, 30);
  const title = str(o.title, 200);
  const releasedAt = typeof o.releasedAt === 'string' && DATE_RE.test(o.releasedAt) ? o.releasedAt : null;
  if (id === null || !version || !VERSION_RE.test(version) || !title || !releasedAt) return null;
  const category = PATCH_CATEGORIES.includes(o.category as PatchCategory) ? (o.category as PatchCategory) : 'IMPROVE';
  const summary = typeof o.summary === 'string' ? o.summary.slice(0, 500) : '';
  return { id, version, category, releasedAt, title, summary };
}

// ── 온라인 읽기 ─────────────────────────────────────────────────────────

/** GET 하고 JSON 으로 — 크기·시간 제한, 넘기기 거부. 실패하면 예외 */
async function getJson(u: URL, maxBytes: number): Promise<unknown> {
  const r = await fetch(u, {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const len = Number(r.headers.get('content-length') || 0);
  if (len > maxBytes) throw new Error('응답이 너무 큼');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > maxBytes) throw new Error('응답이 너무 큼');
  return JSON.parse(buf.toString('utf8'));
}

function listUrl(base: URL, lang: NoteLang): URL {
  const u = new URL(base.toString());
  u.searchParams.set('lang', lang);
  u.searchParams.set('page', '1');
  u.searchParams.set('size', '50');
  return u;
}

function detailUrl(base: URL, id: number, lang: NoteLang): URL {
  const u = new URL(base.toString());
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/${id}`;
  u.searchParams.set('lang', lang);
  u.searchParams.delete('page');
  u.searchParams.delete('size');
  return u;
}

const fingerprint = (x: ListItem) => JSON.stringify([x.version, x.category, x.releasedAt, x.title, x.summary]);

interface Cached { fp: string; content: string }
interface LangState { at: number; failedAt: number; error: string | null; items: ListItem[] | null }
interface State { key: string; byLang: Record<NoteLang, LangState>; detail: Map<string, Cached>; inflight: Map<NoteLang, Promise<void>> }
const emptyLang = (): LangState => ({ at: 0, failedAt: 0, error: null, items: null });
// 라우트마다 모듈이 따로 묶여도 캐시는 하나만
const g = globalThis as unknown as { __nchPatch1?: State };
const st: State = g.__nchPatch1 ?? (g.__nchPatch1 = { key: '', byLang: { ko: emptyLang(), en: emptyLang() }, detail: new Map(), inflight: new Map() });

/** 화면에 보일 짧은 이유(자세한 내용은 서버 로그) */
function reason(e: unknown): string {
  console.warn('[patch-notes] 온라인 패치노트를 받지 못함:', e instanceof Error ? e.message : e);
  if (!(e instanceof Error)) return '알 수 없는 오류';
  if (e.name === 'TimeoutError') return '시간 초과';
  if (e instanceof SyntaxError || e.message === '형식이 다름') return '형식이 다름';
  if (e.message === '응답이 너무 큼' || e.message.startsWith('HTTP ')) return e.message;
  return '연결 실패';
}

async function refresh(base: URL, lang: NoteLang): Promise<void> {
  const ls = st.byLang[lang];
  try {
    const j = (await getJson(listUrl(base, lang), MAX_LIST_BYTES)) as { success?: unknown; data?: { items?: unknown } };
    if (j?.success !== true || !Array.isArray(j.data?.items)) throw new Error('형식이 다름');
    const items = (j.data!.items as unknown[]).map(checkItem).filter((x): x is ListItem => !!x).slice(0, MAX_NOTES);
    // 본문은 바뀐 글만 다시 받음(처음엔 동봉본에 같은 글이 있으면 그것을 씀)
    for (const it of items) {
      const k = `${lang}:${it.id}`;
      const fp = fingerprint(it);
      if (st.detail.get(k)?.fp === fp) continue;
      const b = bundledNote(it.id, lang);
      if (b && b.version === it.version && b.title === it.title && b.releasedAt === it.releasedAt && !st.detail.has(k)) {
        st.detail.set(k, { fp, content: b.content });
        continue;
      }
      try {
        const d = (await getJson(detailUrl(base, it.id, lang), MAX_DETAIL_BYTES)) as { success?: unknown; data?: { id?: unknown; content?: unknown } };
        const content = typeof d?.data?.content === 'string' && d.data.content.length <= 10_000 ? d.data.content : null;
        if (d?.success === true && d.data?.id === it.id && content !== null) st.detail.set(k, { fp, content });
      } catch {
        // 본문 하나를 못 받아도 나머지는 계속(그 글은 요약만 보임)
      }
    }
    ls.items = items;
    ls.at = Date.now();
    ls.error = null;
  } catch (e) {
    ls.failedAt = Date.now();
    ls.error = reason(e);
  }
}

async function online(lang: NoteLang): Promise<LangState | null> {
  const base = onlineUrl();
  if (!base) return null;
  const key = base.toString();
  if (st.key !== key) {
    st.key = key;
    st.byLang = { ko: emptyLang(), en: emptyLang() };
    st.detail.clear();
  }
  const ls = st.byLang[lang];
  const now = Date.now();
  const fresh = ls.items && now - ls.at < LIST_TTL_MS;
  const backoff = now - ls.failedAt < FAIL_TTL_MS;
  if (!fresh && !backoff) {
    let p = st.inflight.get(lang);
    if (!p) {
      p = refresh(base, lang).finally(() => st.inflight.delete(lang));
      st.inflight.set(lang, p);
    }
    await p;
  }
  return st.byLang[lang];
}

// ── 동봉본 ─────────────────────────────────────────────────────────────

interface BundledNote {
  id: number; version: string; category: string; releasedAt: string;
  ko: { title: string; content: string };
  en?: { title: string; content: string } | null;
}
const bundled = (bundledFile as { notes?: BundledNote[] }).notes ?? [];

function bundledNote(id: number, lang: NoteLang): { version: string; title: string; releasedAt: string; content: string } | null {
  const n = bundled.find((x) => x.id === id);
  if (!n) return null;
  const t = lang === 'en' && n.en?.title ? n.en : n.ko;
  return { version: n.version, releasedAt: n.releasedAt, title: t.title, content: t.content };
}

function fromBundled(lang: NoteLang): Omit<PatchNote, 'isNew'>[] {
  return bundled.flatMap((n) => {
    const it = checkItem({ id: n.id, version: n.version, category: n.category, releasedAt: n.releasedAt, title: (lang === 'en' && n.en?.title ? n.en : n.ko).title, summary: '' });
    const b = bundledNote(n.id, lang);
    return it && b ? [{ id: it.id, version: it.version, category: it.category, releasedAt: it.releasedAt, title: it.title, content: b.content.slice(0, 10_000) }] : [];
  });
}

// ── 공개 함수 ──────────────────────────────────────────────────────────

const sortNotes = <T extends { releasedAt: string; id: number }>(xs: T[]) =>
  xs.sort((a, b) => (a.releasedAt === b.releasedAt ? b.id - a.id : a.releasedAt < b.releasedAt ? 1 : -1));

export async function listPatchNotes(uiLang: string | null | undefined): Promise<PatchNotesResult> {
  const lang = noteLang(uiLang);
  const enabled = !!onlineUrl();
  const ls = await online(lang);
  const base = new Map(fromBundled(lang).map((n) => [n.id, n]));
  let source: PatchNotesResult['source'] = base.size ? 'bundled' : 'none';
  if (ls?.items) {
    // 온라인 목록이 기준(지운 글은 사라짐) — 본문을 못 받은 글은 동봉본 본문, 그것도 없으면 요약
    const merged = new Map<number, Omit<PatchNote, 'isNew'>>();
    for (const it of ls.items) {
      const content = st.detail.get(`${lang}:${it.id}`)?.content ?? base.get(it.id)?.content ?? it.summary;
      merged.set(it.id, { id: it.id, version: it.version, category: it.category, releasedAt: it.releasedAt, title: it.title, content });
    }
    base.clear();
    for (const [k, v] of merged) base.set(k, v);
    source = 'online';
  }
  const notes = sortNotes([...base.values()]).map((n) => ({ ...n, isNew: compareVersions(n.version, APP_VERSION) > 0 }));
  return {
    notes,
    source,
    onlineEnabled: enabled,
    installed: APP_VERSION,
    fetchedAt: ls?.at ? new Date(ls.at).toISOString() : null,
    onlineError: enabled && !ls?.items ? ls?.error ?? null : null,
  };
}
