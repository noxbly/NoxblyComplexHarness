#!/usr/bin/env node
'use strict';
/**
 * 동봉 패치노트 만들기 — 판을 낼 때 한 번 실행해 lib/patch-notes-bundled.json 을 새로 쓴다.
 * 온라인 읽기가 꺼져 있거나 닿지 않는 곳(폐쇄망)에서도 그 판까지의 패치노트가 보이게 하려는 것.
 *
 *   node scripts/export-patch-notes.js                 기본 주소(lib/patch-notes.ts DEFAULT_URL)에서
 *   VIZ_PATCH_NOTES_URL=<목록 주소> node scripts/export-patch-notes.js
 *
 * 공개된 글만 받는다(공개 API). 한국어·영어 본문을 모두 담는다(영어가 없으면 en 은 null).
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_URL = 'https://api.noxbly.com/api/public/patches?site=nch';
const OUT = path.join(__dirname, '..', 'lib', 'patch-notes-bundled.json');
const base = new URL((process.env.VIZ_PATCH_NOTES_URL || DEFAULT_URL).trim());
if (base.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(base.hostname)) {
  console.error('https 주소만 쓸 수 있습니다:', base.toString());
  process.exit(2);
}

async function getJson(u) {
  const r = await fetch(u, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`${u} → HTTP ${r.status}`);
  const j = await r.json();
  if (j.success !== true) throw new Error(`${u} → ${j.message || '실패'}`);
  return j.data;
}

async function list(lang) {
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const u = new URL(base.toString());
    u.searchParams.set('lang', lang);
    u.searchParams.set('page', String(page));
    u.searchParams.set('size', '50');
    const d = await getJson(u);
    out.push(...d.items);
    if (page >= (d.totalPages || 1)) break;
  }
  return out;
}

async function detail(id, lang) {
  const u = new URL(base.toString());
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/${id}`;
  u.searchParams.set('lang', lang);
  return getJson(u);
}

(async () => {
  const items = await list('ko');
  const notes = [];
  for (const it of items) {
    const ko = await detail(it.id, 'ko');
    const en = await detail(it.id, 'en');
    // 영어 글이 없으면 API 가 한국어를 그대로 주므로 같으면 null
    const hasEn = en.title !== ko.title || en.content !== ko.content;
    notes.push({
      id: it.id, version: it.version, category: it.category, releasedAt: it.releasedAt,
      ko: { title: ko.title, content: ko.content },
      en: hasEn ? { title: en.title, content: en.content } : null,
    });
  }
  const data = { generatedAt: new Date().toISOString(), notes };
  fs.writeFileSync(OUT, JSON.stringify(data, null, 2) + '\n', 'utf8');
  console.log(`동봉 패치노트 ${notes.length}개 → ${path.relative(process.cwd(), OUT)}`);
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
