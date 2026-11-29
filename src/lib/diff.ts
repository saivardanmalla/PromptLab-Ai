export interface DiffLine {
  type: 'unchanged' | 'added' | 'removed';
  leftLineNumber: number | null;
  rightLineNumber: number | null;
  leftText: string;
  rightText: string;
}

/**
 * Computes a clean LCS line-by-line diff suitable for side-by-side version comparison.
 */
export function computeSideBySideDiff(leftText: string, rightText: string): DiffLine[] {
  const leftLines = leftText.split('\n');
  const rightLines = rightText.split('\n');
  const m = leftLines.length;
  const n = rightLines.length;

  // LCS table
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (leftLines[i] === rightLines[j]) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let leftNum = 1;
  let rightNum = 1;

  while (i < m && j < n) {
    if (leftLines[i] === rightLines[j]) {
      result.push({
        type: 'unchanged',
        leftLineNumber: leftNum++,
        rightLineNumber: rightNum++,
        leftText: leftLines[i],
        rightText: rightLines[j],
      });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({
        type: 'removed',
        leftLineNumber: leftNum++,
        rightLineNumber: null,
        leftText: leftLines[i],
        rightText: '',
      });
      i++;
    } else {
      result.push({
        type: 'added',
        leftLineNumber: null,
        rightLineNumber: rightNum++,
        leftText: '',
        rightText: rightLines[j],
      });
      j++;
    }
  }

  while (i < m) {
    result.push({
      type: 'removed',
      leftLineNumber: leftNum++,
      rightLineNumber: null,
      leftText: leftLines[i],
      rightText: '',
    });
    i++;
  }

  while (j < n) {
    result.push({
      type: 'added',
      leftLineNumber: null,
      rightLineNumber: rightNum++,
      leftText: '',
      rightText: rightLines[j],
    });
    j++;
  }

  return result;
}
