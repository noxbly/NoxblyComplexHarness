/**
 * 코드 어시스턴트 정정 메모(확인된 사실) (2027-01-01, 지속 교정 A단계 ①) — 사람이 "정답은 이것"이라고 고쳐 준 내용을
 * 프로젝트의 확인된 사실로 저장하고, 비슷한 질문에 프로젝트 요약처럼 함께 넣음. 7b 가 약한 '판단'을 사람이 대신해 주는 것.
 * 보관: <assist>/<id>/notes.json. 정정에 적힌 근거 파일(파일:줄)의 지문을 저장해 두고, 그 파일이 '프로젝트에 반영'으로 바뀌면 '확인 필요'.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { overlap } from './assist-learn';

export interface Note {
  id: string;
  q: string;          // 원래 질문
  terms: string[];    // 질문 낱말
  text: string;       // 사람이 적은 정답
  files: string[];    // 정정에 근거로 적힌 파일
  hashes: Record<string, string>;
  wrong?: string;     // 틀렸던 답(보기용, 앞부분)
  by: string;
  at: string;
  used?: number;
}

const file = (dir: string) => path.join(dir, 'notes.json');
const sha1 = (p: string) => { try { return crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex'); } catch { return ''; } };
export function loadNotes(dir: string): Note[] {
  try { return JSON.parse(fs.readFileSync(file(dir), 'utf8')) as Note[]; } catch { return []; }
}
function save(dir: string, list: Note[]) {
  const p = file(dir);
  fs.writeFileSync(p + '.tmp', JSON.stringify(list, null, 1));
  fs.renameSync(p + '.tmp', p);
}

export function addNote(dir: string, tree: string, x: { q: string; terms: string[]; text: string; files: string[]; wrong?: string; by: string }): Note {
  const list = loadNotes(dir);
  const files = [...new Set(x.files)].slice(0, 6);
  // 같은 질문(낱말 80% 이상 겹침)의 예전 정정은 새 것으로 바꿈 — 마지막 정정을 따름
  const keep = list.filter((n) => overlap(n.terms, x.terms) < 0.8);
  const n: Note = {
    id: `n-${crypto.randomBytes(5).toString('hex')}`, q: x.q.slice(0, 300), terms: x.terms.slice(0, 30), text: x.text.trim().slice(0, 2000),
    files, hashes: Object.fromEntries(files.map((f) => [f, sha1(path.join(tree, ...f.split('/')))])), wrong: x.wrong?.slice(0, 300), by: x.by, at: new Date().toISOString(),
  };
  keep.unshift(n);
  save(dir, keep.slice(0, 300));
  return n;
}

export function removeNote(dir: string, id: string | 'all'): number {
  const list = loadNotes(dir);
  const keep = id === 'all' ? [] : list.filter((n) => n.id !== id);
  save(dir, keep);
  return list.length - keep.length;
}

/** 근거 파일이 정정 뒤에 바뀌었나(프로젝트에 반영 등) */
export function staleFiles(n: Note, tree: string): string[] {
  return n.files.filter((f) => n.hashes[f] && sha1(path.join(tree, ...f.split('/'))) !== n.hashes[f]);
}

/** 새 질문에 맞는 정정 — 낱말이 반 이상 겹치는 것 중 많이 겹치는 순 최대 3개. 쓰인 횟수를 올림 */
export function matchNotes(dir: string, terms: string[], mark = true): Note[] {
  const list = loadNotes(dir);
  const hit = list.map((n) => ({ n, r: overlap(n.terms, terms) })).filter((x) => x.r >= 0.5).sort((a, b) => b.r - a.r).slice(0, 3).map((x) => x.n);
  if (mark && hit.length) {
    for (const n of hit) n.used = (n.used ?? 0) + 1;
    save(dir, list);
  }
  return hit;
}
