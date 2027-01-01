import fs from 'fs';
import { NextRequest, NextResponse } from 'next/server';
import { assistProject } from '@/lib/assist-access';
import { applyEdit, editLogPath, editPatch, editProgress, editResult, getEdit, stopEdit } from '@/lib/assist-edits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 고치기 상태 — 진행 중이면 progress, 끝났으면 result · ?patch=1(&files=a,b) .patch 받기 · ?log=1 작업 기록(마지막 1MB) */
export async function GET(req: NextRequest, { params }: { params: { id: string; eid: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const e = getEdit(g.m.id, params.eid);
  if (!e) return NextResponse.json({ error: '고치기 기록을 찾을 수 없습니다.' }, { status: 404 });
  const q = req.nextUrl.searchParams;
  if (q.get('patch') === '1') {
    const only = (q.get('files') ?? '').split(',').filter(Boolean);
    const text = editPatch(g.m.id, e.id, only);
    if (!text) return NextResponse.json({ error: '받을 변경이 없습니다.' }, { status: 404 });
    return new NextResponse(text, { headers: { 'Content-Type': 'text/x-diff; charset=utf-8', 'Content-Disposition': `attachment; filename="${e.id}.patch"`, 'Cache-Control': 'no-store' } });
  }
  if (q.get('log') === '1') {
    let text = '';
    try { const buf = fs.readFileSync(editLogPath(g.m.id, e.id)); text = buf.subarray(Math.max(0, buf.length - 1024 * 1024)).toString('utf8'); }
    catch { return NextResponse.json({ error: '작업 기록이 없습니다.' }, { status: 404 }); }
    return new NextResponse(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  const { base: _base, ...meta } = e;
  return NextResponse.json({ edit: meta, progress: e.status === 'running' ? editProgress(g.m.id, e.id) : null, result: e.status === 'running' ? null : editResult(g.m.id, e.id) });
}

/** { action: 'stop' } 멈추기 · { action: 'apply', files: [] } 고른 파일을 프로젝트에 반영 */
export async function POST(req: NextRequest, { params }: { params: { id: string; eid: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const b = await req.json().catch(() => ({})) as { action?: unknown; files?: unknown };
  if (b.action === 'stop') return stopEdit(g.m.id, params.eid) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: '진행 중인 고치기가 없습니다.' }, { status: 409 });
  if (b.action === 'apply') {
    const files = (Array.isArray(b.files) ? b.files : []).filter((x): x is string => typeof x === 'string');
    const r = applyEdit(g.m.id, params.eid, files, g.me);
    if (typeof r === 'string') return NextResponse.json({ error: r }, { status: 409 });
    return NextResponse.json(r);
  }
  return NextResponse.json({ error: '알 수 없는 요청입니다.' }, { status: 400 });
}
