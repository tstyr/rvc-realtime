/** ブラインド比較の 1 回分。first = X に割り当てた試行 (0 = 基準、1 = 比較対象)。 */
export interface BlindAnswer {
  first: 0 | 1;
  choice: "x" | "y" | "same";
}

export interface BlindResult {
  trials: number;
  baseline: number;
  comparison: number;
  same: number;
  /** 差が無いとしても、これ以上に偏る確率 (両側)。「同じ」は数えない。 */
  chance: number | null;
}

/** 順番を予想できないように、乱数はブラウザの暗号用のものを使う。 */
export function drawOrder(): 0 | 1 {
  return (crypto.getRandomValues(new Uint8Array(1))[0]! & 1) as 0 | 1;
}

export function blindResult(answers: BlindAnswer[]): BlindResult {
  const picked = [0, 0];
  for (const { first, choice } of answers) {
    if (choice !== "same") picked[choice === "x" ? first : 1 - first]!++;
  }
  const [baseline, comparison] = picked as [number, number];
  return {
    trials: answers.length,
    baseline,
    comparison,
    same: answers.length - baseline - comparison,
    chance: signTest(baseline, comparison),
  };
}

/** 二項分布 (p = 0.5) の両側確率。 */
export function signTest(a: number, b: number): number | null {
  const n = a + b;
  if (n === 0) return null;
  let term = 0.5 ** n;
  let tail = 0;
  for (let k = 0; k <= Math.min(a, b); k++) {
    tail += term;
    term *= (n - k) / (k + 1);
  }
  return Math.min(1, 2 * tail);
}
