import { NextRequest, NextResponse } from 'next/server';
import { cloudError } from '@/lib/ollama-http';
import { assistProject } from '@/lib/assist-access';
import { assist, Chat, imageBusy } from '@/lib/assist';
import { EDIT_MAX_FILES, EDIT_REQUEST_MAX, EditMode, startEdit } from '@/lib/assist-edits';
import { EDIT_FALLBACK_SECONDS, editFallback } from '@/lib/edit-fallback';
import { harnessDefaults } from '@/lib/env';
import { migrateBuildStatus, migrateRepairStatus } from '@/lib/migrate-build-status';
import { runs } from '@/lib/runs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MODEL_RE = /^[A-Za-z0-9_.:\-]{1,120}$/;

/**
 * 고치기의 빌드 방식 — 마이그레이션 빌드 확인 설정을 따름. 단 설정이 '이 PC(local)'이면 JDK·Maven 이 없어도 local:
 * Node 프로젝트(2027-01-01)는 node·npm 만 있으면 되고, Java 프로젝트에 JDK 가 없으면 assist-edit.py 가 이유를 알림
 */
function editMode(st: { kind: string; mode: string; reason: string }): { kind: EditMode; reason: string } {
  if (st.kind === 'container') return { kind: 'container', reason: st.reason };
  if (st.kind === 'local' || st.mode === 'local') return { kind: 'local', reason: st.reason };
  return { kind: 'none', reason: st.reason };
}

/** ② 고치기에 쓸 빌드 방식(마이그레이션 빌드 확인 설정과 같음)·aider 유무 — 화면이 고치기 칸을 그릴 때 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const [st, rs, fb] = await Promise.all([migrateBuildStatus(), migrateRepairStatus(), editFallback()]);
  return NextResponse.json({ build: editMode(st), aider: rs.aider, fallback: fb && { model: fb, minutes: EDIT_FALLBACK_SECONDS / 60 }, busy: assist.busyKey(), runBusy: runs.busy() });
}

/**
 * 고치기 시작 — 본문 { request, files[1~6], model?, tests?, rounds?(1~5), fallback?(보조 모델로 한 번 더), chatId?, trust? }
 * 빌드는 마이그레이션과 같은 조건: 컨테이너, 또는 이 PC 빌드는 "신뢰하는 프로젝트" 확인(전체 관리자만 — 코드 어시스턴트 자체가 전체 관리자만).
 * 빌드 확인을 쓸 수 없으면(컨테이너 없음·이 PC 빌드 꺼짐) 빌드 없이 고치고 결과에 그렇게 표시. Java(Maven·Gradle)·Node(package.json) 프로젝트를 빌드.
 * 로컬(Ollama) 모델만 — 소스가 밖으로 나가지 않게. 하네스 실행 중이면 거절(aider 가 다른 모델을 내리므로).
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const { me, m } = g;
  if (m.status !== 'ready') return bad('프로젝트를 아직 준비하는 중이거나 준비에 실패했습니다.');
  const b = await req.json().catch(() => ({})) as { request?: unknown; files?: unknown; model?: unknown; tests?: unknown; rounds?: unknown; fallback?: unknown; chatId?: unknown; trust?: unknown };
  const request = typeof b.request === 'string' ? b.request.trim() : '';
  if (!request) return bad('무엇을 고칠지 적어 주세요.');
  if (request.length > EDIT_REQUEST_MAX) return bad(`요청은 ${EDIT_REQUEST_MAX}자 이하로 적어 주세요.`);
  const known = new Set(assist.files(m.id).map((f) => f.path));
  const files = [...new Set((Array.isArray(b.files) ? b.files : []).filter((x): x is string => typeof x === 'string' && known.has(x)))];
  if (!files.length) return bad('고칠 파일을 왼쪽 목록에서 1개 이상 고르세요.');
  if (files.length > EDIT_MAX_FILES) return bad(`고칠 파일은 ${EDIT_MAX_FILES}개까지 고를 수 있습니다.`);
  let model = typeof b.model === 'string' ? b.model.trim().replace(/^ollama\//, '') : '';
  if (!model || !MODEL_RE.test(model)) model = ([...harnessDefaults().ladder].reverse().find((x) => x.startsWith('ollama/')) ?? '').replace(/^ollama\//, '');
  if (!model) return bad('고칠 Ollama 모델이 없습니다 (시스템 설정의 모델 순서를 확인하세요).');
  const cloud = await cloudError(model);
  if (cloud) return bad(cloud);
  const rounds = Number.isInteger(b.rounds) && (b.rounds as number) >= 1 && (b.rounds as number) <= 5 ? (b.rounds as number) : 3;
  if (runs.busy()) return bad('프롬프트 실행이 진행 중입니다 — 고치기는 모델을 바꿔 올리므로 실행이 끝난 뒤에 하세요.', 409);
  const [st, rs] = await Promise.all([migrateBuildStatus(), migrateRepairStatus()]);
  if (!rs.aider) return bad('aider 를 찾지 못했습니다 — 설치: python -m pip install aider-install 후 aider-install', 409);
  const mode = editMode(st).kind;
  if (mode === 'local' && b.trust !== true) return bad('이 PC 에서 빌드하려면 "신뢰하는 프로젝트입니다"를 확인하세요(프로젝트 코드가 이 PC 에서 실행됨).');

  if (imageBusy()) return bad('디자인 메뉴가 이미지를 그리는 중입니다 — 메모리를 같이 쓰므로 그림이 끝난 뒤에 하세요.', 409);

  let chat: Chat | null = typeof b.chatId === 'string' && b.chatId ? assist.chat(m.id, b.chatId) : null;
  if (typeof b.chatId === 'string' && b.chatId && !chat) return bad('대화를 찾을 수 없습니다.', 404);
  chat ??= assist.newChat(m.id, me, `✎ ${request}`);
  const fallback = b.fallback === true ? await editFallback(model) : null;
  const e = startEdit(m, { chatId: chat.id, by: me, request, files, model: `ollama/${model}`, mode, modeReason: mode === 'none' ? st.reason : undefined, tests: b.tests === true && mode !== 'none', rounds, fallback: fallback ? `ollama/${fallback}` : undefined });
  if (typeof e === 'string') return bad(e, 409);
  const at = new Date().toISOString();
  chat.messages.push({ role: 'user', content: request, at }, { role: 'assistant', content: '', at, edit: e.id, files: files.map((p) => ({ path: p, auto: false })), model });
  chat.updatedAt = at;
  assist.saveChat(m.id, chat);
  return NextResponse.json({ editId: e.id, chatId: chat.id });
}

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}
