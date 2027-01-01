'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** 예전 "환경 점검" 메뉴 주소(2026-12-24 환경설정으로 옮김) — 즐겨찾기 등으로 들어오면 환경설정의 점검 위치로 */
export default function EnvRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/settings#env');
  }, [router]);
  return null;
}
