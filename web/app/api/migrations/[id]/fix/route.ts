import { NextRequest, NextResponse } from 'next/server';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { visibleMigration } from '@/lib/migration-access';
import { FIX_RULES } from '@/lib/migration-types';
import { migrations } from '@/lib/migrations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 변환 결과(changes.json — 파일별 diff·남은 고칠 곳) */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visibleMigration(req, params.id);
  if (m instanceof NextResponse) return m;
  return NextResponse.json({ fix: m.fix ?? null, changes: m.fix?.status === 'done' ? migrations.changes(m.id) : null });
}

/** 자동 변환 시작 — 본문 { rules: string[] } (글자만 바꾸고 아무것도 실행하지 않음) */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const m = await visibleMigration(req, params.id);
  if (m instanceof NextResponse) return m;
  const me = (await readToken(req.cookies.get(SESSION_COOKIE)?.value)) ?? '';
  let body: { rules?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  const ids = new Set(FIX_RULES.map((r) => r.id));
  const rules = Array.isArray(body.rules) ? body.rules.filter((r): r is string => typeof r === 'string' && ids.has(r)) : [];
  if (!rules.length) return NextResponse.json({ error: '변환할 규칙을 하나 이상 고르세요.' }, { status: 400 });
  if (migrations.busy()) return NextResponse.json({ error: '마이그레이션 작업이 이미 2건 진행 중입니다.' }, { status: 429 });
  const r = migrations.fix(m.id, rules, me);
  if (r === 'active') return NextResponse.json({ error: '이 기록에서 다른 작업이 진행 중입니다.' }, { status: 409 });
  if (r === 'notready') return NextResponse.json({ error: '진단이 끝난 뒤 변환할 수 있습니다.' }, { status: 409 });
  return NextResponse.json({ ok: true });
}
