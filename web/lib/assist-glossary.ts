/**
 * 코드 어시스턴트 용어 자동 사전 (2027-01-01, 지속 교정 B단계 ③) — 승인한 '한국어 낱말 → 코드 영어 낱말' 짝을 전체 프로젝트가 같이 씀.
 * 후보는 lib/assist.ts glossaryCandidates() 가 모든 프로젝트의 확인된 근거(정정 메모·👍·인용 확인된 답의 근거 줄·배운 파일 이름)에서 세어 올리고,
 * 사람이 승인한 짝만 keywords() 의 낱말 넓히기에 씀(손으로 더하던 GLOSSARY 를 대신). 거절한 짝은 다시 올리지 않음.
 * 코드 내용은 공유하지 않음 — 낱말 짝만. 보관: <VIZ_ROOT>/.viz-assist-glossary.json (git 제외, HARNESS_ASSIST_GLOSSARY 로 바꿀 수 있음)
 */
import fs from 'fs';
import path from 'path';
import { VIZ_ROOT } from './config';

export interface GlossEntry { ko: string; en: string; by: string; at: string; support?: number }
interface GlossFile { approved: GlossEntry[]; rejected: { ko: string; en: string; by: string; at: string }[] }

export const GLOSSARY_FILE = () => process.env.HARNESS_ASSIST_GLOSSARY || path.join(VIZ_ROOT, '.viz-assist-glossary.json');
let cache: { at: number; map: Record<string, string[]>; data: GlossFile } | null = null;

export function loadGlossary(): GlossFile {
  const p = GLOSSARY_FILE();
  let at = 0;
  try { at = fs.statSync(p).mtimeMs; } catch { return { approved: [], rejected: [] }; }
  if (cache && cache.at === at) return cache.data;
  let data: GlossFile = { approved: [], rejected: [] };
  try { data = { approved: [], rejected: [], ...JSON.parse(fs.readFileSync(p, 'utf8')) }; } catch { /* 빈 사전 */ }
  const map: Record<string, string[]> = {};
  for (const e of data.approved) (map[e.ko] ??= []).push(e.en);
  cache = { at, map, data };
  return data;
}

/** 승인한 짝 — keywords() 가 낱말 넓히기에 씀 */
export function approvedMap(): Record<string, string[]> {
  loadGlossary();
  return cache?.map ?? {};
}

function save(d: GlossFile) {
  const p = GLOSSARY_FILE();
  fs.writeFileSync(p + '.tmp', JSON.stringify(d, null, 1));
  fs.renameSync(p + '.tmp', p);
  cache = null;
}

export function decide(ko: string, en: string, ok: boolean, by: string, support?: number) {
  const d = loadGlossary();
  d.approved = d.approved.filter((e) => !(e.ko === ko && e.en === en));
  d.rejected = d.rejected.filter((e) => !(e.ko === ko && e.en === en));
  const at = new Date().toISOString();
  if (ok) d.approved.push({ ko, en, by, at, support }); else d.rejected.push({ ko, en, by, at });
  save(d);
}

/** 승인·거절 취소(목록에서 지움) */
export function undecide(ko: string, en: string) {
  const d = loadGlossary();
  d.approved = d.approved.filter((e) => !(e.ko === ko && e.en === en));
  d.rejected = d.rejected.filter((e) => !(e.ko === ko && e.en === en));
  save(d);
}
