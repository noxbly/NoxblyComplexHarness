// spa-test.js — SPA 동작 테스트 실행기 (2026-12-26 SPA 2단계)
// 사용: node spa-test.js <빌드된 index.html 또는 웹 페이지> <app.test.js> [--timeout 15] [--allow-net]
// 테스트 파일 형식 (사람이 확인한 정답 기준 — 모델은 읽기만 함):
//   test('할 일을 추가하면 목록에 보인다', async ({ page, assert }) => {
//     await page.getByPlaceholder('할 일').fill('우유 사기');
//     await page.getByRole('button', { name: '추가' }).click();
//     assert.equal(await page.locator('li').count(), 1, '목록에 1개가 있어야 함');
//   });
// 각 test 는 빌드된 앱을 새로 연 page(Playwright Page, 1360×860)로 시작. assert = node:assert/strict.
// 테스트 코드는 node 에서 돌므로: require·process·import·eval·Function·constructor 등이 있으면 실행 거부 + vm 안에서 test·page·assert 만 보이게.
// 앱 코드는 브라우저 안에서만 실행되고 file:·data: 밖 요청은 막음.
// 동기 무한 루프(while(true){})는 이 안의 시간 제한이 듣지 않음 — 하네스가 프로세스 전체 시간 제한으로 끊음
// 출력: 테스트마다 "✔ 이름" / "✘ 이름 — 이유", 마지막 줄 "SPA_TEST_RESULT {passed,failed,total,error?}". 종료 코드 0/1
const { chromium } = require('playwright');
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const args = process.argv.slice(2);
const ti = args.indexOf('--timeout');
const TIMEOUT = (ti >= 0 ? Number(args[ti + 1]) : 15) * 1000;
const ALLOW_NET = args.includes('--allow-net');
const [HTML, TESTS] = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--timeout');

const BANNED = /\b(require|process|import|eval|Function|constructor|globalThis|__proto__|prototype|child_process|module|exports|Buffer|setImmediate|WebAssembly)\b/;

function done(res) {
  console.log('SPA_TEST_RESULT ' + JSON.stringify(res));
  process.exit(res.failed === 0 && res.total > 0 && !res.error ? 0 : 1);
}

(async () => {
  if (!HTML || !TESTS || !fs.existsSync(HTML) || !fs.existsSync(TESTS)) return done({ passed: 0, failed: 0, total: 0, error: '빌드 결과나 테스트 파일이 없음' });
  const src = fs.readFileSync(TESTS, 'utf8');
  // 주석·문자열 안의 낱말은 허용하려고, 주석과 따옴표 문자열을 지운 뒤 검사
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').replace(/`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, '""');
  const bad = code.match(BANNED);
  if (bad) return done({ passed: 0, failed: 0, total: 0, error: `테스트 코드에 쓸 수 없는 낱말: ${bad[1]} (page·assert 만 쓰세요)` });
  // 문자열로 속성 이름을 만들어 위 검사를 피하는 것(obj['constr' + 'uctor'])을 막으려고 대괄호 접근은 숫자 첨자만 허용
  // (배열 리터럴 ['a', 'b'] 는 허용 — 앞에 이름·) ·] 가 붙은 것만 속성 접근으로 봄)
  const access = /(?<![\w$])(?!(?:of|in|return|typeof|case|yield|await|new|else|do)\b)[A-Za-z_$][\w$]*\s*\[\s*[^\d\]\s]|[)\]]\s*\[\s*[^\d\]\s]/;
  if (access.test(code)) return done({ passed: 0, failed: 0, total: 0, error: '테스트 코드의 대괄호 접근은 숫자 첨자(lines[0])만 쓸 수 있음 — .nth(i)·변수 대신 숫자를 쓰세요' });
  const tests = [];
  const ctx = vm.createContext({ test: (name, fn) => tests.push({ name: String(name), fn }), console: { log() {} } });
  try {
    vm.runInContext(src, ctx, { filename: 'app.test.js', timeout: 2000 });
  } catch (e) {
    return done({ passed: 0, failed: 0, total: 0, error: `테스트 파일을 읽지 못함: ${e.message}` });
  }
  if (!tests.length) return done({ passed: 0, failed: 0, total: 0, error: "test('이름', async ({ page, assert }) => { … }) 가 하나도 없음" });

  const url = 'file://' + path.resolve(HTML);
  const browser = await chromium.launch();
  let passed = 0, failed = 0;
  try {
    for (const t of tests) {
      const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
      page.setDefaultTimeout(5000);
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      // SPA 는 한 파일로 합쳐져 외부 요청이 필요 없음 → 막음. 웹 페이지(--allow-net)는 CDN 을 쓸 수 있어 verify.js 와 같이 허용 (12-26)
      if (!ALLOW_NET) await page.route('**/*', (r) => (/^(file|data):/.test(r.request().url()) ? r.continue() : r.abort()));
      try {
        await page.goto(url);
        await page.waitForTimeout(300);
        await Promise.race([
          t.fn({ page, assert }),
          new Promise((_, rej) => setTimeout(() => rej(new Error(`시간 초과 (${TIMEOUT / 1000}초)`)), TIMEOUT)),
        ]);
        if (errs.length) throw new Error(`앱 JS 오류: ${errs[0]}`);
        passed++;
        console.log(`✔ ${t.name}`);
      } catch (e) {
        failed++;
        // Playwright 오류는 길어서 첫 줄 + 찾던 요소(locator) 줄만
        const lines = String(e.message || e).replace(/\u001b\[[\d;]*m/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
        const why = [lines[0], ...lines.filter((l) => /waiting for|locator\(|getBy/.test(l)).slice(0, 2)].join(' | ');
        console.log(`✘ ${t.name} — ${why.slice(0, 400)}`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  done({ passed, failed, total: tests.length });
})().catch((e) => done({ passed: 0, failed: 0, total: 0, error: e.message }));
