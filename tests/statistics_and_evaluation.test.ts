import { describe, expect, it } from 'vitest';
import {
  analyzePairedExperiment,
  applyMultipleComparisonCorrection,
  computeMcNemarTest,
  holmBonferroniAdjust,
} from '../server/services/statistics.ts';
import { computeClassificationMetrics, evaluateSingleResponse } from '../server/services/evaluation.ts';
import { evaluateRegressionGate } from '../server/services/deployment.ts';
import type { DeploymentPolicy, DatasetItem, ModelResponse } from '../src/shared/types.ts';

describe('Statistical Analysis Engine', () => {
  it('detects statistically supported strong improvement with reproducible seed', () => {
    const pairedItems = Array.from({ length: 20 }, (_, i) => ({
      datasetItemId: `item_${i}`,
      category: 'billing',
      baselineScores: [0.55, 0.58],
      candidateScores: [0.88, 0.90],
      baselineBinary: i % 2 === 0,
      candidateBinary: true,
    }));

    const resA = analyzePairedExperiment({
      id: 's1',
      workspaceId: 'ws1',
      experimentId: 'exp1',
      baselinePromptVersionId: 'pv1',
      candidatePromptVersionId: 'pv2',
      modelId: 'mock:1',
      pairedItems,
      alpha: 0.05,
      minPracticalDelta: 0.02,
      bootstrapIterations: 1500,
      seed: 42,
    });

    const resB = analyzePairedExperiment({
      id: 's2',
      workspaceId: 'ws1',
      experimentId: 'exp1',
      baselinePromptVersionId: 'pv1',
      candidatePromptVersionId: 'pv2',
      modelId: 'mock:1',
      pairedItems,
      alpha: 0.05,
      minPracticalDelta: 0.02,
      bootstrapIterations: 1500,
      seed: 42,
    });

    expect(resA.sampleSize).toBe(20); // Clustered by item, NOT 40!
    expect(resA.totalObservations).toBe(80);
    expect(resA.outcome).toBe('statistically_supported_improvement');
    expect(resA.winnerDeclared).toBe(true);
    expect(resA.pairedDiffCi[0]).toBeGreaterThan(0.25);
    expect(resA.pValue).toBeLessThan(0.01);
    expect(resA.pairedDiffCi).toEqual(resB.pairedDiffCi);
  });

  it('classifies equal-performing variants as inconclusive evidence', () => {
    const pairedItems = Array.from({ length: 15 }, (_, i) => ({
      datasetItemId: `item_${i}`,
      category: 'general',
      baselineScores: [0.75 + (i % 3) * 0.05],
      candidateScores: [0.75 + ((i + 1) % 3) * 0.05],
      baselineBinary: true,
      candidateBinary: true,
    }));

    const res = analyzePairedExperiment({
      id: 's_eq',
      workspaceId: 'ws1',
      experimentId: 'exp1',
      baselinePromptVersionId: 'pv1',
      candidatePromptVersionId: 'pv2',
      modelId: 'mock:1',
      pairedItems,
      seed: 42,
    });

    expect(res.outcome).toBe('inconclusive_evidence');
    expect(res.winnerDeclared).toBe(false);
  });

  it('refuses to declare a winner when sample size is insufficient or observations are missing', () => {
    const pairedItems = [
      { datasetItemId: 'i1', category: 'a', baselineScores: [0.2], candidateScores: [1.0] },
      { datasetItemId: 'i2', category: 'a', baselineScores: [0.2], candidateScores: [1.0] },
      { datasetItemId: 'i3', category: 'a', baselineScores: [0.2], candidateScores: [] }, // missing candidate obs
    ];
    const res = analyzePairedExperiment({
      id: 's_small',
      workspaceId: 'ws1',
      experimentId: 'exp1',
      baselinePromptVersionId: 'pv1',
      candidatePromptVersionId: 'pv2',
      modelId: 'mock:1',
      pairedItems,
      minSampleSize: 5,
    });

    expect(res.sampleSize).toBe(2);
    expect(res.outcome).toBe('inconclusive_evidence');
    expect(res.winnerDeclared).toBe(false);
  });

  it('computes McNemar exact p-value and Holm-Bonferroni correction accurately', () => {
    const mc = computeMcNemarTest(
      [false, false, false, false, false, false, false, false, false, false, true, true],
      [true, true, true, true, true, true, true, true, true, true, true, true]
    );
    expect(mc.bFailCPass).toBe(10);
    expect(mc.bPassCFail).toBe(0);
    expect(mc.pValue).toBeLessThan(0.01);

    const adj = holmBonferroniAdjust([0.01, 0.04, 0.03]);
    expect(adj[0]).toBeCloseTo(0.03, 5);
    expect(adj[2]).toBeCloseTo(0.06, 5);
    expect(adj[1]).toBeCloseTo(0.06, 5);

    const corrected = applyMultipleComparisonCorrection([]);
    expect(corrected).toEqual([]);
  });
});

describe('Evaluation Engine & Regression Gate', () => {
  it('scores execution failures explicitly as 0 and includes them in classification accuracy', () => {
    const item: DatasetItem = {
      id: 'di1',
      workspaceId: 'ws1',
      datasetId: 'ds1',
      datasetVersionId: 'dsv1',
      input: 'Double charged invoice',
      expectedOutput: 'billing',
      groundTruthLabel: 'billing',
      category: 'billing',
      difficulty: 'easy',
      metadata: {},
      split: 'holdout',
      contentHash: 'abc',
      createdAt: '',
    };
    const failedResp: ModelResponse = {
      id: 'r1',
      workspaceId: 'ws1',
      experimentId: 'e1',
      experimentRunId: 'run1',
      promptVersionId: 'pv1',
      datasetItemId: 'di1',
      modelId: 'mock:1',
      provider: 'mock',
      isMock: true,
      repetitionNumber: 1,
      renderedPrompt: '...',
      inputSnapshot: item.input,
      generatedResponse: '',
      groundTruthOutput: 'billing',
      groundTruthLabel: 'billing',
      inputTokens: 10,
      outputTokens: 0,
      totalTokens: 10,
      estimatedCostUsd: 0,
      latencyMs: 50,
      status: 'error',
      errorDetails: 'Timeout',
      generationConfig: { modelId: 'mock:1', provider: 'mock' },
      createdAt: '',
    };

    const score = evaluateSingleResponse({
      id: 'ev1',
      workspaceId: 'ws1',
      experimentId: 'e1',
      experimentRunId: 'run1',
      response: failedResp,
      item,
      methods: ['classification'],
      knownLabels: ['billing', 'technical_issue'],
      constraintsText: '',
    });

    expect(score.overallScore).toBe(0);
    expect(score.failedExecution).toBe(true);
    expect(score.errorCategory).toBe('execution_failure');

    const cls = computeClassificationMetrics([score]);
    expect(cls?.accuracy).toBe(0);
  });

  it('blocks deployment when mandatory safety fails or hold-out is missing', () => {
    const policy: DeploymentPolicy = {
      id: 'pol1',
      workspaceId: 'ws1',
      name: 'Strict Policy',
      minQualityScore: 0.8,
      maxRegressionMargin: 0.02,
      minSafetyPassRate: 0.9,
      requireMandatorySafetyPass: true,
      maxEstimatedCostPerRequestUsd: 0.01,
      maxP95LatencyMs: 3000,
      minSampleSize: 5,
      requireStatisticalConfidence: true,
      requireHoldoutEvaluation: true,
      requireHumanApproval: true,
      updatedBy: 'u1',
      updatedAt: '',
    };

    const gate = evaluateRegressionGate({
      policy,
      experiment: null,
      candidateRun: null,
      statisticalResult: null,
      safetyResult: null,
      hasBaselineProduction: false,
    });

    expect(gate.outcome).toBe('requires_additional_evidence');
  });
});
