import React, { useEffect, useMemo, useState } from 'react';
import { Play, Square, RefreshCw, Scale, MessageSquarePlus } from 'lucide-react';
import { toast } from 'sonner';
import type {
  ClassificationSummary,
  DatasetSplit,
  EvaluationMethod,
  Experiment,
  NavPageId,
} from '../shared/types';
import { apiRequest, type WorkspaceStatePayload } from '../lib/api';
import {
  Button,
  EmptyState,
  Input,
  MetricTile,
  Modal,
  PageHeader,
  Panel,
  Select,
  StatusLabel,
  Textarea,
  formatDateShort,
  formatPct,
  formatUsd,
} from '../components/ui/Primitives';

const ALL_EVAL_METHODS: Array<{ id: EvaluationMethod; label: string }> = [
  { id: 'classification', label: 'Classification (Acc / F1 / Confusion Matrix)' },
  { id: 'exact_match', label: 'Exact Match' },
  { id: 'normalized_match', label: 'Normalized Text Match' },
  { id: 'keyword_coverage', label: 'Keyword Coverage' },
  { id: 'json_schema', label: 'Structured JSON & Schema Compliance' },
  { id: 'constraint_compliance', label: 'Constraint Compliance' },
  { id: 'semantic_similarity', label: 'Semantic Similarity' },
  { id: 'rubric_weighted', label: 'Weighted Rubric Evaluation' },
];

// ============================================================================
// PAGE 6: EXPERIMENT STUDIO
// ============================================================================

export function ExperimentStudioPage({
  state,
  onRefresh,
  onNavigate,
}: {
  state: WorkspaceStatePayload;
  onRefresh: () => Promise<void>;
  onNavigate: (page: NavPageId) => void;
}) {
  const canEdit = state.currentRole === 'owner' || state.currentRole === 'ai_engineer';
  const activeModels = state.modelConfigurations.filter((m) => m.status === 'active');

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [baselinePvId, setBaselinePvId] = useState(state.promptVersions[0]?.id ?? '');
  const [candidatePvIds, setCandidatePvIds] = useState<string[]>(
    state.promptVersions.length > 1 ? [state.promptVersions[1].id] : []
  );
  const [selectedModelIds, setSelectedModelIds] = useState<string[]>(
    activeModels.length > 0 ? [activeModels.find((m) => m.isMock)?.modelId ?? activeModels[0].modelId] : []
  );
  const [datasetId, setDatasetId] = useState(state.datasets[0]?.id ?? '');
  const [datasetSplit, setDatasetSplit] = useState<DatasetSplit>('dev');
  const [evalMethods, setEvalMethods] = useState<EvaluationMethod[]>([
    'classification',
    'keyword_coverage',
    'constraint_compliance',
  ]);
  const [rubricId, setRubricId] = useState<string>(state.rubrics[0]?.id ?? '');
  const [repetitions, setRepetitions] = useState(1);
  const [maxConcurrency, setMaxConcurrency] = useState(4);
  const [maxRequestCount, setMaxRequestCount] = useState(250);
  const [maxEstimatedCostUsd, setMaxEstimatedCostUsd] = useState(2.5);
  const [seed, setSeed] = useState(42);
  const [useLlmJudge, setUseLlmJudge] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const selectedDataset = state.datasets.find((d) => d.id === datasetId) ?? state.datasets[0] ?? null;
  const splitItems = useMemo(() => {
    if (!selectedDataset?.latestVersionId) return [];
    return state.datasetItems.filter(
      (i) => i.datasetVersionId === selectedDataset.latestVersionId && i.split === datasetSplit
    );
  }, [state.datasetItems, selectedDataset, datasetSplit]);

  const uniqueVariants = useMemo(
    () => Array.from(new Set([baselinePvId, ...candidatePvIds].filter(Boolean))),
    [baselinePvId, candidatePvIds]
  );

  // Pre-execution workload / token / cost estimator
  const plannedRequests = splitItems.length * uniqueVariants.length * selectedModelIds.length * repetitions;
  const estimatedTokens = plannedRequests * 220;
  const avgRatePer1M = useMemo(() => {
    if (selectedModelIds.length === 0) return 0.3;
    const sum = selectedModelIds.reduce((acc, mid) => {
      const m = activeModels.find((x) => x.modelId === mid);
      return acc + (m ? (m.inputCostPer1MTokens + m.outputCostPer1MTokens) / 2 : 0.3);
    }, 0);
    return sum / selectedModelIds.length;
  }, [selectedModelIds, activeModels]);
  const estimatedCostUsd = (estimatedTokens / 1_000_000) * avgRatePer1M;

  const toggleCandidate = (id: string) => {
    setCandidatePvIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleModel = (id: string) => {
    setSelectedModelIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleMethod = (m: EvaluationMethod) => {
    setEvalMethods((prev) =>
      prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]
    );
  };

  const handleLaunch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDataset?.latestVersionId) {
      toast.error('Select a dataset first.');
      return;
    }
    if (!baselinePvId) {
      toast.error('Select a baseline prompt version.');
      return;
    }
    if (selectedModelIds.length === 0) {
      toast.error('Select at least one model.');
      return;
    }
    if (evalMethods.length === 0) {
      toast.error('Select at least one evaluation method.');
      return;
    }
    setSubmitting(true);
    try {
      const created = await apiRequest<Experiment>(`/workspaces/${state.workspace.id}/experiments`, {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim() || `Experiment ${new Date().toLocaleTimeString()}`,
          description,
          baselinePromptVersionId: baselinePvId,
          candidatePromptVersionIds: candidatePvIds.filter((id) => id !== baselinePvId),
          modelIds: selectedModelIds,
          datasetId: selectedDataset.id,
          datasetVersionId: selectedDataset.latestVersionId,
          datasetSplit,
          evaluationMethods: evalMethods,
          rubricId: evalMethods.includes('rubric_weighted') ? rubricId || null : null,
          seed,
          repetitions,
          maxConcurrency,
          maxRequestCount,
          maxEstimatedCostUsd,
          useLlmJudge,
          judgeModelId: state.providerStatus.geminiConfigured ? 'gemini-4-hydrogen' : 'mock-judge',
          autoStart: true,
        }),
      });
      toast.success(`Launched experiment "${created.name}" (${created.plannedRequests} requests).`);
      await onRefresh();
      onNavigate('experiment-history');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to start experiment.');
    } finally {
      setSubmitting(false);
    }
  };

  if (state.promptVersions.length === 0 || state.datasets.length === 0) {
    return (
      <div className="space-y-5">
        <PageHeader title="Experiment Studio" description="Configure controlled multi-variant prompt and model experiments." />
        <EmptyState
          title="Prompts and datasets required"
          description="You need at least one prompt version and one versioned dataset before configuring a controlled experiment."
          action={
            <>
              <Button variant="primary" onClick={() => onNavigate('prompt-library')}>
                Prompt Library ({state.prompts.length})
              </Button>
              <Button variant="secondary" onClick={() => onNavigate('dataset-manager')}>
                Dataset Manager ({state.datasets.length})
              </Button>
            </>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Experiment Studio"
        description="Execute paired, bounded-concurrency experiments across identical dataset items with pre-run token/cost budgeting, rubric locking, and optional blind LLM-as-a-Judge."
      />

      <form onSubmit={handleLaunch} className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-8 space-y-4">
          <Panel className="p-5 space-y-4">
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              1. Experiment Metadata &amp; Dataset Snapshot
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  Experiment Name
                </label>
                <Input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Triage v1 vs v2 on Dev Split"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  Description
                </label>
                <Input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Controlled paired evaluation measuring F1 and constraint adherence"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  Dataset Snapshot
                </label>
                <Select value={selectedDataset?.id ?? ''} onChange={(e) => setDatasetId(e.target.value)}>
                  {state.datasets.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} (v{d.latestVersionNumber} · {d.itemCount} items)
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  Dataset Split ({splitItems.length} items)
                </label>
                <Select
                  value={datasetSplit}
                  onChange={(e) => setDatasetSplit(e.target.value as DatasetSplit)}
                >
                  <option value="train">Training Split (train)</option>
                  <option value="dev">Development Split (dev)</option>
                  <option value="holdout">Locked Hold-out Split (holdout — for final release gate)</option>
                </Select>
              </div>
            </div>
          </Panel>

          <Panel className="p-5 space-y-4">
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              2. Prompt Variants &amp; Models
            </h2>
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                Baseline Prompt Version
              </label>
              <Select value={baselinePvId} onChange={(e) => setBaselinePvId(e.target.value)}>
                {state.promptVersions.map((v) => {
                  const p = state.prompts.find((x) => x.id === v.promptId);
                  return (
                    <option key={v.id} value={v.id}>
                      {p?.name ?? 'Prompt'} · v{v.versionNumber} — {v.changeDescription}
                    </option>
                  );
                })}
              </Select>
            </div>

            <div>
              <div className="text-xs text-slate-600 dark:text-slate-400 mb-1.5">
                Candidate Prompt Versions (for paired statistical comparison against baseline)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-40 overflow-y-auto">
                {state.promptVersions
                  .filter((v) => v.id !== baselinePvId)
                  .map((v) => {
                    const p = state.prompts.find((x) => x.id === v.promptId);
                    const checked = candidatePvIds.includes(v.id);
                    return (
                      <label
                        key={v.id}
                        className={`flex items-start gap-2 p-2.5 rounded border text-xs cursor-pointer ${
                          checked
                            ? 'border-indigo-500 bg-indigo-50/60 dark:bg-indigo-950/30'
                            : 'border-slate-200 dark:border-slate-800'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleCandidate(v.id)}
                          className="mt-0.5"
                        />
                        <span className="truncate">
                          <span className="font-medium text-slate-900 dark:text-slate-100">
                            {p?.name} v{v.versionNumber}
                          </span>
                          <span className="block text-[11px] text-slate-500 truncate">
                            {v.changeDescription}
                          </span>
                        </span>
                      </label>
                    );
                  })}
              </div>
            </div>

            <div>
              <div className="text-xs text-slate-600 dark:text-slate-400 mb-1.5">
                Selected AI Models (Live Gemini &amp; Deterministic Offline Mock Models)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {activeModels.map((m) => {
                  const checked = selectedModelIds.includes(m.modelId);
                  return (
                    <label
                      key={m.id}
                      className={`flex items-start gap-2 p-2.5 rounded border text-xs cursor-pointer ${
                        checked
                          ? 'border-indigo-500 bg-indigo-50/60 dark:bg-indigo-950/30'
                          : 'border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleModel(m.modelId)}
                        className="mt-0.5"
                      />
                      <div>
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {m.displayName}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          ${m.inputCostPer1MTokens}/1M in · ${m.outputCostPer1MTokens}/1M out
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          </Panel>

          <Panel className="p-5 space-y-4">
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              3. Evaluation Methods, Rubric &amp; Execution Guardrails
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {ALL_EVAL_METHODS.map((em) => (
                <label
                  key={em.id}
                  className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={evalMethods.includes(em.id)}
                    onChange={() => toggleMethod(em.id)}
                  />
                  <span>{em.label}</span>
                </label>
              ))}
            </div>

            {evalMethods.includes('rubric_weighted') && (
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  Evaluation Rubric (locked upon execution)
                </label>
                <Select value={rubricId} onChange={(e) => setRubricId(e.target.value)}>
                  {state.rubrics.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} (Pass &gt;= {(r.overallPassingThreshold * 100).toFixed(0)}%)
                    </option>
                  ))}
                </Select>
              </div>
            )}

            <label className="flex items-start gap-2 pt-2 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={useLlmJudge}
                onChange={(e) => setUseLlmJudge(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Enable Blind LLM-as-a-Judge pairwise comparison (runs both A-vs-B and B-vs-A answer orderings to detect position bias and escalate disagreements to human review).
              </span>
            </label>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-2">
              <div>
                <label className="block text-xs text-slate-500 mb-1">Repetitions</label>
                <Input
                  type="number"
                  min={1}
                  max={5}
                  value={repetitions}
                  onChange={(e) => setRepetitions(Math.max(1, Math.min(5, Number(e.target.value))))}
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Concurrency</label>
                <Input
                  type="number"
                  min={1}
                  max={8}
                  value={maxConcurrency}
                  onChange={(e) => setMaxConcurrency(Math.max(1, Math.min(8, Number(e.target.value))))}
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Seed</label>
                <Input type="number" value={seed} onChange={(e) => setSeed(Number(e.target.value))} />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Max Requests</label>
                <Input
                  type="number"
                  min={1}
                  max={2000}
                  value={maxRequestCount}
                  onChange={(e) => setMaxRequestCount(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Cost Cap ($)</label>
                <Input
                  type="number"
                  step="0.01"
                  min={0.01}
                  value={maxEstimatedCostUsd}
                  onChange={(e) => setMaxEstimatedCostUsd(Number(e.target.value))}
                />
              </div>
            </div>
          </Panel>
        </div>

        {/* Pre-Execution Workload & Budget Summary */}
        <Panel className="xl:col-span-4 p-5 space-y-4 sticky top-20">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Pre-Execution Workload Plan
          </h2>
          <div className="space-y-2.5 text-xs">
            <div className="flex justify-between py-1.5 border-b border-slate-100 dark:border-slate-800">
              <span className="text-slate-500">Dataset Items ({datasetSplit})</span>
              <span className="font-mono tabular-nums font-medium">{splitItems.length}</span>
            </div>
            <div className="flex justify-between py-1.5 border-b border-slate-100 dark:border-slate-800">
              <span className="text-slate-500">Prompt Variants</span>
              <span className="font-mono tabular-nums font-medium">{uniqueVariants.length}</span>
            </div>
            <div className="flex justify-between py-1.5 border-b border-slate-100 dark:border-slate-800">
              <span className="text-slate-500">Models × Repetitions</span>
              <span className="font-mono tabular-nums font-medium">
                {selectedModelIds.length} × {repetitions}
              </span>
            </div>
            <div className="flex justify-between py-1.5 border-b border-slate-100 dark:border-slate-800">
              <span className="text-slate-500">Total Planned Requests</span>
              <span
                className={`font-mono tabular-nums font-semibold ${
                  plannedRequests > maxRequestCount ? 'text-red-600' : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                {plannedRequests.toLocaleString()} / {maxRequestCount}
              </span>
            </div>
            <div className="flex justify-between py-1.5 border-b border-slate-100 dark:border-slate-800">
              <span className="text-slate-500">Estimated Token Usage</span>
              <span className="font-mono tabular-nums">~{estimatedTokens.toLocaleString()}</span>
            </div>
            <div className="flex justify-between py-1.5">
              <span className="text-slate-500">Estimated Cost (Non-Billing)</span>
              <span className="font-mono tabular-nums font-medium">{formatUsd(estimatedCostUsd, 5)}</span>
            </div>
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            Fixed random seeds improve resampling reproducibility and mock determinism, but do not guarantee bitwise determinism from external cloud AI providers. Repeated runs per item are clustered before statistical inference.
          </p>

          {canEdit && (
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || plannedRequests === 0 || plannedRequests > maxRequestCount}
              className="w-full"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{submitting ? 'Starting Experiment...' : 'Execute Controlled Experiment'}</span>
            </Button>
          )}
        </Panel>
      </form>
    </div>
  );
}

// ============================================================================
// PAGE 7: EXPERIMENT HISTORY
// ============================================================================

export function ExperimentHistoryPage({
  state,
  onRefresh,
  onInspectExperiment,
  onOpenStatistics,
  onNavigate,
}: {
  state: WorkspaceStatePayload;
  onRefresh: () => Promise<void>;
  onInspectExperiment: (expId: string) => void;
  onOpenStatistics: (expId: string) => void;
  onNavigate: (page: NavPageId) => void;
}) {
  const canEdit = state.currentRole === 'owner' || state.currentRole === 'ai_engineer';
  const hasRunning = state.experiments.some((e) => e.status === 'running' || e.status === 'queued');

  useEffect(() => {
    if (!hasRunning) return;
    const timer = setInterval(() => {
      void onRefresh();
    }, 1500);
    return () => clearInterval(timer);
  }, [hasRunning, onRefresh]);

  const handleCancel = async (expId: string) => {
    try {
      await apiRequest(`/workspaces/${state.workspace.id}/experiments/${expId}/cancel`, {
        method: 'POST',
      });
      toast.info('Cancellation signal sent.');
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to cancel.');
    }
  };

  const handleResume = async (expId: string) => {
    try {
      await apiRequest(`/workspaces/${state.workspace.id}/experiments/${expId}/start`, {
        method: 'POST',
      });
      toast.success('Resumed experiment batch execution.');
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to resume.');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Experiment History"
        description="Persistent experiment job queue supporting live progress polling, cancellation, idempotent failure recovery, and resumable batches."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => void onRefresh()}>
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </Button>
            {canEdit && (
              <Button variant="primary" size="sm" onClick={() => onNavigate('experiment-studio')}>
                New Experiment
              </Button>
            )}
          </>
        }
      />

      {state.experiments.length === 0 ? (
        <EmptyState
          title="No experiments have been executed yet"
          description="Configure and run your first controlled experiment in Experiment Studio."
          action={
            <Button variant="primary" onClick={() => onNavigate('experiment-studio')}>
              Open Experiment Studio
            </Button>
          }
        />
      ) : (
        <Panel className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-slate-500">
                  <th className="py-2.5 px-4 font-medium">Experiment</th>
                  <th className="py-2.5 px-3 font-medium">Split</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium text-right">Progress</th>
                  <th className="py-2.5 px-3 font-medium text-right">Tokens / Cost</th>
                  <th className="py-2.5 px-3 font-medium text-right">Avg Latency</th>
                  <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {state.experiments.map((exp) => {
                  const pct =
                    exp.plannedRequests > 0
                      ? Math.round((exp.completedRequests / exp.plannedRequests) * 100)
                      : 0;
                  return (
                    <tr key={exp.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4">
                        <div className="font-medium text-sm text-slate-900 dark:text-slate-100">
                          {exp.name}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {exp.modelIds.join(', ')} · Repetitions: {exp.repetitions} · {formatDateShort(exp.createdAt)}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono text-slate-600 dark:text-slate-400">
                        {exp.datasetSplit}
                      </td>
                      <td className="py-3 px-3">
                        <StatusLabel
                          status={
                            exp.status === 'completed'
                              ? 'success'
                              : exp.status === 'failed'
                                ? 'danger'
                                : exp.status === 'running' || exp.status === 'queued'
                                  ? 'running'
                                  : 'warning'
                          }
                          label={exp.status.replace('_', ' ')}
                        />
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">
                        {exp.completedRequests}/{exp.plannedRequests} ({pct}%)
                        {exp.failedRequests > 0 && (
                          <div className="text-[11px] text-red-600 dark:text-red-400">
                            {exp.failedRequests} failed
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">
                        <div>{exp.actualTokens.toLocaleString()}</div>
                        <div className="text-[11px] text-slate-500">
                          {formatUsd(exp.actualEstimatedCostUsd, 5)}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">
                        {Math.round(exp.averageLatencyMs)} ms
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <Button size="sm" variant="secondary" onClick={() => onInspectExperiment(exp.id)}>
                            Results
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => onOpenStatistics(exp.id)}>
                            Stats
                          </Button>
                          {canEdit && (exp.status === 'running' || exp.status === 'queued') && (
                            <Button size="sm" variant="danger" onClick={() => void handleCancel(exp.id)}>
                              <Square className="w-3 h-3" />
                            </Button>
                          )}
                          {canEdit &&
                            (exp.status === 'cancelled' ||
                              exp.status === 'partially_completed' ||
                              exp.status === 'draft') && (
                              <Button size="sm" variant="primary" onClick={() => void handleResume(exp.id)}>
                                Resume
                              </Button>
                            )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </div>
  );
}

// ============================================================================
// PAGE 8: EVALUATION RESULTS (METRICS, CONFUSION MATRIX, LLM JUDGE, HUMAN REVIEW)
// ============================================================================

export function EvaluationResultsPage({
  state,
  selectedExperimentId,
  onSelectExperimentId,
  onRefresh,
}: {
  state: WorkspaceStatePayload;
  selectedExperimentId: string | null;
  onSelectExperimentId: (id: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const canReview =
    state.currentRole === 'owner' ||
    state.currentRole === 'ai_engineer' ||
    state.currentRole === 'reviewer';

  const activeExp =
    state.experiments.find((e) => e.id === selectedExperimentId) ?? state.experiments[0] ?? null;

  const [classificationData, setClassificationData] = useState<
    Array<{ runId: string; promptVersionId: string; modelId: string; summary: ClassificationSummary | null }>
  >([]);
  const [onlyFailures, setOnlyFailures] = useState(false);
  const [reviewTarget, setReviewTarget] = useState<{
    modelResponseId: string;
    datasetItemId: string;
    promptVersionId: string;
    output: string;
    expected: string;
  } | null>(null);
  const [reviewScore, setReviewScore] = useState(80);
  const [reviewDecision, setReviewDecision] = useState<'approved' | 'rejected' | 'needs_revision'>('approved');
  const [reviewComments, setReviewComments] = useState('');

  useEffect(() => {
    if (!activeExp) return;
    apiRequest<
      Array<{ runId: string; promptVersionId: string; modelId: string; summary: ClassificationSummary | null }>
    >(`/workspaces/${state.workspace.id}/experiments/${activeExp.id}/classification`)
      .then(setClassificationData)
      .catch(() => setClassificationData([]));
  }, [activeExp?.id, state.workspace.id, state.evaluationScores.length]);

  const runs = useMemo(
    () => (activeExp ? state.experimentRuns.filter((r) => r.experimentId === activeExp.id) : []),
    [state.experimentRuns, activeExp]
  );

  const scores = useMemo(() => {
    if (!activeExp) return [];
    return state.evaluationScores.filter(
      (s) => s.experimentId === activeExp.id && (!onlyFailures || !s.passed)
    );
  }, [state.evaluationScores, activeExp, onlyFailures]);

  const judgeResults = useMemo(
    () => (activeExp ? state.judgeResults.filter((j) => j.experimentId === activeExp.id) : []),
    [state.judgeResults, activeExp]
  );

  const expHumanReviews = useMemo(
    () => (activeExp ? state.humanReviews.filter((h) => h.experimentId === activeExp.id) : []),
    [state.humanReviews, activeExp]
  );

  const submitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewTarget || !activeExp) return;
    try {
      await apiRequest(`/workspaces/${state.workspace.id}/human-reviews`, {
        method: 'POST',
        body: JSON.stringify({
          experimentId: activeExp.id,
          modelResponseId: reviewTarget.modelResponseId,
          datasetItemId: reviewTarget.datasetItemId,
          promptVersionId: reviewTarget.promptVersionId,
          score: reviewScore,
          decision: reviewDecision,
          comments: reviewComments,
        }),
      });
      toast.success('Human evaluation review recorded.');
      setReviewTarget(null);
      setReviewComments('');
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to submit review.');
    }
  };

  if (!activeExp) {
    return (
      <div className="space-y-5">
        <PageHeader title="Evaluation Results" description="Classification metrics, per-item inspection, LLM-as-a-Judge audits, and human reviews." />
        <EmptyState
          title="No evaluation results yet"
          description="Run an experiment first to inspect per-item outputs, confusion matrices, judge order-swapping, and human reviews."
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Evaluation Results"
        description="Ground-truth classification & structured metrics, explicit failure accounting, blind A/B-swapped LLM judge results, and human review workflow."
        actions={
          <div className="w-72">
            <Select value={activeExp.id} onChange={(e) => onSelectExperimentId(e.target.value)}>
              {state.experiments.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} ({e.datasetSplit} · {e.status})
                </option>
              ))}
            </Select>
          </div>
        }
      />

      {/* Per-Run Comparison Summary */}
      <Panel className="overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-900 dark:text-slate-100">
          Variant &amp; Model Run Summary
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2 px-4 font-medium">Variant / Model</th>
                <th className="py-2 px-3 font-medium text-right">Mean Score</th>
                <th className="py-2 px-3 font-medium text-right">Accuracy</th>
                <th className="py-2 px-3 font-medium text-right">Macro / Weighted F1</th>
                <th className="py-2 px-3 font-medium text-right">Failed</th>
                <th className="py-2 px-3 font-medium text-right">P95 Latency</th>
                <th className="py-2 px-4 font-medium text-right">Est. Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {runs.map((r) => {
                const pv = state.promptVersions.find((v) => v.id === r.promptVersionId);
                const pr = pv ? state.prompts.find((p) => p.id === pv.promptId) : null;
                return (
                  <tr key={r.id}>
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {pr?.name ?? 'Prompt'} v{pv?.versionNumber ?? '?'} {r.isBaseline ? '(Baseline)' : '(Candidate)'}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {r.modelId} {r.isMock ? '· Mock Simulated' : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">
                      {formatPct(r.meanScore)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {formatPct(r.accuracy)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {formatPct(r.macroF1)} / {formatPct(r.weightedF1)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {r.failedItems}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {Math.round(r.p95LatencyMs)} ms
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      {formatUsd(r.estimatedCostUsd, 5)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      {/* Confusion Matrix & Per-Class Performance */}
      {classificationData.some((c) => c.summary !== null) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {classificationData
            .filter((c) => c.summary !== null)
            .slice(0, 2)
            .map((cls) => {
              const summary = cls.summary!;
              const pv = state.promptVersions.find((v) => v.id === cls.promptVersionId);
              return (
                <Panel key={cls.runId} className="p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Confusion Matrix — v{pv?.versionNumber} ({cls.modelId})
                    </h3>
                    <span className="font-mono text-[11px] text-slate-500">
                      Micro F1: {formatPct(summary.microF1)} · Macro F1: {formatPct(summary.macroF1)}
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs font-mono border border-slate-200 dark:border-slate-800">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-950">
                          <th className="p-1.5 text-left text-[11px] text-slate-500">True \ Pred</th>
                          {summary.labels.map((lbl) => (
                            <th key={lbl} className="p-1.5 text-center text-[11px] text-slate-600 dark:text-slate-300">
                              {lbl.slice(0, 12)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {summary.labels.map((rowLbl, rIdx) => (
                          <tr key={rowLbl} className="border-t border-slate-200 dark:border-slate-800">
                            <td className="p-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                              {rowLbl.slice(0, 12)}
                            </td>
                            {summary.confusionMatrix[rIdx].map((val, cIdx) => (
                              <td
                                key={cIdx}
                                className={`p-1.5 text-center tabular-nums ${
                                  rIdx === cIdx && val > 0
                                    ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300 font-semibold'
                                    : val > 0
                                      ? 'bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300'
                                      : 'text-slate-400'
                                }`}
                              >
                                {val}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead>
                        <tr className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                          <th className="py-1 pr-2">Class</th>
                          <th className="py-1 px-2 text-right">Support</th>
                          <th className="py-1 px-2 text-right">Precision</th>
                          <th className="py-1 px-2 text-right">Recall</th>
                          <th className="py-1 pl-2 text-right">F1</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                        {summary.perClass.map((pc) => (
                          <tr key={pc.label}>
                            <td className="py-1 pr-2">{pc.label}</td>
                            <td className="py-1 px-2 text-right">{pc.support}</td>
                            <td className="py-1 px-2 text-right">{formatPct(pc.precision)}</td>
                            <td className="py-1 px-2 text-right">{formatPct(pc.recall)}</td>
                            <td className="py-1 pl-2 text-right font-medium">{formatPct(pc.f1)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Panel>
              );
            })}
        </div>
      )}

      {/* LLM-as-a-Judge Blind Pairwise Audit */}
      {judgeResults.length > 0 && (
        <Panel className="p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Scale className="w-4 h-4 text-indigo-600" />
                <span>LLM-as-a-Judge Blind Order-Swapped Audit</span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Model-based judgments are qualitative signals (not objective ground-truth proof). Every item is evaluated in both A-vs-B and B-vs-A orderings to detect position bias.
              </p>
            </div>
            <div className="text-xs font-mono text-slate-600 dark:text-slate-300">
              Position Bias Escalated:{' '}
              {judgeResults.filter((j) => j.positionBiasDetected).length}/{judgeResults.length}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 pr-3">Item</th>
                  <th className="py-2 pr-3">Order A→B</th>
                  <th className="py-2 pr-3">Order B→A</th>
                  <th className="py-2 pr-3">Agreement</th>
                  <th className="py-2">Judge Rationale</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {judgeResults.map((j) => (
                  <tr key={j.id}>
                    <td className="py-2 pr-3 font-mono text-[11px]">{j.datasetItemId}</td>
                    <td className="py-2 pr-3 font-mono">
                      {j.orderABWinner} ({j.baselineScoreAB} vs {j.candidateScoreAB})
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {j.orderBAWinner} ({j.baselineScoreBA} vs {j.candidateScoreBA})
                    </td>
                    <td className="py-2 pr-3">
                      <StatusLabel
                        status={j.positionBiasDetected ? 'warning' : 'success'}
                        label={j.positionBiasDetected ? 'Bias Escalated' : 'Agreed'}
                      />
                    </td>
                    <td className="py-2 text-slate-600 dark:text-slate-300 max-w-md">
                      {j.explanationAB}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {/* Per-Item Score Inspector + Human Review Trigger */}
      <Panel className="p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Per-Item Evaluation Responses ({scores.length})
          </h3>
          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
            <input
              type="checkbox"
              checked={onlyFailures}
              onChange={(e) => setOnlyFailures(e.target.checked)}
            />
            <span>Show failed / error cases only</span>
          </label>
        </div>

        <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-white dark:bg-slate-900">
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2 pr-3">Variant</th>
                <th className="py-2 pr-3">Input</th>
                <th className="py-2 pr-3">Model Output</th>
                <th className="py-2 pr-3">Expected</th>
                <th className="py-2 pr-3 text-right">Score</th>
                <th className="py-2 pr-3">Status / Error</th>
                <th className="py-2 text-right">Human Review</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {scores.slice(0, 80).map((sc) => {
                const resp = state.modelResponses.find((r) => r.id === sc.modelResponseId);
                const pv = state.promptVersions.find((v) => v.id === sc.promptVersionId);
                const reviews = expHumanReviews.filter((hr) => hr.modelResponseId === sc.modelResponseId);
                const hasDisagreement =
                  reviews.length >= 2 && new Set(reviews.map((r) => r.decision)).size > 1;
                return (
                  <tr key={sc.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2 pr-3 font-mono whitespace-nowrap">v{pv?.versionNumber}</td>
                    <td className="py-2 pr-3 max-w-[200px] truncate text-slate-700 dark:text-slate-300">
                      {resp?.inputSnapshot}
                    </td>
                    <td className="py-2 pr-3 max-w-[240px] truncate font-mono text-slate-800 dark:text-slate-200">
                      {sc.failedExecution ? `[ERROR] ${resp?.errorDetails}` : resp?.generatedResponse}
                    </td>
                    <td className="py-2 pr-3 max-w-[160px] truncate font-mono text-slate-500">
                      {resp?.groundTruthOutput}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono tabular-nums font-medium">
                      {formatPct(sc.overallScore)}
                    </td>
                    <td className="py-2 pr-3">
                      <StatusLabel
                        status={sc.passed ? 'success' : sc.failedExecution ? 'danger' : 'warning'}
                        label={sc.passed ? 'Pass' : sc.errorCategory ?? 'Fail'}
                      />
                    </td>
                    <td className="py-2 text-right whitespace-nowrap">
                      {reviews.length > 0 && (
                        <span className="mr-2 font-mono text-[11px] text-slate-500">
                          {reviews.length} rev{hasDisagreement ? ' · Disagreement' : ''}
                        </span>
                      )}
                      {canReview && resp && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setReviewTarget({
                              modelResponseId: resp.id,
                              datasetItemId: sc.datasetItemId,
                              promptVersionId: sc.promptVersionId,
                              output: resp.generatedResponse,
                              expected: resp.groundTruthOutput,
                            })
                          }
                        >
                          <MessageSquarePlus className="w-3.5 h-3.5" />
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      {/* Human Review Modal */}
      <Modal
        open={reviewTarget !== null}
        title="Submit Human Evaluation Review"
        onClose={() => setReviewTarget(null)}
      >
        {reviewTarget && (
          <form onSubmit={submitReview} className="space-y-4">
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="font-medium text-slate-500 mb-1">Model Output</div>
                <div className="font-mono whitespace-pre-wrap break-words">{reviewTarget.output}</div>
              </div>
              <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="font-medium text-slate-500 mb-1">Expected Output</div>
                <div className="font-mono whitespace-pre-wrap break-words">{reviewTarget.expected}</div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  Human Score (0–100)
                </label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  value={reviewScore}
                  onChange={(e) => setReviewScore(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  Decision
                </label>
                <Select
                  value={reviewDecision}
                  onChange={(e) =>
                    setReviewDecision(e.target.value as 'approved' | 'rejected' | 'needs_revision')
                  }
                >
                  <option value="approved">Approved</option>
                  <option value="needs_revision">Needs Revision</option>
                  <option value="rejected">Rejected</option>
                </Select>
              </div>
            </div>
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                Reviewer Notes
              </label>
              <Textarea
                rows={3}
                required
                value={reviewComments}
                onChange={(e) => setReviewComments(e.target.value)}
                placeholder="Document qualitative reasoning or edge-case observations..."
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setReviewTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary">
                Record Review
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
