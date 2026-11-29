import type {
  Experiment,
  ExperimentRun,
  ModelResponse,
  StatisticalResult,
} from '../../src/shared/types.ts';
import { createNotification, generateId, getDb, persistDb } from '../db/store.ts';
import {
  computeClassificationMetrics,
  evaluateSingleResponse,
  vectorCosineSimilarity,
} from './evaluation.ts';
import { runBlindPairwiseJudge } from './judge.ts';
import { executeLlm, generateEmbeddingVector } from './llm.ts';
import { renderPromptTemplate } from './optimizer.ts';
import {
  analyzePairedExperiment,
  applyMultipleComparisonCorrection,
  mean,
  median,
  percentile,
} from './statistics.ts';

// Track active cancellation flags in memory for running experiments
const cancelledExperiments = new Set<string>();

export function requestExperimentCancellation(experimentId: string): void {
  cancelledExperiments.add(experimentId);
  const db = getDb();
  const exp = db.experiments.find((e) => e.id === experimentId);
  if (exp && (exp.status === 'running' || exp.status === 'queued')) {
    exp.status = 'cancelled';
    exp.updatedAt = new Date().toISOString();
    persistDb();
  }
}

/**
 * Runs a bounded-concurrency experiment across baseline + candidate prompt versions and selected models.
 * Supports resumability (skips already-completed idempotent keys: runId + datasetItemId + repetitionNumber).
 */
export async function executeExperiment(experimentId: string): Promise<void> {
  const db = getDb();
  const exp = db.experiments.find((e) => e.id === experimentId);
  if (!exp) return;

  cancelledExperiments.delete(experimentId);
  const now = new Date().toISOString();
  exp.status = 'running';
  exp.startedAt = exp.startedAt ?? now;
  exp.updatedAt = now;
  persistDb();

  try {
    const items = db.dataset_items.filter(
      (i) =>
        i.workspaceId === exp.workspaceId &&
        i.datasetVersionId === exp.datasetVersionId &&
        i.split === exp.datasetSplit
    );

    if (items.length === 0) {
      exp.status = 'failed';
      exp.updatedAt = new Date().toISOString();
      persistDb();
      return;
    }

    const knownLabels = Array.from(
      new Set(
        db.dataset_items
          .filter((i) => i.datasetVersionId === exp.datasetVersionId && i.groundTruthLabel)
          .map((i) => i.groundTruthLabel!)
      )
    );

    const allPromptVersionIds = Array.from(
      new Set([exp.baselinePromptVersionId, ...exp.candidatePromptVersionIds])
    );

    const rubric = exp.rubricId
      ? db.evaluation_rubrics.find((r) => r.id === exp.rubricId && r.workspaceId === exp.workspaceId) ?? null
      : null;

    if (rubric && !rubric.locked) {
      rubric.locked = true;
    }

    const settings = db.application_settings.find((s) => s.workspaceId === exp.workspaceId);

    // Ensure ExperimentRun records exist (idempotent for resume)
    const runs: ExperimentRun[] = [];
    for (const modelId of exp.modelIds) {
      const modelEntry = db.model_configurations.find(
        (m) => m.workspaceId === exp.workspaceId && m.modelId === modelId
      );
      for (const pvId of allPromptVersionIds) {
        let run = db.experiment_runs.find(
          (r) =>
            r.experimentId === exp.id &&
            r.promptVersionId === pvId &&
            r.modelId === modelId
        );
        if (!run) {
          run = {
            id: generateId('run'),
            workspaceId: exp.workspaceId,
            experimentId: exp.id,
            promptVersionId: pvId,
            modelId,
            isBaseline: pvId === exp.baselinePromptVersionId,
            status: 'running',
            totalItems: items.length * exp.repetitions,
            completedItems: 0,
            failedItems: 0,
            meanScore: 0,
            accuracy: null,
            macroF1: null,
            microF1: null,
            weightedF1: null,
            totalInputTokens: 0,
            totalOutputTokens: 0,
            totalTokens: 0,
            estimatedCostUsd: 0,
            avgLatencyMs: 0,
            medianLatencyMs: 0,
            p95LatencyMs: 0,
            isMock: modelEntry?.isMock ?? modelId.startsWith('mock:'),
            createdAt: new Date().toISOString(),
            completedAt: null,
          };
          db.experiment_runs.push(run);
        } else {
          run.status = 'running';
        }
        runs.push(run);
      }
    }
    persistDb();

    // Build flat task queue respecting maxRequestCount budget
    interface ExecTask {
      run: ExperimentRun;
      promptVersionId: string;
      modelId: string;
      item: (typeof items)[number];
      repetitionNumber: number;
    }

    const tasks: ExecTask[] = [];
    for (const run of runs) {
      for (const item of items) {
        for (let rep = 1; rep <= exp.repetitions; rep++) {
          // Idempotency check: skip if response already recorded for this tuple
          const alreadyDone = db.model_responses.some(
            (r) =>
              r.experimentRunId === run.id &&
              r.datasetItemId === item.id &&
              r.repetitionNumber === rep
          );
          if (!alreadyDone) {
            tasks.push({
              run,
              promptVersionId: run.promptVersionId,
              modelId: run.modelId,
              item,
              repetitionNumber: rep,
            });
          }
        }
      }
    }

    const boundedTasks = tasks.slice(0, Math.max(0, exp.maxRequestCount - exp.completedRequests));
    const concurrency = Math.max(1, Math.min(8, exp.maxConcurrency || 4));
    let cursor = 0;
    let budgetExceeded = false;

    const worker = async (): Promise<void> => {
      while (cursor < boundedTasks.length) {
        if (cancelledExperiments.has(exp.id) || budgetExceeded) break;
        if (exp.actualEstimatedCostUsd >= exp.maxEstimatedCostUsd && exp.maxEstimatedCostUsd > 0) {
          budgetExceeded = true;
          break;
        }
        const taskIdx = cursor++;
        const task = boundedTasks[taskIdx];
        const pv = db.prompt_versions.find((p) => p.id === task.promptVersionId);
        const modelEntry = db.model_configurations.find(
          (m) => m.workspaceId === exp.workspaceId && m.modelId === task.modelId
        );
        if (!pv || !modelEntry) continue;

        const mockProfile = modelEntry.mockConfigId
          ? db.mock_model_configurations.find((mc) => mc.id === modelEntry.mockConfigId)
          : undefined;

        const vars: Record<string, string> = {
          input: task.item.input,
          text: task.item.input,
          query: task.item.input,
          ticket: task.item.input,
          ...(task.item.variables ?? {}),
        };
        let renderedPrompt = renderPromptTemplate(pv.compiledContent, vars);
        if (!pv.compiledContent.includes('{{')) {
          renderedPrompt = `${pv.compiledContent}\n\nInput:\n${task.item.input}`;
        }

        const llmRes = await executeLlm({
          prompt: renderedPrompt,
          config: {
            ...pv.modelConfig,
            modelId: modelEntry.modelId,
            provider: modelEntry.isMock ? 'mock' : 'gemini',
            temperature: exp.temperature ?? pv.modelConfig.temperature,
            maxOutputTokens: exp.maxOutputTokens ?? pv.modelConfig.maxOutputTokens,
            thinkingLevel: exp.thinkingLevel ?? pv.modelConfig.thinkingLevel,
            seed: exp.seed !== undefined ? exp.seed + task.repetitionNumber : pv.modelConfig.seed,
          },
          modelCatalogEntry: modelEntry,
          mockProfile,
          expectedHint: task.item.groundTruthLabel || task.item.expectedOutput,
          knownLabels,
          requestSeedOffset: task.repetitionNumber * 31 + taskIdx * 7,
        });

        const modelResp: ModelResponse = {
          id: generateId('res'),
          workspaceId: exp.workspaceId,
          experimentId: exp.id,
          experimentRunId: task.run.id,
          promptVersionId: pv.id,
          datasetItemId: task.item.id,
          modelId: modelEntry.modelId,
          provider: llmRes.provider,
          isMock: llmRes.isMock,
          repetitionNumber: task.repetitionNumber,
          renderedPrompt,
          inputSnapshot: task.item.input,
          generatedResponse: llmRes.text,
          groundTruthOutput: task.item.expectedOutput,
          groundTruthLabel: task.item.groundTruthLabel,
          inputTokens: llmRes.inputTokens,
          outputTokens: llmRes.outputTokens,
          totalTokens: llmRes.totalTokens,
          estimatedCostUsd: llmRes.estimatedCostUsd,
          latencyMs: llmRes.latencyMs,
          status: llmRes.status,
          errorDetails: llmRes.errorDetails,
          generationConfig: {
            ...pv.modelConfig,
            modelId: modelEntry.modelId,
            provider: modelEntry.isMock ? 'mock' : 'gemini',
          },
          createdAt: new Date().toISOString(),
        };
        db.model_responses.push(modelResp);

        // Optional real Gemini embedding similarity when configured & non-mock
        let embSim: number | undefined;
        if (
          exp.evaluationMethods.includes('semantic_similarity') &&
          !llmRes.isMock &&
          llmRes.status === 'success' &&
          process.env.GEMINI_API_KEY
        ) {
          const [v1, v2] = await Promise.all([
            generateEmbeddingVector(llmRes.text),
            generateEmbeddingVector(task.item.expectedOutput),
          ]);
          if (v1 && v2) {
            embSim = vectorCosineSimilarity(v1, v2);
          }
        }

        const evalScore = evaluateSingleResponse({
          id: generateId('evs'),
          workspaceId: exp.workspaceId,
          experimentId: exp.id,
          experimentRunId: task.run.id,
          response: modelResp,
          item: task.item,
          methods: exp.evaluationMethods,
          knownLabels,
          constraintsText: pv.sections.constraints,
          jsonSchema: pv.modelConfig.jsonSchema,
          rubric,
          embeddingSimilarity: embSim,
        });
        db.evaluation_scores.push(evalScore);

        exp.completedRequests++;
        if (llmRes.status === 'error') exp.failedRequests++;
        exp.actualTokens += llmRes.totalTokens;
        exp.actualEstimatedCostUsd = Number(
          (exp.actualEstimatedCostUsd + llmRes.estimatedCostUsd).toFixed(8)
        );
        exp.updatedAt = new Date().toISOString();

        // Periodically flush progress to disk for resumability
        if (exp.completedRequests % 5 === 0) {
          persistDb();
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    // Aggregate per-run metrics
    const allLatencies: number[] = [];
    for (const run of runs) {
      const runResponses = db.model_responses.filter((r) => r.experimentRunId === run.id);
      const runScores = db.evaluation_scores.filter((s) => s.experimentRunId === run.id);
      const latencies = runResponses.map((r) => r.latencyMs);
      allLatencies.push(...latencies);

      run.completedItems = runResponses.length;
      run.failedItems = runResponses.filter((r) => r.status === 'error').length;
      run.meanScore = runScores.length > 0 ? mean(runScores.map((s) => s.overallScore)) : 0;
      run.totalInputTokens = runResponses.reduce((a, r) => a + r.inputTokens, 0);
      run.totalOutputTokens = runResponses.reduce((a, r) => a + r.outputTokens, 0);
      run.totalTokens = runResponses.reduce((a, r) => a + r.totalTokens, 0);
      run.estimatedCostUsd = Number(
        runResponses.reduce((a, r) => a + r.estimatedCostUsd, 0).toFixed(8)
      );
      run.avgLatencyMs = mean(latencies);
      run.medianLatencyMs = median(latencies);
      run.p95LatencyMs = percentile(latencies, 95);

      const cls = computeClassificationMetrics(runScores);
      if (cls) {
        run.accuracy = cls.accuracy;
        run.macroF1 = cls.macroF1;
        run.microF1 = cls.microF1;
        run.weightedF1 = cls.weightedF1;
      }

      run.status = cancelledExperiments.has(exp.id)
        ? 'cancelled'
        : run.completedItems < run.totalItems
          ? 'partially_completed'
          : 'completed';
      run.completedAt = new Date().toISOString();

      // Update latest evaluation score on parent Prompt
      const pv = db.prompt_versions.find((p) => p.id === run.promptVersionId);
      if (pv) {
        if (!pv.evaluationRefs.includes(exp.id)) {
          pv.evaluationRefs.push(exp.id);
        }
        const prompt = db.prompts.find((p) => p.id === pv.promptId);
        if (prompt && prompt.latestVersionId === pv.id) {
          prompt.latestEvaluationScore = run.meanScore;
          prompt.updatedAt = new Date().toISOString();
        }
      }
    }

    exp.averageLatencyMs = mean(allLatencies);

    // Run Clustered Paired Statistical Analysis for every candidate vs baseline per model
    // Remove previous statistical results for this experiment if re-run/resumed
    db.statistical_results = db.statistical_results.filter((sr) => sr.experimentId !== exp.id);
    const newStatResults: StatisticalResult[] = [];

    for (const modelId of exp.modelIds) {
      const baseRun = runs.find(
        (r) => r.modelId === modelId && r.promptVersionId === exp.baselinePromptVersionId
      );
      if (!baseRun) continue;
      const baseScores = db.evaluation_scores.filter((s) => s.experimentRunId === baseRun.id);

      for (const candPvId of exp.candidatePromptVersionIds) {
        if (candPvId === exp.baselinePromptVersionId) continue;
        const candRun = runs.find(
          (r) => r.modelId === modelId && r.promptVersionId === candPvId
        );
        if (!candRun) continue;
        const candScores = db.evaluation_scores.filter((s) => s.experimentRunId === candRun.id);

        const pairedItems = items.map((item) => {
          const bObs = baseScores.filter((s) => s.datasetItemId === item.id);
          const cObs = candScores.filter((s) => s.datasetItemId === item.id);
          return {
            datasetItemId: item.id,
            category: item.category,
            baselineScores: bObs.map((s) => s.overallScore),
            candidateScores: cObs.map((s) => s.overallScore),
            baselineBinary: bObs.length > 0 ? mean(bObs.map((s) => (s.passed ? 1 : 0))) >= 0.5 : undefined,
            candidateBinary: cObs.length > 0 ? mean(cObs.map((s) => (s.passed ? 1 : 0))) >= 0.5 : undefined,
          };
        });

        const stat = analyzePairedExperiment({
          id: generateId('stat'),
          workspaceId: exp.workspaceId,
          experimentId: exp.id,
          baselinePromptVersionId: exp.baselinePromptVersionId,
          candidatePromptVersionId: candPvId,
          modelId,
          pairedItems,
          alpha: settings?.defaultAlpha ?? 0.05,
          minPracticalDelta: settings?.defaultMinPracticalDelta ?? 0.02,
          bootstrapIterations: settings?.defaultBootstrapIterations ?? 2000,
          seed: exp.seed ?? settings?.defaultSeed ?? 42,
        });
        newStatResults.push(stat);
      }
    }

    const correctedStats = applyMultipleComparisonCorrection(newStatResults);
    db.statistical_results.push(...correctedStats);

    // Optional LLM-as-a-Judge pairwise blind evaluation (A-vs-B & B-vs-A order swapping)
    if (exp.useLlmJudge && exp.candidatePromptVersionIds.length > 0 && !cancelledExperiments.has(exp.id)) {
      const primaryModelId = exp.modelIds[0];
      const baseRun = runs.find(
        (r) => r.modelId === primaryModelId && r.promptVersionId === exp.baselinePromptVersionId
      );
      const candPvId = exp.candidatePromptVersionIds[0];
      const candRun = runs.find(
        (r) => r.modelId === primaryModelId && r.promptVersionId === candPvId
      );
      if (baseRun && candRun) {
        const judgeModel = exp.judgeModelId || 'gemini-4-hydrogen';
        const isMockJudge = judgeModel.startsWith('mock:') || !process.env.GEMINI_API_KEY;
        // Judge up to 10 paired items to keep execution responsive
        for (let i = 0; i < Math.min(10, items.length); i++) {
          const item = items[i];
          const bResp = db.model_responses.find(
            (r) => r.experimentRunId === baseRun.id && r.datasetItemId === item.id
          );
          const cResp = db.model_responses.find(
            (r) => r.experimentRunId === candRun.id && r.datasetItemId === item.id
          );
          if (!bResp || !cResp) continue;
          try {
            const jRes = await runBlindPairwiseJudge({
              id: generateId('jdg'),
              workspaceId: exp.workspaceId,
              experimentId: exp.id,
              datasetItemId: item.id,
              baselinePromptVersionId: exp.baselinePromptVersionId,
              candidatePromptVersionId: candPvId,
              inputPrompt: item.input,
              expectedOutput: item.expectedOutput,
              baselineResponse: bResp.generatedResponse,
              candidateResponse: cResp.generatedResponse,
              judgeModel: isMockJudge ? 'mock-judge-deterministic' : judgeModel,
              isMockJudge,
              rubric,
              seed: (exp.seed ?? 42) + i * 13,
            });
            db.judge_results.push(jRes);
          } catch (err) {
            console.error('LLM Judge step error:', err);
          }
        }
      }
    }

    if (cancelledExperiments.has(exp.id)) {
      exp.status = 'cancelled';
    } else if (budgetExceeded || exp.completedRequests < exp.plannedRequests) {
      exp.status = 'partially_completed';
    } else {
      exp.status = 'completed';
    }
    exp.completedAt = new Date().toISOString();
    exp.updatedAt = exp.completedAt;

    createNotification({
      workspaceId: exp.workspaceId,
      type: exp.status === 'completed' ? 'success' : 'warning',
      title: `Experiment ${exp.status.replace('_', ' ')}`,
      message: `"${exp.name}" finished (${exp.completedRequests}/${exp.plannedRequests} requests, ${exp.failedRequests} failed).`,
      relatedPage: 'evaluation-results',
    });

    persistDb();
  } catch (err) {
    console.error('Experiment execution failed:', err);
    exp.status = 'failed';
    exp.updatedAt = new Date().toISOString();
    createNotification({
      workspaceId: exp.workspaceId,
      type: 'error',
      title: 'Experiment failed',
      message: `"${exp.name}" failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
      relatedPage: 'experiment-history',
    });
    persistDb();
  }
}
