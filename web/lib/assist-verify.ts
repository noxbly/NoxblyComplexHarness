/**
 * 코드 어시스턴트 근거 인용 확인 (2027-01-01, 지속 교정 A단계 ②) — 답한 뒤 같은 대화에서 "근거가 된 줄을 그대로 옮겨 적어라"를 한 번 더 묻고,
 * 옮겨 적은 글이 실제로 준 파일(또는 프로젝트 요약·확인된 사실)에 있는지 프로그램으로 대조. 없으면 '근거 확인 안 됨' → 더 읽기/표시.
 * 한계: 엉뚱한 줄을 정확히 옮기면 통과(예: return "login") — 아예 없는 내용을 지어내는 것을 잡는 장치.
 * 앞 대화는 그대로라 Ollama 가 앞부분 계산을 다시 쓰므로 추가 시간은 짧음(새 글자만 읽음).
 */
export const VERIFY_PROMPT = `위 답의 근거가 된 줄을 [파일]·[프로젝트 요약]·[확인된 사실]에서 글자 그대로 옮겨 적어.
형식: 한 줄에 하나씩 "경로:줄| 그 줄의 내용" (최대 3줄, 줄 번호 앞 "숫자|" 는 빼고 내용만). 설명은 쓰지 마.
근거가 된 줄이 없으면 "근거 없음" 한 줄만 써.`;

export interface Evidence { path: string; line: number | null; text: string; ok: boolean }
export interface Source { path: string; text: string }

const norm = (s: string) => s.replace(/`/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** 모델이 옮겨 적은 줄 — "경로:줄| 내용", "`경로:줄` 내용", 또는 내용만 */
export function parseQuotes(out: string): { none: boolean; quotes: { path: string | null; line: number | null; text: string }[] } {
  const body = out.replace(/```[a-z]*\n?/gi, '').trim();
  if (/^근거\s*없음/.test(body) || (/근거\s*없음/.test(body) && body.length < 40)) return { none: true, quotes: [] };
  const quotes: { path: string | null; line: number | null; text: string }[] = [];
  for (const raw of body.split('\n')) {
    const l = raw.trim().replace(/^[-*•]\s+/, '');
    if (!l) continue;
    const m = /^`?([\w$@.\-/\\]+\.[A-Za-z0-9]{1,8}|\(?프로젝트 요약\)?|\(?확인된 사실\)?)`?\s*[:：]\s*(\d+)?\s*[|｜:]\s*(.+)$/.exec(l)
      || /^`?([\w$@.\-/\\]+\.[A-Za-z0-9]{1,8})`?\s*[:：]\s*(\d+)`?\s*[-—:]\s*(.+)$/.exec(l);
    if (m) quotes.push({ path: m[1].replace(/[()]/g, ''), line: m[2] ? Number(m[2]) : null, text: m[3].trim() });
    else if (norm(l).replace(/\s/g, '').length >= 8) quotes.push({ path: null, line: null, text: l.replace(/^\d+\|\s?/, '') });
    if (quotes.length >= 3) break;
  }
  return { none: false, quotes };
}

/** 옮겨 적은 글이 실제로 있나 — 경로가 맞으면 그 파일에서, 아니면 준 자료 전체에서(띄어쓰기·대소문자 무시). 8글자 미만(낱말 하나)은 근거로 안 침 */
export function checkQuotes(out: string, sources: Source[]): { ok: boolean; none: boolean; evidence: Evidence[] } {
  const { none, quotes } = parseQuotes(out);
  const low = sources.map((s) => ({ ...s, n: norm(s.text), lines: s.text.split('\n') }));
  const evidence: Evidence[] = quotes.map((q) => {
    const t = norm(q.text).replace(/^\d+\|\s?/, '');
    if (t.replace(/\s/g, '').length < 8) return { path: q.path ?? '', line: q.line, text: q.text, ok: false };
    const byPath = q.path ? low.filter((s) => s.path === q.path || s.path.endsWith('/' + q.path) || (q.path === '프로젝트 요약' && s.path === '(프로젝트 요약)') || (q.path === '확인된 사실' && s.path === '(확인된 사실)')) : [];
    const pool = byPath.length ? byPath : low;
    const hit = pool.find((s) => s.n.includes(t));
    if (!hit) return { path: q.path ?? '', line: q.line, text: q.text, ok: false };
    const ln = q.line ?? (hit.lines.findIndex((l) => norm(l).includes(t.slice(0, 40))) + 1 || null);
    return { path: hit.path, line: ln, text: q.text, ok: true };
  });
  return { ok: evidence.some((e) => e.ok), none, evidence };
}
