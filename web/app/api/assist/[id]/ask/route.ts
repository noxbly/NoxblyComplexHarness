import { NextRequest, NextResponse } from 'next/server';
import { assistProject } from '@/lib/assist-access';
import { assist, CANT_RE, Chat, ChatMsg, citedFiles, CONTEXT_SIZES, ContextSize, MAX_PICK, MORE_RE, QUESTION_MAX } from '@/lib/assist';
import { AskResult, runAsk } from '@/lib/assist-ask';
import { classify, recommend } from '@/lib/assist-models';
import { OLLAMA_URL } from '@/lib/config';
import { harnessDefaults } from '@/lib/env';
import { isMemoryError, unloadOthers } from '@/lib/ollama-mem';
import { cloudError, isCloudTag, OllamaError, type OllamaTag } from '@/lib/ollama-http';
import { runs } from '@/lib/runs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MODEL_RE = /^[A-Za-z0-9_.:/\-]{1,120}$/;
const ANSWER_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * 질문하기 (코드 어시스턴트 ① 묻기, 2026-12-31) — 본문 JSON { question, files[], auto, chatId?, model? }
 * files: 사람이 고른 파일(최대 8개), auto: 질문 낱말로 관련 파일을 더 고름(고른 것 + 자동 합계 — 읽을 양 적게 3·보통 5·많이 6개, 고른 파일이 그 이상이면 자동 없음).
 * 응답은 스트림: 첫 줄 JSON { chatId, files, model, busyRun } 다음부터 모델 답 글자. 끝나면(중단해도) 대화에 저장.
 * 한 번에 질문 하나(서버 전체) — 다른 질문이 답하는 중이면 409(busyChat 에 그 대화 id — 화면이 그 대화를 열어 이어서 보여 줌).
 * { action: 'stop' } 이 프로젝트에서 답하는 중인 질문 멈추기(새로고침한 화면에서도, 01-01)
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const { me, m } = g;
  const b = await req.json().catch(() => ({})) as { question?: unknown; files?: unknown; auto?: unknown; chatId?: unknown; model?: unknown; size?: unknown; action?: unknown; verify?: unknown };
  if (b.action === 'stop') return assist.stopAsk(m.id) ? NextResponse.json({ ok: true }) : bad('답하는 중인 질문이 없습니다.', 409);
  if (m.status !== 'ready') return bad('프로젝트를 아직 준비하는 중이거나 준비에 실패했습니다.');
  const question = typeof b.question === 'string' ? b.question.trim() : '';
  if (!question) return bad('질문을 입력하세요.');
  if (question.length > QUESTION_MAX) return bad(`질문은 ${QUESTION_MAX}자 이하로 입력하세요.`);
  const known = new Set(assist.files(m.id).map((f) => f.path));
  const chosen = (Array.isArray(b.files) ? b.files : []).filter((x): x is string => typeof x === 'string' && known.has(x)).slice(0, MAX_PICK);
  const auto = b.auto !== false;
  // 지속 교정 A ②: 근거 인용 확인(기본 켬 — 화면에서 끌 수 있음)
  const verify = b.verify !== false;
  const size: ContextSize = typeof b.size === 'string' && b.size in CONTEXT_SIZES ? (b.size as ContextSize) : 'small';
  let model = typeof b.model === 'string' ? b.model.trim().replace(/^ollama\//, '') : '';
  const defaultModel = ([...harnessDefaults().ladder].reverse().find((x) => x.startsWith('ollama/')) ?? '').replace(/^ollama\//, '');
  // 01-01 C ⑤ '🤖 자동' — 질문 종류별 성적에서 충분히 좋고 가장 빠른 모델(자료가 모자라면 기본 모델)
  let autoPick: ChatMsg['autoPick'];
  if (model === 'auto') {
    const type = classify(question);
    const rec = recommend(assist.modelStats(), type, await installedModels(), defaultModel);
    model = rec.model;
    autoPick = { type, reason: rec.reason, rate: rec.stat?.rate, n: rec.stat?.n, avgSec: rec.stat?.avgSec };
  }
  if (!model || !MODEL_RE.test(model)) model = defaultModel;
  if (!model) return bad('답할 Ollama 모델이 없습니다 (시스템 설정의 모델 순서를 확인하세요).');
  const cloud = await cloudError(model);
  if (cloud) return bad(cloud);

  let chat: Chat | null = typeof b.chatId === 'string' && b.chatId ? assist.chat(m.id, b.chatId) : null;
  if (typeof b.chatId === 'string' && b.chatId && !chat) return bad('대화를 찾을 수 없습니다.', 404);
  chat ??= assist.newChat(m.id, me, question);
  const key = `${m.id}/${chat.id}`;
  const ctrl = assist.begin(key);
  if (!ctrl) {
    const busy = assist.busyKey() ?? '';
    const [bp, bc] = busy.split('/');
    return NextResponse.json({
      error: assist.editing?.key.includes('/reeval/') ? '재평가가 진행 중입니다. 끝난 뒤에 다시 물어보세요.' : assist.editing ? '고치기 작업이 진행 중입니다. 끝난 뒤에 다시 물어보세요.' : bp === m.id ? '이 프로젝트의 다른 질문에 아직 답하는 중입니다 — 그 대화를 열어 이어서 보거나 멈추세요.' : '다른 프로젝트의 질문에 답하는 중입니다. 끝난 뒤에 다시 물어보세요.',
      busyChat: bp === m.id && !assist.editing ? bc : undefined,
    }, { status: 409 });
  }

  const allFiles = assist.files(m.id).map((f) => f.path);
  const history = chat.messages.slice(-6).filter((x) => !x.edit).map((x) => ({ role: x.role, content: x.content.length > 1500 ? x.content.slice(0, 1500) + ' …' : x.content }));
  // ⑤ 사람이 고쳐 준 경우 배우기 준비 — 바로 앞 답이 '확인할 수 없음'·👎 였고 이번에 파일을 직접 골랐으면, 답을 얻은 뒤 앞 질문 → 고른 파일
  const prevA = [...chat.messages].reverse().find((x) => x.role === 'assistant' && !x.edit);
  const prevQ = prevA ? chat.messages[chat.messages.indexOf(prevA) - 1] : undefined;
  const manual = chosen.length && prevA && prevQ?.role === 'user' && (prevA.vote === 'down' || CANT_RE.test(prevA.content) || !prevA.content) ? prevQ.content : null;
  const userMsg: ChatMsg = { role: 'user', content: question, at: new Date().toISOString() };
  chat.messages.push(userMsg);
  chat.updatedAt = userMsg.at;
  assist.saveChat(m.id, chat);
  let busyRun = runs.busy();
  let started = Date.now();

  const enc = new TextEncoder();
  const onAbort = () => ctrl.abort();
  req.signal.addEventListener('abort', onAbort);
  let timer = setTimeout(() => ctrl.abort(), ANSWER_TIMEOUT_MS);
  const c = chat;

  const stream = new ReadableStream<Uint8Array>({
    async start(out) {
      let answer = '', error = '', stopped = false;
      let used: AskResult['used'] = [];
      let res: AskResult | null = null;
      const send = (s: string) => { try { out.enqueue(enc.encode(s)); } catch { /* 화면이 닫힘 — 저장은 계속 */ } };
      // 첫 줄은 꼭 머리 JSON — 파일 고르기 전에 실패해도 화면이 읽을 수 있게
      let headed = false;
      const head = (u: AskResult['used']) => { if (headed) return; headed = true; send(JSON.stringify({ chatId: c.id, title: c.title, files: u, model, busyRun }) + '\n'); };
      try {
        // 이미지를 그리는 중이면 끝날 때까지 기다림(같이 돌면 서로 모델을 내려 둘 다 느려짐) — 기다린 시간은 답 시간·모델 성적·시간 제한에서 뺌
        clearTimeout(timer);
        assist.setLive(key, { model, files: [], question });
        const waited = await assist.waitImage(key, ctrl.signal, () => { head([]); send(`\u001e${JSON.stringify({ type: 'waitImage' })}\n`); });
        if (ctrl.signal.aborted) throw new Error('멈춤');
        timer = setTimeout(() => ctrl.abort(), ANSWER_TIMEOUT_MS);
        if (waited) { started = Date.now(); busyRun = runs.busy(); }
        // 하네스 실행이 없을 때만 다른 모델을 내림(실행 중이면 그 모델을 건드리지 않음 — 답이 느릴 수 있다고 화면이 안내)
        if (!busyRun) await unloadOthers(model);
        // 01-01 B ④: 질문 처리 핵심은 lib/assist-ask.ts (평가 regress/assist-eval.js --real 과 같은 과정)
        res = await runAsk({
          id: m.id, name: m.name, question, chosen, auto, size, model, verify, history, signal: ctrl.signal,
          onStart: (u) => {
            used = u;
            assist.setLive(key, { model, files: u, question });
            if (waited) send(`\u001e${JSON.stringify({ type: 'started', files: u, busyRun })}\n`);
            head(u);
          },
          onPiece: (p) => { answer += p; assist.appendLive(key, p); send(p); },
          onEvent: (ev) => {
            if (ev.type === 'retry') { answer = ''; used = ev.files as AskResult['used']; assist.resetLive(key, used); }
            // 화면에 알림(\u001e + JSON 한 줄) — retry 면 이제까지 받은 답을 지우고 새 파일 목록으로
            send(`\u001e${JSON.stringify(ev)}\n`);
          },
        });
        answer = res.answer;
        used = res.used;
        // 근거 확인에 실패한 답은 배우지 않음(지어낸 답을 정답으로 배우지 않게)
        const answered = !!answer.trim() && !CANT_RE.test(answer) && !MORE_RE.test(answer) && res.verified !== false;
        const cited = citedFiles(answer, allFiles);
        const retried = res.retried;
        // 더 읽기로 답을 얻었으면 "이 질문엔 이 파일" 평가 후보로 모음(⑥) + 배움(⑤) — 끝까지 모른다고 하면 모으지 않음
        if (retried.length && answered) {
          const more = retried.flatMap((r) => r.files);
          assist.addEvalCase(m.id, { q: question, expect: more, how: retried.map((r) => r.how).join(',') });
          // 답이 근거로 댄 파일만 — 자동으로 끼워 넣은 후보(pom.xml 등)는 근거가 아니면 배우지 않음. 모델이 직접 요청한 파일은 그대로
          const learnFiles = more.filter((f) => cited.includes(f));
          const asked = retried.filter((r) => r.how === 'request').flatMap((r) => r.files);
          if (learnFiles.length || asked.length) assist.learn(m.id, question, learnFiles.length ? learnFiles : asked, 1, 'retry');
        }
        if (manual && answered) assist.learn(m.id, manual, chosen.filter((f) => cited.includes(f)).length ? chosen.filter((f) => cited.includes(f)) : chosen, 1, 'manual');
      } catch (e) {
        if (ctrl.signal.aborted) stopped = true;
        else {
          const msg = (e as Error).message || String(e);
          error = isMemoryError(msg) ? `메모리가 부족해 모델을 올리지 못했습니다 — 더 작은 모델을 고르거나 다른 작업이 끝난 뒤 다시 물어보세요. (${msg.slice(0, 200)})`
            : e instanceof OllamaError && e.kind === 'connect' ? msg : msg.slice(0, 500);
          head(used);
          send(`\n\n⚠️ ${error}`);
        }
      } finally {
        clearTimeout(timer);
        req.signal.removeEventListener('abort', onAbort);
        const latest = assist.chat(m.id, c.id) ?? c;
        const r = res as AskResult | null;
        assist.resetModelStats();
        latest.messages.push({ role: 'assistant', autoPick, content: answer, at: new Date().toISOString(), files: used, model, sec: Math.round((Date.now() - started) / 1000), stopped: stopped || undefined, error: error || undefined, retried: r?.retried.length ? r.retried : undefined, verified: r?.verified, evidence: r?.evidence, notes: r?.notes.length ? r.notes : undefined });
        latest.updatedAt = new Date().toISOString();
        assist.saveChat(m.id, latest);
        assist.end(key);
        try { out.close(); } catch { /* 이미 닫힘 */ }
      }
    },
    cancel() { ctrl.abort(); },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
}

/** 설치된 Ollama 모델(비전·임베딩 빼고) — '🤖 자동' 이 고를 수 있는 것 */
async function installedModels(): Promise<string[]> {
  try {
    const r = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(4000) });
    const j = (await r.json()) as { models?: OllamaTag[] };
    return (j.models ?? []).filter((x) => !isCloudTag(x)).map((x) => x.name).filter((n) => !/vl|vision|llava|embed/i.test(n));
  } catch { return []; }
}

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}
