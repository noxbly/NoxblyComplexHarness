import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { requireFullAdmin } from '@/lib/admin-guard';
import { writeImageGenDir } from '@/lib/harness-config';
import { downloads, ImageModelId, modelById, setupStatus } from '@/lib/image-gen';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 디자인 메뉴 준비(12-28) — 전체 관리자만. 본문:
 *  { action: 'download', what: 'engine' | 모델 id(IMAGE_MODELS — sdturbo·zimage·inpaint·upscale) }  엔진·모델 받기(서버가 받음, 진행은 GET /api/images 의 setup.download)
 *  { action: 'cancel' }                                            받기 취소(받던 조각은 남아 이어 받음)
 *  { action: 'dir', dir: string | null }                           엔진·모델 폴더(이 PC). null 이면 기본(NCH/tools/sd)
 */
export async function POST(req: NextRequest) {
  const g = await requireFullAdmin(req, '이미지 생성 준비');
  if (g instanceof NextResponse) return g;
  let b: { action?: unknown; what?: unknown; dir?: unknown };
  try { b = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  if (b.action === 'download') {
    // 12-28: 고정 목록(engine·sdturbo·zimage)이라 새로 넣은 inpaint·upscale 받기가 '받을 것을 고르세요'로 막혔음 → 등록된 모델이면 모두
    const what = b.what === 'engine' ? 'engine' : typeof b.what === 'string' && modelById(b.what) ? (b.what as ImageModelId) : null;
    if (!what) return NextResponse.json({ error: '받을 것을 고르세요.' }, { status: 400 });
    const j = downloads.start(what, g.me);
    if (typeof j === 'string') return NextResponse.json({ error: j }, { status: 409 });
    return NextResponse.json({ setup: setupStatus() }, { status: 202 });
  }
  if (b.action === 'cancel') return NextResponse.json({ ok: downloads.cancel(), setup: setupStatus() });
  if (b.action === 'dir') {
    if (b.dir === null || b.dir === '') { writeImageGenDir(null, g.me); return NextResponse.json({ setup: setupStatus() }); }
    const dir = typeof b.dir === 'string' ? b.dir.trim() : '';
    if (!dir || !path.isAbsolute(dir) || dir.length > 300) return NextResponse.json({ error: '절대 경로를 입력하세요 (예: C:\\nch\\sd, /opt/nch/sd).' }, { status: 400 });
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { return NextResponse.json({ error: `폴더를 만들 수 없습니다: ${(e as Error).message}` }, { status: 400 }); }
    writeImageGenDir(dir, g.me);
    return NextResponse.json({ setup: setupStatus() });
  }
  return NextResponse.json({ error: '알 수 없는 요청입니다.' }, { status: 400 });
}
