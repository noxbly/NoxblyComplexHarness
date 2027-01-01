import fs from 'fs';
import { NextRequest, NextResponse } from 'next/server';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { imageJobs } from '@/lib/image-jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 만든 그림 — ?name=img-N.png · 참고 이미지 ref.png|jpg (&download=1 이면 받기) */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me) return new NextResponse('로그인이 필요합니다.', { status: 401 });
  const u = new URL(req.url);
  const name = u.searchParams.get('name') ?? '';
  const p = imageJobs.getOwn(params.id, me) ? imageJobs.imagePath(params.id, name) : null;   // 12-28: 만든 사람만
  if (!p) return new NextResponse('찾을 수 없습니다.', { status: 404 });
  const headers: Record<string, string> = { 'Content-Type': name.endsWith('.jpg') ? 'image/jpeg' : 'image/png', 'Cache-Control': 'private, max-age=86400' };
  if (u.searchParams.get('download') === '1') headers['Content-Disposition'] = `attachment; filename="${params.id}-${name}"`;
  return new NextResponse(new Uint8Array(fs.readFileSync(p)), { headers });
}
