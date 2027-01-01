/**
 * 프롬프트 실행 기록 보기 권한 (2026-12-28 사용자 요청)
 * - 관리자별로 자기가 실행한 결과만(createdBy = 나). 전체 관리자도 남의 것은 안 봄.
 * - 실행한 관리자가 기록되지 않은 결과(12-26 전 기록 등 createdBy 없음)는 전체 관리자만 봄.
 * - 모델 비교(batchId 있음)의 한 칸은 모델 비교 화면이 함께 쓰므로 상세·파일·진행은 예전처럼 열림(목록에서는 위 규칙대로 거름).
 * 남의 기록은 있는지도 알리지 않음(404).
 */
import { NextRequest, NextResponse } from 'next/server';
import { isFullAdmin } from './auth';
import { readToken, SESSION_COOKIE } from './auth-edge';
import { runs } from './runs';
import type { RunMeta } from './types';

export interface Viewer { me: string; full: boolean; }

/** 목록·삭제 기준 — 내 것, 또는 실행한 사람이 없는 기록이면 전체 관리자 */
export const runVisible = (m: Pick<RunMeta, 'createdBy'>, v: Viewer): boolean => (m.createdBy ? m.createdBy === v.me : v.full);
/** 상세·파일·진행·받기·이어서 수정 기준 — 위 + 모델 비교 칸 */
export const runOpenable = (m: Pick<RunMeta, 'createdBy' | 'batchId'>, v: Viewer): boolean => !!m.batchId || runVisible(m, v);

export async function viewer(req: NextRequest | Request): Promise<Viewer | null> {
  const cookie = req instanceof NextRequest ? req.cookies.get(SESSION_COOKIE)?.value : parseCookie(req.headers.get('cookie'), SESSION_COOKIE);
  const me = await readToken(cookie);
  return me ? { me, full: await isFullAdmin(me) } : null;
}

function parseCookie(h: string | null, name: string): string | undefined {
  for (const part of (h ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

/** 열어 볼 수 있는 실행 — 아니면 401/404 응답 */
export async function openableRun(req: NextRequest | Request, id: string): Promise<{ meta: RunMeta; v: Viewer } | NextResponse> {
  const v = await viewer(req);
  if (!v) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  const meta = await runs.getAny(id);
  if (!meta || !runOpenable(meta, v)) return NextResponse.json({ error: '실행 기록을 찾을 수 없습니다.' }, { status: 404 });
  return { meta, v };
}
