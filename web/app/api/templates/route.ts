import { NextRequest, NextResponse } from 'next/server';
import { isFullAdmin } from '@/lib/auth';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { deleteTemplate, InvalidTemplate, listTemplates, markUsed, saveTemplate } from '@/lib/templates';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 자주 쓰는 지시(템플릿) — 2026-12-27, lib/templates.ts
 * GET → { templates, me, full } · POST { id?, name, mode, spaFramework?, multiPage?, task } → 저장 / POST { action: 'use', id } → 쓴 횟수 +1
 * DELETE ?id= (만든 사람 또는 전체 관리자)
 */
async function who(req: NextRequest) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  return me ? { me, full: await isFullAdmin(me) } : null;
}

const fail = (e: unknown) => NextResponse.json({ error: e instanceof InvalidTemplate ? e.message : `템플릿을 저장하지 못했습니다: ${(e as Error).message}` },
  { status: e instanceof InvalidTemplate ? 400 : 500 });

export async function GET(req: NextRequest) {
  const u = await who(req);
  if (!u) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  try {
    return NextResponse.json({ templates: await listTemplates(), me: u.me, full: u.full });
  } catch (e) {
    return fail(e);
  }
}

export async function POST(req: NextRequest) {
  const u = await who(req);
  if (!u) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 잘못되었습니다.' }, { status: 400 }); }
  try {
    if (body.action === 'use') {
      await markUsed(String(body.id ?? ''));
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ template: await saveTemplate(body, u.me, u.full) });
  } catch (e) {
    return fail(e);
  }
}

export async function DELETE(req: NextRequest) {
  const u = await who(req);
  if (!u) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  try {
    await deleteTemplate(req.nextUrl.searchParams.get('id') ?? '', u.me, u.full);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return fail(e);
  }
}
