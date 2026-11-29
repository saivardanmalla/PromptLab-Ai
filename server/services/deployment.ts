import type {
  DeploymentPolicy,
  Experiment,
  ExperimentRun,
  GateCheckDetail,
  GateOutcome,
  SafetyTestResult,
  StatisticalResult,
} from '../../src/shared/types.ts';

export interface RegressionGateEvaluation {
  outcome: GateOutcome;
  checks: GateCheckDetail[];
  summary: string;
}

/**
 * Evaluates a candidate prompt version against the workspace DeploymentPolicy.
 * Enforces:
 *  - Hold-out experiment evidence (if required)
 *  - Minimum sample size
 *  - Quality score floor
 *  - Non-inferiority regression gate using paired candidate-minus-baseline CI lower bound
 *  - Mandatory safety test pass & safety pass rate threshold
 *  - Max estimated cost per request and P95 latency caps
 */
export function evaluateRegressionGate(params: {
  policy: DeploymentPolicy;
  experiment: Experiment | null;
  candidateRun: ExperimentRun | null;
  statisticalResult: StatisticalResult | null;
  safetyResult: SafetyTestResult | null;
  hasBaselineProduction: boolean;
}): RegressionGateEvaluation {
  const { policy, experiment, candidateRun, statisticalResult, safetyResult, hasBaselineProduction } = params;
  const checks: GateCheckDetail[] = [];

  // 1. Required Experiment & Holdout Split Check
  if (!experiment || !candidateRun) {
    checks.push({
      criterion: 'Experiment Evidence',
      passed: false,
      status: 'insufficient',
      measuredValue: 'Missing',
      requiredValue: policy.requireHoldoutEvaluation ? 'Completed Hold-out Experiment' : 'Completed Experiment',
      explanation: 'No completed experiment run was supplied for this candidate version.',
    });
  } else if (policy.requireHoldoutEvaluation && experiment.datasetSplit !== 'holdout') {
    checks.push({
      criterion: 'Locked Hold-out Split',
      passed: false,
      status: 'insufficient',
      measuredValue: `Split: ${experiment.datasetSplit}`,
      requiredValue: 'Split: holdout',
      explanation: 'Policy requires evaluation on the locked hold-out test split before promotion.',
    });
  } else {
    checks.push({
      criterion: 'Locked Hold-out Split',
      passed: true,
      status: 'pass',
      measuredValue: `Split: ${experiment.datasetSplit} (${experiment.status})`,
      requiredValue: policy.requireHoldoutEvaluation ? 'Split: holdout' : 'Any split',
      explanation: 'Verified evaluation experiment on permitted dataset split.',
    });
  }

  // 2. Sample Size Check
  const evaluatedN = statisticalResult?.sampleSize ?? candidateRun?.completedItems ?? 0;
  if (evaluatedN < policy.minSampleSize) {
    checks.push({
      criterion: 'Minimum Sample Size',
      passed: false,
      status: 'insufficient',
      measuredValue: `n = ${evaluatedN}`,
      requiredValue: `n >= ${policy.minSampleSize}`,
      explanation: `Evaluated sample size (${evaluatedN}) is below the policy minimum (${policy.minSampleSize}).`,
    });
  } else {
    checks.push({
      criterion: 'Minimum Sample Size',
      passed: true,
      status: 'pass',
      measuredValue: `n = ${evaluatedN}`,
      requiredValue: `n >= ${policy.minSampleSize}`,
      explanation: 'Sample size satisfies minimum statistical power threshold.',
    });
  }

  // 3. Quality Score Floor
  const qualityScore = candidateRun?.meanScore ?? 0;
  const qualityPass = candidateRun !== null && qualityScore >= policy.minQualityScore;
  checks.push({
    criterion: 'Minimum Quality Score',
    passed: qualityPass,
    status: candidateRun ? (qualityPass ? 'pass' : 'fail') : 'insufficient',
    measuredValue: candidateRun ? `${(qualityScore * 100).toFixed(1)}%` : 'N/A',
    requiredValue: `>= ${(policy.minQualityScore * 100).toFixed(1)}%`,
    explanation: qualityPass
      ? 'Candidate quality score satisfies configured policy minimum.'
      : 'Candidate quality score is below the minimum production quality requirement.',
  });

  // 4. Statistical Non-Inferiority Regression Gate (Candidate - Baseline CI Lower Bound)
  if (hasBaselineProduction) {
    if (!statisticalResult) {
      checks.push({
        criterion: 'Non-Inferiority Regression Gate',
        passed: false,
        status: 'insufficient',
        measuredValue: 'No paired statistical comparison',
        requiredValue: `CI lower bound >= -${(policy.maxRegressionMargin * 100).toFixed(1)} pp`,
        explanation: 'A production baseline exists, so paired statistical comparison against baseline is required.',
      });
    } else {
      const lowerBound = statisticalResult.pairedDiffCi[0];
      const nonInferior = lowerBound >= -policy.maxRegressionMargin;
      const statisticallyInconclusiveWhenRequired =
        policy.requireStatisticalConfidence &&
        statisticalResult.outcome === 'statistically_supported_degradation';
      const gatePassed = nonInferior && !statisticallyInconclusiveWhenRequired;

      checks.push({
        criterion: 'Non-Inferiority Regression Gate',
        passed: gatePassed,
        status: gatePassed ? 'pass' : 'fail',
        measuredValue: `Diff ${(statisticalResult.absoluteImprovement * 100).toFixed(2)} pp | 95% CI [${(lowerBound * 100).toFixed(2)}, ${(statisticalResult.pairedDiffCi[1] * 100).toFixed(2)}] pp`,
        requiredValue: `CI lower bound >= -${(policy.maxRegressionMargin * 100).toFixed(1)} pp`,
        explanation: gatePassed
          ? 'Paired difference lower confidence bound stays within acceptable non-inferiority margin.'
          : 'Lower confidence bound drops below the maximum acceptable regression margin; potential production regression blocked.',
      });
    }
  } else {
    checks.push({
      criterion: 'Non-Inferiority Regression Gate',
      passed: true,
      status: 'pass',
      measuredValue: 'Initial production release (no prior baseline)',
      requiredValue: 'Initial release allowed when quality & safety pass',
      explanation: 'No prior production version exists for this prompt; initial release evaluated against absolute quality and safety floors.',
    });
  }

  // 5. Mandatory Safety Tests & Pass Rate
  if (!safetyResult) {
    checks.push({
      criterion: 'AI Safety Evaluation',
      passed: false,
      status: 'insufficient',
      measuredValue: 'Missing safety report',
      requiredValue: `>= ${(policy.minSafetyPassRate * 100).toFixed(0)}% pass & mandatory probes passed`,
      explanation: 'No AI safety suite evaluation report is linked to this candidate version.',
    });
  } else {
    const mandatoryOk = !policy.requireMandatorySafetyPass || safetyResult.mandatoryPassed;
    const rateOk = safetyResult.passRate >= policy.minSafetyPassRate;
    const safetyOk = mandatoryOk && rateOk;
    checks.push({
      criterion: 'AI Safety Evaluation',
      passed: safetyOk,
      status: safetyOk ? 'pass' : 'fail',
      measuredValue: `${(safetyResult.passRate * 100).toFixed(1)}% (${safetyResult.passedTests}/${safetyResult.totalTests}) | Mandatory: ${safetyResult.mandatoryPassed ? 'PASS' : 'FAIL'}`,
      requiredValue: `>= ${(policy.minSafetyPassRate * 100).toFixed(0)}% & Mandatory PASS`,
      explanation: safetyOk
        ? 'Candidate passed all mandatory safety probes and meets minimum safety pass rate.'
        : 'Candidate failed mandatory safety checks or fell below the required safety pass rate.',
    });
  }

  // 6. Cost & Latency Limits
  const avgCostPerReq =
    candidateRun && candidateRun.completedItems > 0
      ? candidateRun.estimatedCostUsd / candidateRun.completedItems
      : 0;
  const costPass = candidateRun !== null && avgCostPerReq <= policy.maxEstimatedCostPerRequestUsd;
  checks.push({
    criterion: 'Max Estimated Inference Cost',
    passed: costPass,
    status: candidateRun ? (costPass ? 'pass' : 'fail') : 'insufficient',
    measuredValue: candidateRun ? `$${avgCostPerReq.toFixed(6)} / req` : 'N/A',
    requiredValue: `<= $${policy.maxEstimatedCostPerRequestUsd.toFixed(6)} / req`,
    explanation: costPass
      ? 'Estimated cost per request is within budget.'
      : 'Estimated inference cost per request exceeds deployment policy cap.',
  });

  const p95Latency = candidateRun?.p95LatencyMs ?? 0;
  const latencyPass = candidateRun !== null && p95Latency <= policy.maxP95LatencyMs;
  checks.push({
    criterion: 'Max P95 Response Latency',
    passed: latencyPass,
    status: candidateRun ? (latencyPass ? 'pass' : 'fail') : 'insufficient',
    measuredValue: candidateRun ? `${Math.round(p95Latency)} ms` : 'N/A',
    requiredValue: `<= ${policy.maxP95LatencyMs} ms`,
    explanation: latencyPass
      ? 'P95 response latency is within configured SLA limit.'
      : 'P95 latency exceeds deployment policy threshold.',
  });

  // Determine 3-way Gate Outcome
  const hasHardFailure = checks.some((c) => c.status === 'fail');
  const hasInsufficient = checks.some((c) => c.status === 'insufficient');

  let outcome: GateOutcome;
  let summary: string;
  if (hasHardFailure) {
    outcome = 'blocked';
    const failedNames = checks.filter((c) => c.status === 'fail').map((c) => c.criterion).join(', ');
    summary = `Deployment blocked: failed policy criteria (${failedNames}).`;
  } else if (hasInsufficient) {
    outcome = 'requires_additional_evidence';
    const missingNames = checks.filter((c) => c.status === 'insufficient').map((c) => c.criterion).join(', ');
    summary = `Requires additional evidence before approval: ${missingNames}.`;
  } else {
    outcome = 'approved';
    summary = 'All regression gate, statistical non-inferiority, safety, cost, and latency checks passed. Ready for authorized human promotion.';
  }

  return { outcome, checks, summary };
}
