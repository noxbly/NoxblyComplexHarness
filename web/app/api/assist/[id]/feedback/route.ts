import { NextRequest, NextResponse } from 'next/server';
import { assistProject } from '@/lib/assist-access';
import { assist, citedFiles } from '@/lib/assist';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 답 평가(01-01 ⑤ 실패에서 배우기) — 본문 { chatId, index(메시지 번호), vote: 'up' | 'down' | null }
 * up: 답이 근거로 댄 파일(없으면 읽은 파일)을 그 질문의 답으로 배움
 * down: 답이 근거로 댄 자동 고른 파일만 '도움 안 됨'으로(그 파일을 믿고 틀린 답) — 근거 없이 모른다고 한 답이면 파일 탓을 하지 않고,
 *       사람이 파일을 골라 다시 물어 답을 얻으면 그때 배움(ask). 01-01 확인: 읽은 파일 전부를 '도움 안 됨'으로 하면 정답 파일까지 막힘
 * null: 표만 지움
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const b = await req.json().catch(() => ({})) as { chatId?: unknown; index?: unknown; vote?: unknown };
  const chat = typeof b.chatId === 'string' ? assist.chat(g.m.id, b.chatId) : null;
  const i = Number(b.index);
  const msg = chat && Number.isInteger(i) ? chat.messages[i] : undefined;
  const q = chat && i > 0 ? chat.messages[i - 1] : undefined;
  if (!chat || !msg || msg.role !== 'assistant' || msg.edit || q?.role !== 'user') return NextResponse.json({ error: '평가할 답을 찾을 수 없습니다.' }, { status: 404 });
  const vote = b.vote === 'up' || b.vote === 'down' ? b.vote : null;
  msg.vote = vote ?? undefined;
  assist.saveChat(g.m.id, chat);
  let learned = null;
  const used = (msg.files ?? []).map((f) => f.path);
  if (vote === 'up') {
    const cited = citedFiles(msg.content, assist.files(g.m.id).map((f) => f.path));
    const files = cited.length ? cited : used;
    learned = assist.learn(g.m.id, q.content, files, 1, 'up');
  } else if (vote === 'down' && used.length) {
    // 사람이 직접 고른 파일은 '도움 안 됨'으로 배우지 않음(사람의 선택을 자동으로 뒤집지 않게)
    const cited = citedFiles(msg.content, assist.files(g.m.id).map((f) => f.path));
    const blame = (msg.files ?? []).filter((f) => f.auto && cited.includes(f.path)).map((f) => f.path);
    if (blame.length) learned = assist.learn(g.m.id, q.content, blame, -1, 'down');
  }
  return NextResponse.json({ ok: true, vote, learned });
}
