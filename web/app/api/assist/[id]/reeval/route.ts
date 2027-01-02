import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { NextRequest, NextResponse } from 'next/server';
import { cloudError } from '@/lib/ollama-http';
import { assistProject } from '@/lib/assist-access';
import { ASSIST_DIR, assist, imageBusy } from '@/lib/assist';
import { GLOSSARY_FILE } from '@/lib/assist-glossary';
import { harnessDefaults } from '@/lib/env';
import { runs } from '@/lib/runs';
import { VIZ_ROOT } from '@/lib/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 재평가(01-01 B ④) — 이 프로젝트의 정정 메모(그 질문의 정정은 빼고)·모인 질문을 실제 모델로 다시 돌려 파일·답·인용 확인 비율을 잼.
 * regress/assist-eval.js --real --project 를 뒤에서 실행(화면과 같은 lib/assist-ask.ts 과정). 도는 동안 묻기·고치기는 막음(assist.editing).
 * 결과 assist/<id>/reeval.json · 지난 결과는 reeval-prev.json(비교용)
 */
const out = (id: string) => path.join(ASSIST_DIR, id, 'reeval.json');
const prev = (id: string) => path.join(ASSIST_DIR, id, 'reeval-prev.json');
const readJson = (p: string) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const running = !!assist.editing?.key.startsWith(`${g.m.id}/reeval/`);
  const items = (readJson(path.join(ASSIST_DIR, g.m.id, 'notes.json')) ?? []).length + (readJson(path.join(ASSIST_DIR, g.m.id, 'eval-cases.json')) ?? []).length;
  return NextResponse.json({ running, items, result: readJson(out(g.m.id)), prev: readJson(prev(g.m.id)) });
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  if (assist.editing || assist.busyKey()) return NextResponse.json({ error: '다른 질문·고치기·재평가가 진행 중입니다. 끝난 뒤에 하세요.' }, { status: 409 });
  if (runs.busy()) return NextResponse.json({ error: '프롬프트 실행이 진행 중입니다 — 끝난 뒤에 재평가하세요.' }, { status: 409 });
  const b = await req.json().catch(() => ({})) as { model?: unknown };
  let model = typeof b.model === 'string' && /^[A-Za-z0-9_.:\-]{1,120}$/.test(b.model) ? b.model : '';
  if (!model) model = ([...harnessDefaults().ladder].reverse().find((x) => x.startsWith('ollama/')) ?? '').replace(/^ollama\//, '');
  if (!model) return NextResponse.json({ error: '재평가할 Ollama 모델이 없습니다.' }, { status: 400 });
  const cloud = await cloudError(model);
  if (cloud) return NextResponse.json({ error: cloud }, { status: 400 });
  if (imageBusy()) return NextResponse.json({ error: '디자인 메뉴가 이미지를 그리는 중입니다 — 그림이 끝난 뒤에 재평가하세요.' }, { status: 409 });
  const id = g.m.id;
  if (fs.existsSync(out(id))) fs.copyFileSync(out(id), prev(id));
  const tmp = out(id) + '.tmp';
  // 저장소의 regress/assist-eval.js (web 의 한 단계 위) — 격리 서버(VIZ_ROOT 를 바꾼 경우)에서도 같은 스크립트를 씀
  const script = path.join(VIZ_ROOT, 'regress', 'assist-eval.js');
  const child = spawn(process.execPath, [script, '--real', '--project', path.join(ASSIST_DIR, id), '--model', model, '--json', tmp], {
    cwd: path.dirname(script), windowsHide: true, env: { ...process.env, HARNESS_ASSIST_GLOSSARY: GLOSSARY_FILE() },
  });
  let log = '';
  child.stdout.on('data', (d) => { log = (log + d).slice(-20000); });
  child.stderr.on('data', (d) => { log = (log + d).slice(-20000); });
  const key = `${id}/reeval/${Date.now()}`;
  assist.editing = { key, kill: () => child.kill() };
  child.on('close', (code) => {
    if (assist.editing?.key === key) assist.editing = null;
    try {
      const r = readJson(tmp) ?? { error: log.slice(-2000) || `종료 코드 ${code}` };
      fs.writeFileSync(out(id), JSON.stringify({ ...r, model, finishedAt: new Date().toISOString(), log: log.slice(-6000) }, null, 1));
      fs.rmSync(tmp, { force: true });
    } catch { /* 무시 */ }
  });
  return NextResponse.json({ ok: true, model });
}

/** 멈추기 */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  if (!assist.editing?.key.startsWith(`${g.m.id}/reeval/`)) return NextResponse.json({ error: '진행 중인 재평가가 없습니다.' }, { status: 409 });
  assist.editing.kill();
  return NextResponse.json({ ok: true });
}
