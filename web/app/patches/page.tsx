'use client';

import PatchNotes from '@/components/PatchNotes';
import { useT } from '@/components/I18nProvider';

/** 패치노트 — 읽기 전용, 로그인한 누구나(components/PatchNotes.tsx) */
export default function PatchesPage() {
  const t = useT();
  return (
    <div className="stack">
      <div>
        <h1>{t('패치노트')}</h1>
        <p className="muted" style={{ margin: 0 }}>{t('NCH 에 새로 생기거나 바뀐 내용을 버전별로 기록합니다.')}</p>
      </div>
      <PatchNotes />
    </div>
  );
}
