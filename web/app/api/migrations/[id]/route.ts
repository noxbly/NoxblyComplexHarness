import { NextRequest, NextResponse } from 'next/server';
import { visibleMigration as visible } from '@/lib/migration-access';
import { migrations } from '@/lib/migrations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visible(req, params.id);
  if (m instanceof NextResponse) return m;
  return NextResponse.json({ meta: m, report: m.status === 'done' ? migrations.report(m.id) : null });
}

/** 다시 진단 (같은 원본) */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visible(req, params.id);
  if (m instanceof NextResponse) return m;
  if (migrations.busy()) return NextResponse.json({ error: '진단이 이미 2건 진행 중입니다.' }, { status: 429 });
  const r = migrations.rescan(m.id);
  if (r === 'active') return NextResponse.json({ error: '이미 진단 중입니다.' }, { status: 409 });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visible(req, params.id);
  if (m instanceof NextResponse) return m;
  const r = migrations.remove(m.id);
  if (r === 'active') return NextResponse.json({ error: '진단 중에는 지울 수 없습니다.' }, { status: 409 });
  return NextResponse.json({ ok: true });
}
