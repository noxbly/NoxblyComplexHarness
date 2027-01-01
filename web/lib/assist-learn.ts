/**
 * 코드 어시스턴트 자체 보강 2단계 ⑤ 실패에서 배우기 (2027-01-01) — 프로젝트마다 "질문 낱말 → 파일" 연결을 모아 다음 파일 고르기에 씀.
 *
 * 배우는 때(lib/assist.ts·ask·feedback API 가 부름):
 *  · retry   — 더 읽기로 답을 얻음: 답이 근거로 댄 파일(모델이 직접 요청했으면 요청한 파일)
 *  · manual  — 앞 답이 '확인할 수 없음'·👎 였는데 사람이 파일을 골라 다시 물어 답을 얻음: 앞 질문 낱말 → 고른 파일
 *  · up/down — 👍 답이 근거로 댄 파일(없으면 읽은 파일) / 👎 읽은 파일을 '도움 안 됨'으로
 * 쓰는 법: 새 질문 낱말이 배운 질문 낱말과 반 이상 겹치면 그 파일 점수를 올림(👎 는 내림). 같은 연결이 다시 오면 횟수만 늘림.
 * 보관: <assist>/<id>/learned.json (최대 500개, 오래 안 쓴 것부터 버림) — 화면 '🧠 배운 것' 에서 보고 지움.
 * 잘못 배우는 것을 막으려고: 프로젝트 밖으로 나가지 않음, 근거가 확인된 것만, 사람이 지울 수 있음.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export type LearnSource = 'retry' | 'manual' | 'up' | 'down';
export interface Learned {
  id: string;
  q: string;              // 배운 질문(보기용)
  terms: string[];        // 질문 낱말(keywords 결과)
  files: string[];
  weight: 1 | -1;         // 1 = 이 파일이 답, -1 = 이 파일은 도움 안 됨(👎)
  source: LearnSource;
  count: number;
  at: string;
  usedAt?: string;
  used?: number;          // 고르기에 반영된 횟수
}

const MAX = 500;
const file = (dir: string) => path.join(dir, 'learned.json');
export function loadLearned(dir: string): Learned[] {
  try { return JSON.parse(fs.readFileSync(file(dir), 'utf8')) as Learned[]; } catch { return []; }
}
function save(dir: string, list: Learned[]) {
  const p = file(dir);
  fs.writeFileSync(p + '.tmp', JSON.stringify(list, null, 1));
  fs.renameSync(p + '.tmp', p);
}

/** 두 낱말 묶음이 얼마나 겹치나 — 짧은 쪽 기준 비율(0~1) */
export function overlap(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const B = new Set(b);
  const shared = a.filter((x) => B.has(x)).length;
  return shared / Math.min(a.length, b.length);
}

export function learn(dir: string, x: { q: string; terms: string[]; files: string[]; weight: 1 | -1; source: LearnSource }): Learned | null {
  const files = [...new Set(x.files)].slice(0, 4);
  if (!files.length || !x.terms.length) return null;
  const list = loadLearned(dir);
  const now = new Date().toISOString();
  const same = list.find((e) => e.weight === x.weight && e.files.join('\n') === files.join('\n') && overlap(e.terms, x.terms) >= 0.8);
  if (same) {
    same.count++;
    same.at = now;
    save(dir, list);
    return same;
  }
  // 반대쪽 연결에 같은 파일이 있으면 그 파일을 뺌 — 마지막 근거를 따름(01-01 확인: 👎 로 '도움 안 됨'이 된 파일이 다음 질문에서 답으로 확인된 일)
  const keep = list.map((e) => (e.weight !== x.weight && overlap(e.terms, x.terms) >= 0.5 ? { ...e, files: e.files.filter((f) => !files.includes(f)) } : e)).filter((e) => e.files.length);
  const e: Learned = { id: `l-${crypto.randomBytes(5).toString('hex')}`, q: x.q.slice(0, 200), terms: x.terms.slice(0, 30), files, weight: x.weight, source: x.source, count: 1, at: now };
  keep.push(e);
  keep.sort((a, b) => (b.usedAt ?? b.at).localeCompare(a.usedAt ?? a.at));
  save(dir, keep.slice(0, MAX));
  return e;
}

/**
 * 새 질문에 맞는 배운 연결 — 파일별 점수(겹친 비율 × 횟수(최대 3) × 무게). 겹침 0.5 미만은 무시.
 * 반영된 연결은 used·usedAt 을 올림(화면에 '쓰인 횟수').
 */
export function learnedBoost(dir: string, terms: string[], known: Set<string>, mark = true): Map<string, number> {
  const out = new Map<string, number>();
  const list = loadLearned(dir);
  let touched = false;
  for (const e of list) {
    const r = overlap(e.terms, terms);
    if (r < 0.5) continue;
    for (const f of e.files) {
      if (!known.has(f)) continue;
      out.set(f, (out.get(f) ?? 0) + r * Math.min(3, e.count) * e.weight);
    }
    if (mark) { e.used = (e.used ?? 0) + 1; e.usedAt = new Date().toISOString(); touched = true; }
  }
  if (touched) save(dir, list);
  return out;
}

export function forget(dir: string, id: string | 'all'): number {
  const list = loadLearned(dir);
  const keep = id === 'all' ? [] : list.filter((e) => e.id !== id);
  save(dir, keep);
  return list.length - keep.length;
}
