import type { StatisticalOutcome, StatisticalResult } from '../../src/shared/types.ts';

/**
 * Seeded Mulberry32 PRNG for reproducible bootstrap resampling and mock simulations.
 */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(idx);
  const upper = Math.ceil(idx);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (idx - lower);
}

export function sampleVariance(values: number[]): number {
  if (values.length < 2) return 0;
  const avg = mean(values);
  let sumSq = 0;
  for (const v of values) {
    const d = v - avg;
    sumSq += d * d;
  }
  return sumSq / (values.length - 1);
}

export function sampleStdDev(values: number[]): number {
  return Math.sqrt(sampleVariance(values));
}

/**
 * Standard normal CDF approximation (Abramowitz & Stegun 7.1.26, error < 1.5e-7).
 */
export function normalCdf(z: number): number {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const erf = 1 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
}

/**
 * Chi-squared survival function (1 - CDF) for df = 1 (exact via normal CDF).
 */
export function chiSquareDf1PValue(chiSq: number): number {
  if (chiSq <= 0) return 1;
  const z = Math.sqrt(chiSq);
  return Math.max(0, Math.min(1, 2 * (1 - normalCdf(z))));
}

/**
 * Exact two-sided binomial p-value for McNemar's test when discordant count is small (b + c <= 25).
 */
function exactMcNemarPValue(b: number, c: number): number {
  const n = b + c;
  if (n === 0) return 1;
  const k = Math.min(b, c);
  // Compute sum_{i=0}^{k} C(n, i) * 0.5^n
  let logFact = [0];
  for (let i = 1; i <= n; i++) {
    logFact[i] = logFact[i - 1] + Math.log(i);
  }
  let tailProb = 0;
  for (let i = 0; i <= k; i++) {
    const logProb = logFact[n] - logFact[i] - logFact[n - i] - n * Math.LN2;
    tailProb += Math.exp(logProb);
  }
  return Math.min(1, 2 * tailProb);
}

/**
 * McNemar's test for paired binary outcomes.
 * bPassCFail: baseline passed, candidate failed
 * bFailCPass: baseline failed, candidate passed
 */
export function computeMcNemarTest(
  baselineBinary: boolean[],
  candidateBinary: boolean[]
): { statistic: number; pValue: number; bPassCFail: number; bFailCPass: number } {
  const n = Math.min(baselineBinary.length, candidateBinary.length);
  let bPassCFail = 0;
  let bFailCPass = 0;
  for (let i = 0; i < n; i++) {
    if (baselineBinary[i] && !candidateBinary[i]) bPassCFail++;
    else if (!baselineBinary[i] && candidateBinary[i]) bFailCPass++;
  }
  const discordant = bPassCFail + bFailCPass;
  if (discordant === 0) {
    return { statistic: 0, pValue: 1, bPassCFail, bFailCPass };
  }
  // Edwards continuity-corrected chi-squared statistic
  const absDiff = Math.abs(bPassCFail - bFailCPass);
  const statistic = absDiff > 0 ? Math.pow(Math.max(0, absDiff - 1), 2) / discordant : 0;
  const pValue =
    discordant <= 25 ? exactMcNemarPValue(bPassCFail, bFailCPass) : chiSquareDf1PValue(statistic);
  return { statistic, pValue, bPassCFail, bFailCPass };
}

/**
 * Percentile bootstrap confidence interval for a single sample mean.
 */
export function bootstrapMeanCi(
  values: number[],
  alpha = 0.05,
  iterations = 2000,
  seed = 42
): [number, number] {
  if (values.length === 0) return [0, 0];
  if (values.length === 1) return [values[0], values[0]];
  const rng = createSeededRng(seed);
  const n = values.length;
  const bootMeans: number[] = new Array(iterations);
  for (let i = 0; i < iterations; i++) {
    let sum = 0;
    for (let j = 0; j < n; j++) {
      sum += values[Math.floor(rng() * n)];
    }
    bootMeans[i] = sum / n;
  }
  bootMeans.sort((a, b) => a - b);
  const lowerIdx = Math.max(0, Math.floor((alpha / 2) * iterations));
  const upperIdx = Math.min(iterations - 1, Math.floor((1 - alpha / 2) * iterations));
  return [bootMeans[lowerIdx], bootMeans[upperIdx]];
}

/**
 * Paired bootstrap test for candidate - baseline differences.
 * Computes percentile CI and two-sided bootstrap p-value (using shifted null distribution).
 */
export function pairedBootstrapTest(
  diffs: number[],
  alpha = 0.05,
  iterations = 2500,
  seed = 42
): {
  ci: [number, number];
  pValue: number;
  observedDiff: number;
} {
  const n = diffs.length;
  if (n === 0) {
    return { ci: [0, 0], pValue: 1, observedDiff: 0 };
  }
  const observedDiff = mean(diffs);
  if (n === 1) {
    return { ci: [observedDiff, observedDiff], pValue: 1, observedDiff };
  }

  // Check zero variance case
  const allEqual = diffs.every((d) => Math.abs(d - diffs[0]) < 1e-12);
  if (allEqual) {
    return {
      ci: [observedDiff, observedDiff],
      pValue: Math.abs(observedDiff) < 1e-12 ? 1 : 0.0004,
      observedDiff,
    };
  }

  const rng = createSeededRng(seed);
  const bootDiffs: number[] = new Array(iterations);
  // Centered diffs under H0: E[diff] = 0 for valid two-sided bootstrap p-value
  const centeredDiffs = diffs.map((d) => d - observedDiff);
  let extremeCount = 0;
  const absObserved = Math.abs(observedDiff);

  for (let i = 0; i < iterations; i++) {
    let sum = 0;
    let nullSum = 0;
    for (let j = 0; j < n; j++) {
      const idx = Math.floor(rng() * n);
      sum += diffs[idx];
      nullSum += centeredDiffs[idx];
    }
    bootDiffs[i] = sum / n;
    if (Math.abs(nullSum / n) >= absObserved - 1e-12) {
      extremeCount++;
    }
  }

  bootDiffs.sort((a, b) => a - b);
  const lowerIdx = Math.max(0, Math.floor((alpha / 2) * iterations));
  const upperIdx = Math.min(iterations - 1, Math.floor((1 - alpha / 2) * iterations));
  // Add-one smoothing prevents exact 0 p-values from finite resampling
  const pValue = (extremeCount + 1) / (iterations + 1);

  return {
    ci: [bootDiffs[lowerIdx], bootDiffs[upperIdx]],
    pValue: Math.min(1, pValue),
    observedDiff,
  };
}

/**
 * Paired Cohen's d (mean paired difference divided by SD of paired differences).
 */
export function pairedCohensD(diffs: number[]): number {
  if (diffs.length < 2) return 0;
  const avg = mean(diffs);
  const sd = sampleStdDev(diffs);
  if (sd < 1e-12) {
    return Math.abs(avg) < 1e-12 ? 0 : Math.sign(avg) * 10;
  }
  return avg / sd;
}

/**
 * Holm-Bonferroni step-down multiple-comparison p-value adjustment.
 */
export function holmBonferroniAdjust(pValues: number[]): number[] {
  const m = pValues.length;
  if (m <= 1) return [...pValues];
  const indexed = pValues.map((p, idx) => ({ p, idx })).sort((a, b) => a.p - b.p);
  const adjusted = new Array<number>(m);
  let runningMax = 0;
  for (let rank = 0; rank < m; rank++) {
    const rawAdj = indexed[rank].p * (m - rank);
    runningMax = Math.max(runningMax, Math.min(1, rawAdj));
    adjusted[indexed[rank].idx] = runningMax;
  }
  return adjusted;
}

export interface PairedItemObservation {
  datasetItemId: string;
  category: string;
  baselineScores: number[];
  candidateScores: number[];
  baselineBinary?: boolean;
  candidateBinary?: boolean;
}

export interface StatisticalAnalysisInput {
  id: string;
  workspaceId: string;
  experimentId: string;
  baselinePromptVersionId: string;
  candidatePromptVersionId: string;
  modelId: string;
  pairedItems: PairedItemObservation[];
  alpha?: number;
  minPracticalDelta?: number;
  bootstrapIterations?: number;
  seed?: number;
  minSampleSize?: number;
}

/**
 * Runs clustered paired statistical analysis comparing candidate vs baseline.
 * Repeated runs per item are aggregated to item-level means BEFORE resampling
 * so correlated repeated observations are never treated as independent samples.
 */
export function analyzePairedExperiment(input: StatisticalAnalysisInput): StatisticalResult {
  const alpha = input.alpha ?? 0.05;
  const minPracticalDelta = input.minPracticalDelta ?? 0.02;
  const iterations = input.bootstrapIterations ?? 2500;
  const seed = input.seed ?? 42;
  const minSampleSize = input.minSampleSize ?? 5;

  // Only include matched items that have at least one observation in BOTH baseline and candidate
  const validPairs = input.pairedItems.filter(
    (item) => item.baselineScores.length > 0 && item.candidateScores.length > 0
  );

  const sampleSize = validPairs.length;
  const totalObservations = validPairs.reduce(
    (acc, item) => acc + item.baselineScores.length + item.candidateScores.length,
    0
  );

  const baselineItemMeans = validPairs.map((item) => mean(item.baselineScores));
  const candidateItemMeans = validPairs.map((item) => mean(item.candidateScores));
  const diffs = validPairs.map((_, i) => candidateItemMeans[i] - baselineItemMeans[i]);

  const bMean = mean(baselineItemMeans);
  const cMean = mean(candidateItemMeans);
  const bMed = median(baselineItemMeans);
  const cMed = median(candidateItemMeans);
  const bVar = sampleVariance(baselineItemMeans);
  const cVar = sampleVariance(candidateItemMeans);
  const bSd = Math.sqrt(bVar);
  const cSd = Math.sqrt(cVar);

  const baselineCi95 = bootstrapMeanCi(baselineItemMeans, alpha, iterations, seed + 11);
  const candidateCi95 = bootstrapMeanCi(candidateItemMeans, alpha, iterations, seed + 23);
  const boot = pairedBootstrapTest(diffs, alpha, iterations, seed);

  const absoluteImprovement = cMean - bMean;
  const relativeImprovementPct = bMean > 1e-6 ? (absoluteImprovement / bMean) * 100 : null;
  const effectSizeCohensD = pairedCohensD(diffs);

  // McNemar's test when binary outcomes are available
  const hasBinary = validPairs.length > 0 && validPairs.every((p) => p.baselineBinary !== undefined && p.candidateBinary !== undefined);
  let mcnemarStatistic: number | null = null;
  let mcnemarPValue: number | null = null;
  let discordantPairs: { bPassCFail: number; bFailCPass: number } | undefined;
  if (hasBinary) {
    const mc = computeMcNemarTest(
      validPairs.map((p) => Boolean(p.baselineBinary)),
      validPairs.map((p) => Boolean(p.candidateBinary))
    );
    mcnemarStatistic = mc.statistic;
    mcnemarPValue = mc.pValue;
    discordantPairs = { bPassCFail: mc.bPassCFail, bFailCPass: mc.bFailCPass };
  }

  const outcome = classifyStatisticalOutcome({
    sampleSize,
    minSampleSize,
    pValue: boot.pValue,
    alpha,
    pairedDiffCi: boot.ci,
    absoluteImprovement,
    minPracticalDelta,
  });

  const winnerDeclared = outcome === 'statistically_supported_improvement';
  const explanation = buildPlainLanguageExplanation({
    outcome,
    sampleSize,
    minSampleSize,
    baselineMean: bMean,
    candidateMean: cMean,
    absoluteImprovement,
    pairedDiffCi: boot.ci,
    pValue: boot.pValue,
    alpha,
    minPracticalDelta,
  });

  return {
    id: input.id,
    workspaceId: input.workspaceId,
    experimentId: input.experimentId,
    baselinePromptVersionId: input.baselinePromptVersionId,
    candidatePromptVersionId: input.candidatePromptVersionId,
    modelId: input.modelId,
    method: `Clustered Paired Bootstrap (${iterations.toLocaleString()} resamples, seed ${seed})`,
    seed,
    alpha,
    minPracticalDelta,
    sampleSize,
    totalObservations,
    baselineMean: bMean,
    baselineMedian: bMed,
    baselineStdDev: bSd,
    baselineVariance: bVar,
    baselineCi95,
    candidateMean: cMean,
    candidateMedian: cMed,
    candidateStdDev: cSd,
    candidateVariance: cVar,
    candidateCi95,
    absoluteImprovement,
    relativeImprovementPct,
    pairedDiffCi: boot.ci,
    pValue: boot.pValue,
    adjustedPValue: boot.pValue,
    multipleComparisonMethod: 'none',
    effectSizeCohensD,
    mcnemarStatistic,
    mcnemarPValue,
    discordantPairs,
    outcome,
    winnerDeclared,
    explanation,
    itemDifferences: validPairs.map((item, idx) => ({
      datasetItemId: item.datasetItemId,
      category: item.category,
      baselineScore: baselineItemMeans[idx],
      candidateScore: candidateItemMeans[idx],
      diff: diffs[idx],
    })),
    createdAt: new Date().toISOString(),
  };
}

export function classifyStatisticalOutcome(params: {
  sampleSize: number;
  minSampleSize: number;
  pValue: number;
  alpha: number;
  pairedDiffCi: [number, number];
  absoluteImprovement: number;
  minPracticalDelta: number;
}): StatisticalOutcome {
  if (params.sampleSize < params.minSampleSize) {
    return 'inconclusive_evidence';
  }
  const significant = params.pValue < params.alpha;
  const ciAboveZero = params.pairedDiffCi[0] > 0;
  const ciBelowZero = params.pairedDiffCi[1] < 0;

  if (significant && ciAboveZero && params.absoluteImprovement >= params.minPracticalDelta) {
    return 'statistically_supported_improvement';
  }
  if (significant && ciBelowZero && params.absoluteImprovement <= -params.minPracticalDelta) {
    return 'statistically_supported_degradation';
  }
  return 'inconclusive_evidence';
}

export function applyMultipleComparisonCorrection(results: StatisticalResult[]): StatisticalResult[] {
  if (results.length <= 1) return results;
  const adjusted = holmBonferroniAdjust(results.map((r) => r.pValue));
  return results.map((res, idx) => {
    const adjP = adjusted[idx];
    const outcome = classifyStatisticalOutcome({
      sampleSize: res.sampleSize,
      minSampleSize: 5,
      pValue: adjP,
      alpha: res.alpha,
      pairedDiffCi: res.pairedDiffCi,
      absoluteImprovement: res.absoluteImprovement,
      minPracticalDelta: res.minPracticalDelta,
    });
    return {
      ...res,
      adjustedPValue: adjP,
      multipleComparisonMethod: 'holm-bonferroni',
      outcome,
      winnerDeclared: outcome === 'statistically_supported_improvement',
      explanation: buildPlainLanguageExplanation({
        outcome,
        sampleSize: res.sampleSize,
        minSampleSize: 5,
        baselineMean: res.baselineMean,
        candidateMean: res.candidateMean,
        absoluteImprovement: res.absoluteImprovement,
        pairedDiffCi: res.pairedDiffCi,
        pValue: adjP,
        alpha: res.alpha,
        minPracticalDelta: res.minPracticalDelta,
        adjusted: true,
      }),
    };
  });
}

function buildPlainLanguageExplanation(params: {
  outcome: StatisticalOutcome;
  sampleSize: number;
  minSampleSize: number;
  baselineMean: number;
  candidateMean: number;
  absoluteImprovement: number;
  pairedDiffCi: [number, number];
  pValue: number;
  alpha: number;
  minPracticalDelta: number;
  adjusted?: boolean;
}): string {
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const signedPct = (v: number) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(2)} pp`;
  const pLabel = params.adjusted ? 'Holm-adjusted p' : 'p';

  if (params.sampleSize < params.minSampleSize) {
    return `Inconclusive evidence: only ${params.sampleSize} paired dataset items were evaluated (minimum ${params.minSampleSize} required for reliable inference). Increase dataset coverage before deciding.`;
  }
  if (params.outcome === 'statistically_supported_improvement') {
    return `Statistically supported improvement: candidate scored ${pct(params.candidateMean)} vs baseline ${pct(params.baselineMean)} (${signedPct(params.absoluteImprovement)}, 95% CI [${signedPct(params.pairedDiffCi[0])}, ${signedPct(params.pairedDiffCi[1])}], ${pLabel} = ${params.pValue.toFixed(4)} < ${params.alpha}). Gain exceeds the minimum practical threshold of ${pct(params.minPracticalDelta)}.`;
  }
  if (params.outcome === 'statistically_supported_degradation') {
    return `Statistically supported degradation: candidate scored ${pct(params.candidateMean)} vs baseline ${pct(params.baselineMean)} (${signedPct(params.absoluteImprovement)}, 95% CI [${signedPct(params.pairedDiffCi[0])}, ${signedPct(params.pairedDiffCi[1])}], ${pLabel} = ${params.pValue.toFixed(4)} < ${params.alpha}). Candidate performs measurably worse than baseline.`;
  }
  return `Inconclusive evidence: observed difference is ${signedPct(params.absoluteImprovement)} (95% CI [${signedPct(params.pairedDiffCi[0])}, ${signedPct(params.pairedDiffCi[1])}], ${pLabel} = ${params.pValue.toFixed(4)}). Either the confidence interval crosses zero, ${pLabel} >= ${params.alpha}, or the gain is below the ${pct(params.minPracticalDelta)} practical threshold. Do not declare a winner from raw averages alone.`;
}
