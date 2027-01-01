#!/usr/bin/env node
/**
 * 코드 어시스턴트 평가 (2027-01-01, 자체 보강 1단계 ⑥) — 파일 고르기·프로젝트 요약 카드·더 읽기 판정을 숫자로.
 *
 *   node regress/assist-eval.js                         # 고정 예제(regress/assist/fixtures) + cases.json — 하나라도 틀리면 종료 코드 1
 *   node regress/assist-eval.js --project assist/<id>   # 올린 프로젝트에서 모인 정답(eval-cases.json, 더 읽기로 답을 얻은 질문)으로 맞힌 비율
 *
 *   ── 01-01 B ④ 자동 재평가(실제 모델, 화면과 같은 lib/assist-ask.ts 과정) ──
 *   node regress/assist-eval.js --real                                  # 고정 예제의 real 사례(질문 → 답에 있어야 할 낱말)
 *   node regress/assist-eval.js --real --project assist/<id>            # 그 프로젝트의 정정 메모(그 질문의 정정은 빼고 — 고쳐 주지 않아도 맞히나)·모인 질문
 *        [--model qwen2.5-coder:7b] [--variants current,strict] [--save-baseline] [--json 결과.json]
 *        [--models qwen2.5-coder:1.5b,qwen2.5-coder:7b]   # C ⑤: 같은 질문을 여러 모델로 — '🤖 자동' 모델 고르기의 성적 자료가 됨
 *   결과 regress/results/assist-real-<시각>.json, 기준 regress/results/baseline-assist-real-<fixtures|프로젝트id>.json 과 비교해 나빠진 것 ⚠️
 *   주기적으로: Windows 작업 스케줄러·cron 에서 밤에 위 명령(다른 무거운 작업과 겹치지 않게)
 *
 * web/lib/assist.ts·assist-card.ts 를 그대로(TypeScript 를 그 자리에서 변환해) 씀 — 화면과 같은 규칙을 잼. 모델은 쓰지 않음.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const ts = require(path.join(WEB, 'node_modules', 'typescript'));

function load(assistDir, real = false) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nch-assist-eval-'));
  fs.mkdirSync(path.join(tmp, 'lib'));
  for (const f of ['assist', 'assist-card', 'assist-learn', 'assist-notes', 'assist-verify', 'assist-glossary', 'assist-models', 'model-catalog', 'ollama-http']) {
    const src = fs.readFileSync(path.join(WEB, 'lib', `${f}.ts`), 'utf8');
    fs.writeFileSync(path.join(tmp, 'lib', `${f}.js`), ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText);
  }
  fs.writeFileSync(path.join(tmp, 'lib', 'config.js'), `exports.PYTHON='python';exports.VIZ_ROOT=${JSON.stringify(ROOT)};exports.OLLAMA_URL=process.env.OLLAMA_URL||'http://127.0.0.1:11434';`);
  fs.writeFileSync(path.join(tmp, 'lib', 'runs.js'), "exports.newId=()=>'00000000-000000-eval';");
  // 대화를 DB 에 저장하는 부분은 빈 동작으로 — 평가는 DB 를 쓰지 않음
  fs.writeFileSync(path.join(tmp, 'lib', 'assist-share.js'), 'exports.shareSaved=exports.shareRemoved=()=>{};');
  process.env.HARNESS_ASSIST_DIR = assistDir;
  // 평가는 실제 승인 사전을 건드리지 않게 임시 사전(--project·--real 은 실제 사전을 씀)
  if (!process.env.HARNESS_ASSIST_GLOSSARY && !process.argv.includes('--project') && !process.argv.includes('--real')) process.env.HARNESS_ASSIST_GLOSSARY = path.join(tmp, 'glossary.json');
  if (real) { const f = 'assist-ask'; fs.writeFileSync(path.join(tmp, 'lib', `${f}.js`), ts.transpileModule(fs.readFileSync(path.join(WEB, 'lib', `${f}.ts`), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText); }
  return { mod: require(path.join(tmp, 'lib', 'assist.js')), ask: real ? require(path.join(tmp, 'lib', 'assist-ask.js')) : null, verify: require(path.join(tmp, 'lib', 'assist-verify.js')), gloss: require(path.join(tmp, 'lib', 'assist-glossary.js')), models: require(path.join(tmp, 'lib', 'assist-models.js')), ollama: require(path.join(tmp, 'lib', 'ollama-http.js')), tmp };
}

/** 고정 예제를 assist 프로젝트 모양(tree/·index.json·meta.json)으로 */
function fixtureProjects(dir) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'nch-assist-fx-'));
  const ids = {};
  fs.readdirSync(dir).forEach((name, i) => {
    const id = `20270101-000000-${String(i).padStart(4, '0')}`;
    ids[name] = id;
    const files = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else {
          const rel = path.relative(path.join(dir, name), p).split(path.sep).join('/');
          const buf = fs.readFileSync(p);
          const dst = path.join(out, id, 'tree', ...rel.split('/'));
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.writeFileSync(dst, buf);
          const text = buf.toString('utf8');
          files.push({ path: rel, size: buf.length, lines: text.split('\n').length - (text.endsWith('\n') ? 1 : 0) });
        }
      }
    };
    walk(path.join(dir, name));
    files.sort((a, b) => a.path.localeCompare(b.path));
    fs.writeFileSync(path.join(out, id, 'index.json'), JSON.stringify({ files }));
    fs.writeFileSync(path.join(out, id, 'meta.json'), JSON.stringify({ id, name, status: 'ready' }));
  });
  return { out, ids };
}

/** 정정 메모 정답에서 답에 있어야 할 낱말 — 경로(/certs)·판 번호(1.8)·파일 이름·식별자 순, 최대 3개 */
function keyTokens(text) {
  const out = [];
  const push = (x) => { if (x && !out.includes(x) && out.length < 3) out.push(x); };
  for (const m of text.matchAll(/(?<![\w.])\/[\w\-/.]+/g)) push(m[0]);
  for (const m of text.matchAll(/\b\d+(?:\.\d+)+\b|\b\d{2,5}\b/g)) push(m[0]);
  for (const m of text.matchAll(/\b[A-Za-z_][\w]*\.(?:java|kt|ts|tsx|js|xml|yml|yaml|properties|gradle)\b/g)) push(m[0].replace(/\.[^.]+$/, ''));
  for (const m of text.matchAll(/\b[a-z]+[A-Z][A-Za-z0-9]*\b|\b[a-z_]{5,}\b/g)) push(m[0]);
  return out;
}

const VARIANTS = {
  current: null,
  // 1단계에서 쓰던 강한 안내(01-01 비교에서 답이 있어도 '확인할 수 없음'으로 몸 사림) — 비교용
  strict: { ASSIST_REMINDER: '(답할 때: 근거마다 `파일이름:줄` 을 꼭 적어. 주어진 줄에서 근거를 댈 수 없으면 추측해서 답하지 말고 [더 읽을 수 있는 파일]에서 골라 첫 줄에 [더 읽기: 파일] 만 써.)' },
};

async function realEval(args) {
  const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const model = arg('--model', 'qwen2.5-coder:7b');
  const variants = arg('--variants', 'current').split(',').filter((v) => v in VARIANTS);
  const modelList = arg('--models', '').split(',').filter(Boolean);
  // --models 면 안내는 current 로 고정하고 모델마다, 아니면 안내 변형마다
  const runsList = modelList.length ? modelList.map((mm) => ({ key: mm, model: mm, variant: 'current' })) : variants.map((v) => ({ key: v, model, variant: v }));
  const pi = args.indexOf('--project');
  let items = [], label, assistDir;
  if (pi >= 0) {
    const proj = path.resolve(args[pi + 1]);
    assistDir = path.dirname(proj); label = path.basename(proj);
    const id = label;
    const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(proj, f), 'utf8')); } catch { return []; } };
    for (const n of read('notes.json')) items.push({ id, q: n.q, keys: keyTokens(n.text), files: n.files, from: '정정', skip: n.q });
    for (const c of read('eval-cases.json')) if (!items.some((x) => x.q === c.q)) items.push({ id, q: c.q, keys: [], files: c.expect, from: '더 읽기' });
  } else {
    const spec = JSON.parse(fs.readFileSync(path.join(__dirname, 'assist', 'cases.json'), 'utf8'));
    const fx = fixtureProjects(path.join(__dirname, 'assist', 'fixtures'));
    assistDir = fx.out; label = 'fixtures';
    items = spec.real.map((c) => ({ id: fx.ids[c.fixture], q: c.q, keys: c.keys, files: c.files ?? [], from: c.fixture }));
  }
  if (!items.length) { console.log('재평가할 질문이 없습니다 — 정정 메모(✎ 정답 알려 주기)나 더 읽기로 답을 얻은 질문이 쌓이면 생깁니다.'); return 0; }
  const { mod, ask, models: M } = load(assistDir, true);
  const results = {};
  for (const run of runsList) {
    const v = run.variant, model = run.model;
    const orig = {};
    for (const [k, val] of Object.entries(VARIANTS[v] ?? {})) { orig[k] = mod[k]; mod[k] = val; }
    console.log(`\n■ 재평가 [${run.key}] ${label} — ${model}, 질문 ${items.length}개`);
    const rows = [];
    for (const it of items) {
      const t0 = Date.now();
      let r, err = '';
      try {
        r = await ask.runAsk({ id: it.id, name: label, question: it.q, chosen: [], auto: true, size: 'small', model, verify: true, history: [], markLearned: false, skipNote: (q) => q === it.skip });
      } catch (e) { err = String(e.message || e); }
      const sec = Math.round((Date.now() - t0) / 1000);
      const used = r ? r.used.map((u) => u.path) : [];
      const fileHit = it.files.length ? it.files.some((f) => used.includes(f)) : null;
      const low = (r?.answer ?? '').toLowerCase();
      const answerHit = it.keys.length ? it.keys.some((k) => low.includes(k.toLowerCase())) : null;
      const row = { q: it.q, type: M.classify(it.q), model, from: it.from, sec, fileHit, answerHit, verified: r?.verified ?? null, retried: r?.retried.length ?? 0, answer: (r?.answer ?? '').slice(0, 300), error: err || undefined };
      rows.push(row);
      const m = (x) => (x === null ? '－' : x ? '✓' : '✗');
      console.log(`  파일${m(fileHit)} 답${m(answerHit)} 인용${m(row.verified)} 더읽기${row.retried} ${String(sec).padStart(4)}s  ${it.q}${err ? `  ⚠️ ${err.slice(0, 80)}` : ''}\n      → ${row.answer.replace(/\s+/g, ' ').slice(0, 120)}`);
    }
    const rate = (k) => { const xs = rows.filter((r) => r[k] !== null && r[k] !== undefined); return xs.length ? Math.round((xs.filter((r) => r[k]).length / xs.length) * 100) : null; };
    const sum = { fileHit: rate('fileHit'), answerHit: rate('answerHit'), verified: rate('verified'), avgSec: Math.round(rows.reduce((a, r) => a + r.sec, 0) / rows.length), retried: rows.reduce((a, r) => a + r.retried, 0) };
    console.log(`  요약: 파일 ${sum.fileHit ?? '－'}% · 답 ${sum.answerHit ?? '－'}% · 인용 확인 ${sum.verified ?? '－'}% · 평균 ${sum.avgSec}초 · 더 읽기 ${sum.retried}번`);
    results[run.key] = { sum, rows };
    Object.assign(mod, orig);
  }
  // 저장·기준 비교
  const resDir = path.join(__dirname, 'results');
  fs.mkdirSync(resDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outJson = { at: new Date().toISOString(), label, model: modelList.length ? modelList.join(',') : model, results };
  const file = arg('--json', path.join(resDir, `assist-real-${label}-${stamp}.json`));
  fs.writeFileSync(file, JSON.stringify(outJson, null, 1));
  const base = path.join(resDir, `baseline-assist-real-${label}.json`);
  if (fs.existsSync(base) && results.current) {
    const b = JSON.parse(fs.readFileSync(base, 'utf8')).results.current;
    const worse = results.current.rows.filter((r) => { const o = b.rows.find((x) => x.q === r.q); return o && ((o.answerHit && r.answerHit === false) || (o.fileHit && r.fileHit === false)); });
    console.log(`\n■ 기준(${path.basename(base)}) 대비: 답 ${b.sum.answerHit ?? '－'}% → ${results.current.sum.answerHit ?? '－'}% · 파일 ${b.sum.fileHit ?? '－'}% → ${results.current.sum.fileHit ?? '－'}% · 평균 ${b.sum.avgSec}초 → ${results.current.sum.avgSec}초`);
    for (const w of worse) console.log(`  ⚠️ 나빠짐: ${w.q}`);
  }
  if (args.includes('--save-baseline')) { fs.copyFileSync(file, base); console.log(`기준으로 저장: ${path.basename(base)}`); }
  console.log(`결과: ${path.relative(ROOT, file)}`);
  return 0;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--real')) return realEval(args);
  const pi = args.indexOf('--project');
  if (pi >= 0) {
    const proj = path.resolve(args[pi + 1]);
    const id = path.basename(proj);
    const cases = JSON.parse(fs.readFileSync(path.join(proj, 'eval-cases.json'), 'utf8'));
    const { mod } = load(path.dirname(proj));
    // 배우기(⑤) 전/후 — 배운 것을 빼고 고른 결과와, 배운 것까지 반영한 결과(기록은 바꾸지 않음)
    let hit = 0, hitL = 0;
    for (const c of cases) {
      const base = mod.assist.pick(id, c.q, [], 3, { learn: false, mark: false });
      const withL = mod.assist.pick(id, c.q, [], 3, { mark: false });
      const ok = c.expect.some((e) => base.includes(e)), okL = c.expect.some((e) => withL.includes(e));
      hit += ok ? 1 : 0; hitL += okL ? 1 : 0;
      console.log(`${ok ? '✓' : '✗'}→${okL ? '✓' : '✗'} ${c.q}  → ${withL.join(', ') || '(없음)'}${okL ? '' : `   (정답: ${c.expect.join(', ')})`}`);
    }
    const pct = (x) => (cases.length ? Math.round((x / cases.length) * 100) : 0);
    console.log(`\n${id}: 처음 고르기 ${hit}/${cases.length} (${pct(hit)}%) → 배운 것 반영 ${hitL}/${cases.length} (${pct(hitL)}%) · 배운 것 ${mod.assist.learned(id).length}개`);
    return 0;
  }
  const spec = JSON.parse(fs.readFileSync(path.join(__dirname, 'assist', 'cases.json'), 'utf8'));
  const { out, ids } = fixtureProjects(path.join(__dirname, 'assist', 'fixtures'));
  const { mod, verify, gloss } = load(out);
  let fail = 0, n = 0;
  console.log('■ 파일 고르기(3개) · 프로젝트 요약');
  for (const c of spec.pick) {
    const id = ids[c.fixture];
    const picks = mod.assist.pick(id, c.q, [], 3);
    const card = mod.assist.card(id).text;
    const okPick = !c.expect.length || c.expect.some((e) => picks.includes(e));
    const okCard = !c.card || new RegExp(c.card).test(card);
    const ok = okPick && okCard;
    n++; if (!ok) fail++;
    console.log(`${ok ? '✓' : '✗'} [${c.fixture}] ${c.q}  → ${picks.join(', ') || '(없음)'}${okPick ? '' : `   ✗ 고르기(정답: ${c.expect.join(' 또는 ')})`}${okCard ? '' : `   ✗ 요약에 /${c.card}/ 없음`}`);
  }
  console.log('\n■ 더 읽기 판정');
  for (const c of spec.more) {
    const id = ids[c.fixture];
    const all = mod.assist.files(id).map((f) => f.path);
    const cands = c.q ? mod.assist.candidates(id, c.q, c.already, 20) : [];
    const r = mod.moreRequest(c.answer, all, c.already, cands);
    const got = r ? r.files : [];
    // expectAny: 모른다고만 한 답 → 자동 후보 중에 정답이 있으면 맞음
    const ok = c.expectAny ? c.expectAny.some((e) => got.includes(e)) : JSON.stringify(got) === JSON.stringify(c.expect);
    n++; if (!ok) fail++;
    console.log(`${ok ? '✓' : '✗'} "${c.answer.slice(0, 50)}" → ${got.join(', ') || '(다시 묻지 않음)'}${ok ? '' : `   (기대: ${(c.expectAny || c.expect).join(', ') || '다시 묻지 않음'})`}`);
  }
  console.log('\n■ 실패에서 배우기(⑤) — 가르치기 전에는 못 고르던 파일을, 비슷한 질문에서 고르는지');
  for (const c of spec.learn ?? []) {
    const id = ids[c.fixture];
    const before = mod.assist.pick(id, c.q, [], 3, { mark: false });
    mod.assist.learn(id, c.teach.q, c.teach.files, c.teach.weight ?? 1, c.teach.weight === -1 ? 'down' : 'manual');
    // then: 이어서 반대쪽 근거(예: 👎 뒤에 더 읽기로 답을 얻음) — 마지막 근거를 따라야 함
    if (c.then) mod.assist.learn(id, c.then.q, c.then.files, c.then.weight ?? 1, c.then.weight === -1 ? 'down' : 'retry');
    const after = mod.assist.pick(id, c.q, [], 3, { mark: false });
    const okBefore = c.expectAfter ? !c.expectAfter.some((e) => before.includes(e)) : true;
    const ok = (c.expectAfter ? c.expectAfter.some((e) => after.includes(e)) : true) && (c.notAfter ? !c.notAfter.some((e) => after.includes(e)) : true);
    n++; if (!ok) fail++;
    console.log(`${ok ? '✓' : '✗'} [${c.fixture}] 가르침 "${c.teach.q}" ${c.teach.weight === -1 ? '✗' : '→'} ${c.teach.files.map((f) => f.split('/').pop()).join(', ')}  ·  질문 "${c.q}"\n     전: ${before.join(', ') || '(없음)'}${okBefore ? '' : ' (이미 고름 — 사례가 약함)'}\n     후: ${after.join(', ') || '(없음)'}`);
    mod.assist.forget(id, 'all');
  }
  console.log('\n■ 근거 인용 확인(지속 교정 A ②) — 옮겨 적은 줄이 실제로 있나');
  for (const c of spec.quotes ?? []) {
    const id = ids[c.fixture];
    const sources = [...c.files.map((f) => ({ path: f, text: mod.assist.readFile(id, f) ?? '' })), ...(c.card ? [{ path: '(프로젝트 요약)', text: mod.assist.card(id).text }] : [])];
    const r = verify.checkQuotes(c.out, sources);
    const ok = r.ok === c.ok;
    n++; if (!ok) fail++;
    console.log(`${ok ? '✓' : '✗'} ${c.ok ? '있음' : '없음'} 기대 — "${c.out.slice(0, 70)}"${c.note ? ` (${c.note})` : ''}${ok ? '' : `  → ${r.ok}`}`);
  }
  console.log('\n■ 확인된 사실(지속 교정 A ①) — 정정이 비슷한 질문에만 붙나, 근거 파일을 배우나');
  for (const c of spec.notes ?? []) {
    const id = ids[c.fixture];
    mod.assist.addNote(id, { q: c.teach.q, text: c.teach.text, by: 'eval' });
    const sim = mod.assist.matchNotes(id, c.similar, false).length, oth = mod.assist.matchNotes(id, c.other, false).length;
    const learnedFile = mod.assist.learned(id).some((e) => e.files.includes(c.learnFile) && e.weight > 0);
    const ok = sim > 0 && oth === 0 && learnedFile;
    n++; if (!ok) fail++;
    console.log(`${ok ? '✓' : '✗'} 정정 "${c.teach.text}" → 비슷한 질문 "${c.similar}" ${sim ? '붙음' : '안 붙음'} · 다른 질문 "${c.other}" ${oth ? '붙음(✗)' : '안 붙음'} · 근거 파일 배움 ${learnedFile ? '예' : '아니오'}`);
    mod.assist.removeNote(id, 'all'); mod.assist.forget(id, 'all');
  }
  console.log('\n■ 용어 자동 사전(지속 교정 B ③) — 확인된 근거에서 후보가 오르고, 승인하면 파일 고르기에 쓰이나');
  for (const c of spec.glossary ?? []) {
    const id = ids[c.fixture];
    const before = mod.assist.pick(id, c.q, [], 3, { mark: false, learn: false });
    mod.assist.addNote(id, { q: c.note.q, text: c.note.text, by: 'eval' });
    const cands = mod.assist.glossaryCandidates();
    const has = cands.some((x) => x.ko === c.expectCandidate[0] && x.en === c.expectCandidate[1]);
    gloss.decide(c.expectCandidate[0], c.expectCandidate[1], true, 'eval');
    const after = mod.assist.pick(id, c.q, [], 3, { mark: false, learn: false });
    const ok = has && c.expectAfter.some((e) => after.includes(e)) && !c.expectAfter.some((e) => before.includes(e));
    n++; if (!ok) fail++;
    console.log(`${ok ? '✓' : '✗'} 후보 ${c.expectCandidate.join(' → ')} ${has ? '올라옴' : '안 올라옴'} (후보 ${cands.length}개: ${cands.slice(0, 5).map((x) => x.ko + '→' + x.en).join(', ')})\n     "${c.q}" 전: ${before.join(', ') || '(없음)'}\n     승인 뒤(배운 것 없이): ${after.join(', ') || '(없음)'}`);
    gloss.undecide(c.expectCandidate[0], c.expectCandidate[1]); mod.assist.removeNote(id, 'all'); mod.assist.forget(id, 'all');
  }
  console.log('\n■ 모델 고르기(지속 교정 C ⑤) — 질문 종류 나누기·추천');
  const M = load(out).models;
  for (const c of spec.models?.classify ?? []) {
    const got = M.classify(c.q); const ok = got === c.type;
    n++; if (!ok) fail++;
    console.log(`${ok ? '✓' : '✗'} "${c.q}" → ${got}${ok ? '' : ` (기대 ${c.type})`}`);
  }
  for (const c of spec.models?.recommend ?? []) {
    const st = M.aggregate(c.samples.map(([type, model, ok, sec]) => ({ type, model, ok, sec, src: 'reeval' })));
    const r = M.recommend(st, c.type, c.installed, c.fallback);
    const ok = r.model === c.expect && (!c.reason || r.reason === c.reason);
    n++; if (!ok) fail++;
    console.log(`${ok ? '✓' : '✗'} ${c.name} → ${r.model} (${r.reason})${ok ? '' : ` (기대 ${c.expect}${c.reason ? ' ' + c.reason : ''})`}`);
  }
  console.log(`\n${n - fail}/${n} 통과${fail ? ` — ✗ ${fail}개` : ''}`);
  fs.rmSync(out, { recursive: true, force: true });
  return fail ? 1 : 0;
}

Promise.resolve(main()).then((c) => { process.exitCode = c; });
