/**
 * 코드 어시스턴트 질문 처리의 핵심 (2027-01-01, B ④ 자동 재평가를 위해 ask API 에서 떼어 냄) — 화면(ask API)과 평가(regress/assist-eval.js --real)가
 * 같은 과정을 씀: 파일 고르기(배운 것·빌드/설정 파일 먼저) → 프로젝트 요약·확인된 사실·[더 읽을 수 있는 파일] 과 함께 질문 → 더 읽기(최대 MAX_MORE)
 * → 근거 인용 확인(없으면 다음 후보로 다시). 배우기·대화 저장·스트림은 부르는 쪽이 함.
 */
import { ASSIST_REMINDER, ASSIST_REMINDER_LAST, ASSIST_SYSTEM, assist, AUTO_TOTAL, CANT_RE, CONTEXT_SIZES, ContextSize, MORE_RE, moreRequest, NUM_CTX } from './assist';
import { checkQuotes, Evidence, VERIFY_PROMPT } from './assist-verify';
import { ollamaStream } from './ollama-http';

/** 더 읽기로 다시 답하는 최대 횟수 — CPU 에서 한 번에 1~2분이 더 걸림 */
export const MAX_MORE = 2;
export type RetryHow = 'request' | 'cant' | 'auto' | 'verify';
export interface UsedFile { path: string; auto: boolean; clipped?: boolean }

export interface AskInput {
  id: string;
  name: string;
  question: string;
  chosen: string[];
  auto: boolean;
  size: ContextSize;
  model: string;
  verify: boolean;
  history: { role: string; content: string }[];
  signal?: AbortSignal;
  /** 평가용: 배운 것 쓰인 횟수를 올리지 않음·이 질문과 같은 정정 메모는 빼기 등 */
  markLearned?: boolean;
  skipNote?: (q: string) => boolean;
  onStart?(used: UsedFile[]): void;
  onPiece?(s: string): void;
  onEvent?(ev: Record<string, unknown>): void;
}
export interface AskResult {
  answer: string;
  used: UsedFile[];
  retried: { files: string[]; how: RetryHow }[];
  verified?: boolean;
  evidence?: Evidence[];
  notes: string[];
}

export async function runAsk(x: AskInput): Promise<AskResult> {
  const { id, question, chosen } = x;
  const autoTotal = AUTO_TOTAL[x.size];
  const picked = x.auto && chosen.length < autoTotal ? assist.pick(id, question, chosen, autoTotal - chosen.length, { mark: x.markLearned !== false }) : [];
  // 자체 보강 ② 프로젝트 요약 카드 — 모든 질문에 함께. 그만큼 파일 글자 예산을 줄임
  const card = assist.card(id);
  // 지속 교정 A ①: 비슷한 질문에 사람이 고쳐 준 정답(확인된 사실) — 근거 파일이 그 뒤 바뀌었으면 '확인 필요'
  const notes = assist.matchNotes(id, question, x.markLearned !== false).filter((n) => !x.skipNote?.(n.q));
  const notesText = notes.map((n) => `- 질문: ${n.q}\n  정답: ${n.text.replace(/\n/g, ' ')}${n.stale.length ? `  (근거 파일이 정정 뒤 바뀜 — 확인 필요: ${n.stale.join(', ')})` : ''}`).join('\n');
  const budget = Math.max(3000, CONTEXT_SIZES[x.size] - card.text.length - notesText.length);
  const allFiles = assist.files(id).map((f) => f.path);
  const prompt = (paths: string[], round: number, added: string[] = []) => {
    const ctx = assist.context(id, paths, question, chosen, budget);
    const filesNote = ctx.used.length ? ctx.text : '\n(질문과 관련된 파일을 찾지 못했습니다.)\n';
    const more = round < MAX_MORE ? '' : '\n(더 읽기는 더 할 수 없습니다. 주어진 내용으로 답하세요.)';
    const again = added.length ? `\n(앞 답에서 요청한 파일을 넣었습니다: ${added.join(', ')})` : '';
    // 모델이 어떤 파일이 있는지 알아야 [더 읽기] 를 쓸 수 있음 — 지금 안 읽은 후보를 질문 점수 순으로
    const cands = round < MAX_MORE ? assist.candidates(id, question, ctx.used.map((u) => u.path), 20) : [];
    const candNote = cands.length ? `\n[더 읽을 수 있는 파일]\n${cands.join('\n')}\n` : '';
    return {
      cands,
      used: ctx.used.map((u) => ({ path: u.path, auto: !chosen.includes(u.path), clipped: u.clipped || undefined })) as UsedFile[],
      messages: [
        { role: 'system', content: ASSIST_SYSTEM },
        ...x.history,
        { role: 'user', content: `[프로젝트] ${x.name}\n[프로젝트 요약]\n${card.text || '(없음)'}\n${notesText ? `[확인된 사실 — 사람이 직접 고쳐 준 정답]\n${notesText}\n` : ''}[파일]${filesNote}${candNote}\n[질문]\n${question}${again}${more}\n\n${round < MAX_MORE ? ASSIST_REMINDER : ASSIST_REMINDER_LAST}` },
      ],
    };
  };
  let paths = [...chosen, ...picked];
  let cur = prompt(paths, 0);
  x.onStart?.(cur.used);
  const res: AskResult = { answer: '', used: cur.used, retried: [], notes: notes.map((n) => n.id) };
  for (let round = 0; ; round++) {
    let answer = '';
    await ollamaStream('/api/chat', { model: x.model, messages: cur.messages, options: { temperature: 0.2, num_ctx: NUM_CTX } }, x.signal, (j) => {
      const piece = (j.message as { content?: string } | undefined)?.content ?? '';
      if (piece) { answer += piece; x.onPiece?.(piece); }
    });
    res.answer = answer;
    res.used = cur.used;
    // 자체 보강 ① 더 읽기 — 모델이 파일을 요청했거나, 모른다며 파일을 말했거나, 모른다고만 했으면(다음 후보)
    let more: { files: string[]; how: RetryHow } | null = round < MAX_MORE ? moreRequest(answer, allFiles, cur.used.map((u) => u.path), cur.cands) : null;
    if (!more && x.verify && answer.trim() && !CANT_RE.test(answer) && !MORE_RE.test(answer)) {
      // 지속 교정 A ② 근거 인용 확인 — 같은 대화에 "근거 줄을 그대로 옮겨 적어라"(앞부분은 Ollama 가 다시 계산하지 않음)
      x.onEvent?.({ type: 'verifying' });
      let quoted = '';
      await ollamaStream('/api/chat', { model: x.model, messages: [...cur.messages, { role: 'assistant', content: answer }, { role: 'user', content: VERIFY_PROMPT }], options: { temperature: 0, num_ctx: NUM_CTX, num_predict: 300 } }, x.signal, (j) => {
        quoted += (j.message as { content?: string } | undefined)?.content ?? '';
      });
      const sources = [
        ...cur.used.map((u) => ({ path: u.path, text: assist.readFile(id, u.path) ?? '' })),
        { path: '(프로젝트 요약)', text: card.text }, { path: '(확인된 사실)', text: notesText },
      ];
      const chk = checkQuotes(quoted, sources);
      res.verified = chk.ok;
      res.evidence = chk.evidence;
      x.onEvent?.({ type: 'verified', ok: chk.ok, evidence: chk.evidence });
      // 근거를 못 대면 지어낸 답일 수 있음 → 더 읽을 수 있으면 다음 후보를 넣고 다시
      if (!chk.ok && round < MAX_MORE) {
        const next = cur.cands.filter((c) => !cur.used.some((u) => u.path === c)).slice(0, 2);
        if (next.length) more = { files: next, how: 'verify' };
      }
    }
    if (!more) break;
    res.verified = undefined; res.evidence = undefined;
    res.retried.push(more);
    const add = more.files;
    paths = [...add, ...paths.filter((p) => !add.includes(p))];
    cur = prompt(paths, round + 1, add);
    x.onEvent?.({ type: 'retry', files: cur.used, more: add, how: more.how });
  }
  return res;
}
