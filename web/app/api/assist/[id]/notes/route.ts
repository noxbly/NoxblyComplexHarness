import { NextRequest, NextResponse } from 'next/server';
import { assistProject } from '@/lib/assist-access';
import { assist } from '@/lib/assist';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 확인된 사실(정정 메모) 목록 — 근거 파일이 정정 뒤 바뀌었으면 stale 에 그 파일 (01-01 지속 교정 A ①) */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  return NextResponse.json({ items: assist.notes(g.m.id) });
}

/**
 * 정답 알려 주기 — 본문 { chatId, index(고칠 답의 메시지 번호), text(정답, 파일:줄 을 적으면 그 파일도 배움) }
 * 바로 앞 질문과 묶어 확인된 사실로 저장, 그 답에는 corrected 로 표시
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const b = await req.json().catch(() => ({})) as { chatId?: unknown; index?: unknown; text?: unknown };
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  if (text.length < 2) return NextResponse.json({ error: '정답을 적어 주세요.' }, { status: 400 });
  if (text.length > 2000) return NextResponse.json({ error: '정답은 2000자 이하로 적어 주세요.' }, { status: 400 });
  const chat = typeof b.chatId === 'string' ? assist.chat(g.m.id, b.chatId) : null;
  const i = Number(b.index);
  const msg = chat && Number.isInteger(i) ? chat.messages[i] : undefined;
  const q = chat && i > 0 ? chat.messages[i - 1] : undefined;
  if (!chat || !msg || msg.role !== 'assistant' || msg.edit || q?.role !== 'user') return NextResponse.json({ error: '고칠 답을 찾을 수 없습니다.' }, { status: 404 });
  const note = assist.addNote(g.m.id, { q: q.content, text, wrong: msg.content, by: g.me });
  msg.corrected = note.id;
  assist.saveChat(g.m.id, chat);
  return NextResponse.json({ note });
}

/** 지우기 — ?id=<n-…> 또는 ?all=1 */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const q = req.nextUrl.searchParams;
  const id = q.get('all') === '1' ? 'all' : q.get('id') ?? '';
  if (id !== 'all' && !/^n-[a-f0-9]{10}$/.test(id)) return NextResponse.json({ error: '잘못된 요청입니다.' }, { status: 400 });
  return NextResponse.json({ removed: assist.removeNote(g.m.id, id) });
}
