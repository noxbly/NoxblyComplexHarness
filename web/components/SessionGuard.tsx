'use client';

import { useEffect } from 'react';
import { checkSession } from '@/lib/session-guard';

const EVERY_MS = 60_000;

/** 열어 두기만 한 화면도 세션이 끝나면 로그인 화면으로 — 보이는 동안 1분마다, 탭으로 돌아왔을 때 바로 확인(lib/session-guard.ts) */
export default function SessionGuard() {
  useEffect(() => {
    const check = () => { if (document.visibilityState === 'visible') checkSession(); };
    const timer = setInterval(check, EVERY_MS);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return null;
}
