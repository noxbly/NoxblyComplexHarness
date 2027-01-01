/** 줄 단위 비교: 공통 앞뒤를 잘라 낸 뒤 나머지를 LCS 로 비교 (외부 라이브러리 없이) */
export type DiffOp = { t: ' ' | '+' | '-'; a?: number; b?: number; s: string };
export type DiffRow = DiffOp | { t: '…'; n: number };

const MAX_CELLS = 16_000_000; // 남은 구간 줄 수 곱이 이보다 크면 비교하지 않음 (브라우저 메모리 보호)

export function diffLines(aText: string, bText: string): { ops: DiffOp[]; tooBig: boolean; added: number; removed: number } {
  const A = aText.replace(/\r\n/g, '\n').split('\n');
  const B = bText.replace(/\r\n/g, '\n').split('\n');
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const a = A.slice(pre, A.length - suf);
  const b = B.slice(pre, B.length - suf);
  const n = a.length, m = b.length;
  if (n * m > MAX_CELLS) return { ops: [], tooBig: true, added: 0, removed: 0 };

  // dp[i][j] = a[i..], b[j..] 의 LCS 길이 (1차원 배열, 행 우선)
  const W = m + 1;
  const dp = new Uint32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i * W + j] = a[i] === b[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);

  const ops: DiffOp[] = [];
  for (let k = 0; k < pre; k++) ops.push({ t: ' ', a: k + 1, b: k + 1, s: A[k] });
  let i = 0, j = 0, added = 0, removed = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { ops.push({ t: ' ', a: pre + i + 1, b: pre + j + 1, s: a[i] }); i++; j++; }
    else if (j < m && (i >= n || dp[i * W + j + 1] >= dp[(i + 1) * W + j])) { ops.push({ t: '+', b: pre + j + 1, s: b[j] }); j++; added++; }
    else { ops.push({ t: '-', a: pre + i + 1, s: a[i] }); i++; removed++; }
  }
  for (let k = 0; k < suf; k++) ops.push({ t: ' ', a: A.length - suf + k + 1, b: B.length - suf + k + 1, s: A[A.length - suf + k] });
  return { ops, tooBig: false, added, removed };
}

/** 바뀐 곳 주변 context 줄만 남기고 나머지는 '…n줄' 로 접기 */
export function foldContext(ops: DiffOp[], context = 3): DiffRow[] {
  const keep = new Uint8Array(ops.length);
  ops.forEach((o, k) => {
    if (o.t !== ' ') for (let d = Math.max(0, k - context); d <= Math.min(ops.length - 1, k + context); d++) keep[d] = 1;
  });
  const rows: DiffRow[] = [];
  let skipped = 0;
  ops.forEach((o, k) => {
    if (keep[k]) {
      if (skipped) rows.push({ t: '…', n: skipped });
      skipped = 0;
      rows.push(o);
    } else skipped++;
  });
  if (skipped) rows.push({ t: '…', n: skipped });
  return rows;
}
