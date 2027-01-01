import { NextResponse } from 'next/server';
import { runMetrics } from '@/lib/metrics';
import { openableRun, runOpenable, runVisible } from '@/lib/run-access';
import { ID_RE, runs } from '@/lib/runs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: { id: string } }) {
  if (!ID_RE.test(params.id)) return NextResponse.json({ error: '잘못된 실행 ID' }, { status: 400 });
  const g = await openableRun(req, params.id);   // 12-28: 내 것(또는 실행한 사람 없는 기록은 전체 관리자)·모델 비교 칸만
  if (g instanceof NextResponse) return g;
  const { meta, v } = g;
  return NextResponse.json({
    meta,
    metrics: runMetrics(meta),
    files: await runs.filesAny(params.id, !!meta.remote),
    queuePosition: meta.status === 'queued' ? runs.queuePosition(params.id) : -1,
    // 수정 이력: 원본 → … → 바로 앞 단계, 그리고 이 결과에서 이어서 수정한 다음 단계들
    ancestors: (await runs.ancestorsOf(meta)).filter((c) => runOpenable(c, v)).map((c) => ({ id: c.id, status: c.status, editRound: c.continueOf ? c.editRound ?? null : 0, task: c.task.slice(0, 120) })),
    children: (await runs.childrenOf(params.id)).filter((c) => runVisible(c, v)).map((c) => ({ id: c.id, status: c.status, editRound: c.editRound ?? null, task: c.task.slice(0, 120) })),
  });
}

export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  if (!ID_RE.test(params.id)) return NextResponse.json({ error: '잘못된 실행 ID' }, { status: 400 });
  const g = await openableRun(req, params.id);
  if (g instanceof NextResponse) return g;
  // 지우기는 목록 기준(모델 비교 칸은 모델 비교 화면에서 묶음으로 지움)
  if (!runVisible(g.meta, g.v)) return NextResponse.json({ error: '실행 기록을 찾을 수 없습니다.' }, { status: 404 });
  const r = await runs.remove(params.id);
  if (r === 'active') return NextResponse.json({ error: '진행 중인 실행입니다. 먼저 취소하세요.' }, { status: 409 });
  if (r === 'remote') return NextResponse.json({ error: '다른 기기에서 실행한 기록입니다. 그 기기에서 삭제하세요.' }, { status: 409 });
  if (r === 'missing') return NextResponse.json({ error: '실행 기록을 찾을 수 없습니다.' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
