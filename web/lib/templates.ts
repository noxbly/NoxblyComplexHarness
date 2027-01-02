/**
 * 자주 쓰는 작업 지시 저장(템플릿) — 2026-12-27, 사용자 요청("추가 기능 검토 ④")
 * 새 실행·모델 비교 양식에서 지시를 이름 붙여 저장하고, 골라서 바로 채운다(만들 것 종류·SPA 프레임워크·한/여러 페이지까지).
 *
 * 저장: PostgreSQL 이 설정돼 있으면 nch_templates 표(다른 PC 에서도 같은 목록), 아니면 VIZ_ROOT/.viz-templates.json(git 제외).
 * 권한: 보기·쓰기·저장은 로그인한 관리자 모두(템플릿은 함께 쓰는 것), 고치기·지우기는 만든 사람 또는 전체 관리자.
 * 정렬: 많이 쓴 것 → 최근에 쓴 것 → 이름.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './config';
import * as db from './db';

export const TEMPLATE_MODES = ['html', 'viz', 'spa', 'java'] as const;
export type TemplateMode = (typeof TEMPLATE_MODES)[number];
const FWS = ['react', 'vue', 'next'] as const;

export interface Template {
  id: string;
  name: string;
  mode: TemplateMode;
  spaFramework: (typeof FWS)[number] | null;
  multiPage: boolean;
  task: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string | null;
  useCount: number;
  lastUsedAt: string | null;
}

export class InvalidTemplate extends Error {}

const FILE = path.join(DATA_DIR, '.viz-templates.json');
const MAX = 200;

function normalize(p: Record<string, unknown>): Pick<Template, 'name' | 'mode' | 'spaFramework' | 'multiPage' | 'task'> {
  const name = String(p.name ?? '').trim();
  if (name.length < 1 || name.length > 60) throw new InvalidTemplate('이름을 60자 이내로 적어 주세요.');
  const mode = String(p.mode ?? 'html') as TemplateMode;
  if (!TEMPLATE_MODES.includes(mode)) throw new InvalidTemplate('만들 것 종류가 올바르지 않습니다.');
  const fw = String(p.spaFramework ?? '') as (typeof FWS)[number];
  const task = String(p.task ?? '').trim();
  if (task.length < 1 || task.length > 8000) throw new InvalidTemplate('작업 지시를 8000자 이내로 적어 주세요.');
  return { name, mode, spaFramework: mode === 'spa' ? (FWS.includes(fw) ? fw : 'react') : null, multiPage: mode === 'html' && p.multiPage === true, task };
}

const sortT = (xs: Template[]) => xs.sort((a, b) => b.useCount - a.useCount
  || (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '') || a.name.localeCompare(b.name, 'ko'));

// ── 파일 ───────────────────────────────────────────────────────────────
function readFile(): Template[] {
  try { const d = JSON.parse(fs.readFileSync(FILE, 'utf8')); return Array.isArray(d.templates) ? d.templates : []; } catch { return []; }
}
function writeFile(xs: Template[]) {
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ templates: xs }, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}

// ── DB ────────────────────────────────────────────────────────────────
type Row = Record<string, unknown>;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);
const fromRow = (r: Row): Template => ({
  id: String(r.id), name: String(r.name), mode: r.mode as TemplateMode, spaFramework: (r.spa_framework as Template['spaFramework']) ?? null,
  multiPage: r.multi_page === true, task: String(r.task), createdBy: String(r.created_by), createdAt: iso(r.created_at) ?? '',
  updatedAt: iso(r.updated_at), useCount: Number(r.use_count) || 0, lastUsedAt: iso(r.last_used_at),
});

// ── 공개 함수 ──────────────────────────────────────────────────────────
export async function listTemplates(): Promise<Template[]> {
  if (db.configured()) {
    const rows = await db.query('SELECT * FROM nch_templates ORDER BY use_count DESC, last_used_at DESC NULLS LAST, name LIMIT 200');
    return sortT(rows.map(fromRow));
  }
  return sortT(readFile());
}

async function getTemplate(id: string): Promise<Template | null> {
  return (await listTemplates()).find((x) => x.id === id) ?? null;
}

export async function saveTemplate(p: Record<string, unknown>, user: string, isFull: boolean): Promise<Template> {
  const v = normalize(p);
  const id = typeof p.id === 'string' && p.id ? p.id : null;
  const now = new Date();
  if (id) {
    const cur = await getTemplate(id);
    if (!cur) throw new InvalidTemplate('템플릿을 찾을 수 없습니다.');
    if (cur.createdBy !== user && !isFull) throw new InvalidTemplate('만든 사람이나 전체 관리자만 고칠 수 있습니다.');
    if (db.configured()) {
      await db.exec(
        'UPDATE nch_templates SET name = $1, mode = $2, spa_framework = $3, multi_page = $4, task = $5, updated_at = $6 WHERE id = $7',
        [v.name, v.mode, v.spaFramework, v.multiPage, v.task, now, id]);
    } else {
      writeFile(readFile().map((x) => (x.id === id ? { ...x, ...v, updatedAt: now.toISOString() } : x)));
    }
    return (await getTemplate(id))!;
  }
  const all = await listTemplates();
  if (all.length >= MAX) throw new InvalidTemplate(`템플릿은 ${MAX}개까지 저장할 수 있습니다.`);
  if (all.some((x) => x.name === v.name)) throw new InvalidTemplate('같은 이름의 템플릿이 있습니다.');
  const t: Template = { id: crypto.randomBytes(6).toString('hex'), ...v, createdBy: user, createdAt: now.toISOString(), updatedAt: null, useCount: 0, lastUsedAt: null };
  if (db.configured()) {
    await db.exec(
      'INSERT INTO nch_templates (id, name, mode, spa_framework, multi_page, task, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [t.id, t.name, t.mode, t.spaFramework, t.multiPage, t.task, user, now]);
  } else {
    writeFile([...readFile(), t]);
  }
  return t;
}

export async function deleteTemplate(id: string, user: string, isFull: boolean): Promise<void> {
  const cur = await getTemplate(id);
  if (!cur) throw new InvalidTemplate('템플릿을 찾을 수 없습니다.');
  if (cur.createdBy !== user && !isFull) throw new InvalidTemplate('만든 사람이나 전체 관리자만 지울 수 있습니다.');
  if (db.configured()) await db.exec('DELETE FROM nch_templates WHERE id = $1', [id]);
  else writeFile(readFile().filter((x) => x.id !== id));
}

/** 골라서 쓸 때마다 — 많이 쓴 것을 위로 */
export async function markUsed(id: string): Promise<void> {
  const now = new Date();
  if (db.configured()) {
    await db.exec('UPDATE nch_templates SET use_count = use_count + 1, last_used_at = $1 WHERE id = $2', [now, id]);
    return;
  }
  writeFile(readFile().map((x) => (x.id === id ? { ...x, useCount: x.useCount + 1, lastUsedAt: now.toISOString() } : x)));
}
