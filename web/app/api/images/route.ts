import { NextRequest, NextResponse } from 'next/server';
import { isFullAdmin } from '@/lib/auth';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { setupStatus } from '@/lib/image-gen';
import { assistBusy, EDIT_STRENGTHS, IMAGE_SIZES, ImageSize, imageJobs, MASK_STRENGTHS, REF_STRENGTHS } from '@/lib/image-jobs';
import { runs } from '@/lib/runs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 디자인 메뉴(12-28) — 갤러리(내가 만든 최근 작업)·엔진/모델 상태·대기 상황 */
export async function GET(req: NextRequest) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  // 12-28: 자기가 만든 그림만(전체 관리자도), 대기열은 같이 써서 다른 관리자 작업 수만
  return NextResponse.json({ jobs: imageJobs.list(me), othersActive: imageJobs.othersActive(me), setup: setupStatus(), runsBusy: runs.busy(), assistBusy: assistBusy(), full: await isFullAdmin(me), sizes: IMAGE_SIZES, strengths: REF_STRENGTHS, editStrengths: { ...EDIT_STRENGTHS, ...MASK_STRENGTHS } });
}

/** 이미지 만들기 — 본문 { prompt, promptEn?, quality: draft|final, size(…|ref), seed?, count?, fromJob?, fromIndex?,
 *  2단계: refData?(data URL, PNG·JPEG 8MB 까지) | refFrom?('<작업 id>/<파일>'), refName?, strength?(0.2~0.9), preset? }
 *  3단계 이어서 수정: { parent: '<작업 id>/img-N.png', kind: whole|mask, instruction, strength?, maskData?(PNG data URL, 그림과 같은 크기), count? } */
export async function POST(req: NextRequest) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 }); }
  // 12-28 올린 사진 → 갤러리 작업(그리지 않음)
  if (typeof b.upload === 'string') {
    const job = imageJobs.upload({ by: me, data: b.upload, name: typeof b.name === 'string' ? b.name : null,
      ow: typeof b.ow === 'number' ? b.ow : null, oh: typeof b.oh === 'number' ? b.oh : null });
    if (typeof job === 'string') return NextResponse.json({ error: job }, { status: 400 });
    return NextResponse.json({ job }, { status: 201 });
  }
  // 12-28 업스케일 { upscale: '<작업 id>/img-N.png', scale: 2|4 }
  if (typeof b.upscale === 'string') {
    const job = imageJobs.upscaleJob({ by: me, parent: b.upscale, scale: typeof b.scale === 'number' ? b.scale : 4 });
    if (typeof job === 'string') return NextResponse.json({ error: job }, { status: 400 });
    return NextResponse.json({ job }, { status: 201 });
  }
  if (typeof b.parent === 'string') {
    const job = imageJobs.edit({
      by: me, parent: b.parent, kind: b.kind === 'mask' ? 'mask' : b.kind === 'erase' ? 'erase' : 'whole', instruction: typeof b.instruction === 'string' ? b.instruction : '', photoDesc: typeof b.photoDesc === 'string' ? b.photoDesc : null,
      strength: typeof b.strength === 'number' ? b.strength : null, maskData: typeof b.maskData === 'string' ? b.maskData : null,
      count: typeof b.count === 'number' ? Math.floor(b.count) : undefined,
    });
    if (typeof job === 'string') return NextResponse.json({ error: job }, { status: 400 });
    return NextResponse.json({ job }, { status: 201 });
  }
  const prompt = typeof b.prompt === 'string' ? b.prompt.slice(0, 1000) : '';
  const promptEn = typeof b.promptEn === 'string' ? b.promptEn.slice(0, 1000) : null;
  const quality = b.quality === 'final' ? 'final' : 'draft';
  const size = (typeof b.size === 'string' && (b.size in IMAGE_SIZES || b.size === 'ref') ? b.size : 'square') as ImageSize;
  const seed = typeof b.seed === 'number' ? Math.floor(b.seed) : null;
  const count = typeof b.count === 'number' ? Math.floor(b.count) : undefined;
  const fromJob = typeof b.fromJob === 'string' ? b.fromJob : null;
  const fromIndex = typeof b.fromIndex === 'number' ? b.fromIndex : null;
  const refData = typeof b.refData === 'string' ? b.refData : null;
  const refFrom = typeof b.refFrom === 'string' ? b.refFrom : null;
  const refName = typeof b.refName === 'string' ? b.refName : null;
  const strength = typeof b.strength === 'number' ? b.strength : null;
  const preset = typeof b.preset === 'string' ? b.preset : null;
  const job = imageJobs.create({ by: me, prompt, promptEn, quality, size, seed, count, fromJob, fromIndex, refData, refFrom, refName, strength, preset });
  if (typeof job === 'string') return NextResponse.json({ error: job }, { status: 400 });
  return NextResponse.json({ job }, { status: 201 });
}
