import React, { useMemo, useState } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import type { NavPageId } from '../shared/types';
import { apiRequest, type WorkspaceStatePayload } from '../lib/api';
import {
  Button,
  EmptyState,
  MetricTile,
  Modal,
  PageHeader,
  Panel,
  StatusLabel,
  formatDateShort,
  formatPct,
  formatUsd,
} from '../components/ui/Primitives';

export function OverviewDashboard({
  state,
  onNavigate,
  onRefresh,
}: {
  state: WorkspaceStatePayload;
  onNavigate: (page: NavPageId) => void;
  onRefresh?: () => Promise<void> | void;
}) {
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);

  const handleResetData = async () => {
    setResetting(true);
    try {
      await apiRequest(`/workspaces/${state.workspace.id}/reset`, {
        method: 'POST',
      });
      toast.success('Workspace data has been reset.');
      setResetOpen(false);
      await onRefresh?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to reset workspace data.');
    } finally {
      setResetting(false);
    }
  };
  const metrics = useMemo(() => {
    const activeExps = state.experiments.filter((e) => e.status === 'running' || e.status === 'queued').length;
    const completedExps = state.experiments.filter((e) => e.status === 'completed').length;
    const failedExps = state.experiments.filter((e) => e.status === 'failed').length;

    const scores = state.evaluationScores.map((s) => s.overallScore);
    const avgEvalScore = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : null;

    const totalTokens = state.modelResponses.reduce((a, r) => a + r.totalTokens, 0);
    const totalCostUsd = state.modelResponses.reduce((a, r) => a + r.estimatedCostUsd, 0);
    const avgLatencyMs =
      state.modelResponses.length > 0
        ? state.modelResponses.reduce((a, r) => a + r.latencyMs, 0) / state.modelResponses.length
        : null;

    const safetyPassRate =
      state.safetyResults.length > 0
        ? state.safetyResults.reduce((a, r) => a + r.passRate, 0) / state.safetyResults.length
        : null;

    const approvedDeployments = state.deployments.filter((d) => d.humanApprovalStatus === 'approved').length;
    const blockedDeployments = state.deployments.filter((d) => d.gateOutcome === 'blocked').length;

    return {
      totalPrompts: state.prompts.length,
      totalVersions: state.promptVersions.length,
      activeExps,
      completedExps,
      failedExps,
      avgEvalScore,
      totalTokens,
      totalCostUsd,
      avgLatencyMs,
      safetyPassRate,
      approvedDeployments,
      blockedDeployments,
    };
  }, [state]);

  const experimentTrendData = useMemo(() => {
    return [...state.experiments]
      .reverse()
      .slice(-12)
      .map((exp, idx) => {
        const runs = state.experimentRuns.filter((r) => r.experimentId === exp.id);
        const avgScore =
          runs.length > 0 ? (runs.reduce((a, r) => a + r.meanScore, 0) / runs.length) * 100 : 0;
        return {
          name: exp.name.length > 14 ? `${exp.name.slice(0, 14)}…` : exp.name || `Exp ${idx + 1}`,
          score: Number(avgScore.toFixed(1)),
          tokens: exp.actualTokens,
          cost: Number(exp.actualEstimatedCostUsd.toFixed(5)),
        };
      });
  }, [state.experiments, state.experimentRuns]);

  const modelComparisonData = useMemo(() => {
    const map = new Map<string, { model: string; scores: number[]; cost: number; tokens: number }>();
    for (const run of state.experimentRuns) {
      const entry = map.get(run.modelId) ?? { model: run.modelId, scores: [], cost: 0, tokens: 0 };
      entry.scores.push(run.meanScore * 100);
      entry.cost += run.estimatedCostUsd;
      entry.tokens += run.totalTokens;
      map.set(run.modelId, entry);
    }
    return Array.from(map.values()).map((m) => ({
      model: m.model.length > 18 ? `${m.model.slice(0, 18)}…` : m.model,
      avgScore: Number((m.scores.reduce((a, b) => a + b, 0) / m.scores.length).toFixed(1)),
      tokens: m.tokens,
      costUsd: Number(m.cost.toFixed(5)),
    }));
  }, [state.experimentRuns]);

  const safetyTrendData = useMemo(() => {
    return [...state.safetyResults]
      .reverse()
      .slice(-10)
      .map((r, idx) => ({
        run: `#${idx + 1}`,
        passRate: Number((r.passRate * 100).toFixed(1)),
        failed: r.failedTests,
      }));
  }, [state.safetyResults]);

  const hasAnyData =
    state.prompts.length > 0 || state.experiments.length > 0 || state.safetyResults.length > 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Overview Dashboard"
        description="Real-time operational telemetry computed exclusively from persisted workspace prompts, experiments, safety reports, and deployments."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => onNavigate('prompt-library')}>
              New Prompt
            </Button>
            <Button variant="primary" size="sm" onClick={() => onNavigate('experiment-studio')}>
              Run Experiment
            </Button>
            <Button variant="danger" size="sm" onClick={() => setResetOpen(true)}>
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Data</span>
            </Button>
          </>
        }
      />

      <Modal open={resetOpen} title="Reset Workspace Data" onClose={() => !resetting && setResetOpen(false)}>
        <div className="space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            This will permanently clear all prompts, versions, datasets, experiments, evaluation
            scores, safety reports, and deployments in{' '}
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              {state.workspace.name}
            </span>
            . Your workspace account and policy settings will be preserved.
          </p>
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={resetting}
              onClick={() => setResetOpen(false)}
            >
              Cancel
            </Button>
            <Button variant="danger" size="sm" disabled={resetting} onClick={handleResetData}>
              {resetting ? 'Resetting...' : 'Confirm Reset'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* 12 Real Persisted KPI Tiles */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <MetricTile label="Total Prompts" value={metrics.totalPrompts} subtext={`${metrics.totalVersions} immutable versions`} />
        <MetricTile label="Prompt Versions" value={metrics.totalVersions} subtext="Lineage preserved" />
        <MetricTile
          label="Active Experiments"
          value={metrics.activeExps}
          subtext={`${metrics.completedExps} completed · ${metrics.failedExps} failed`}
        />
        <MetricTile
          label="Avg Evaluation Score"
          value={metrics.avgEvalScore !== null ? formatPct(metrics.avgEvalScore) : '—'}
          subtext={`${state.evaluationScores.length} scored outputs`}
          tone={metrics.avgEvalScore !== null && metrics.avgEvalScore >= 0.75 ? 'positive' : 'neutral'}
        />
        <MetricTile
          label="Token Consumption"
          value={metrics.totalTokens.toLocaleString()}
          subtext={`Est. ${formatUsd(metrics.totalCostUsd, 4)} spend`}
        />
        <MetricTile
          label="Avg Response Latency"
          value={metrics.avgLatencyMs !== null ? `${Math.round(metrics.avgLatencyMs)} ms` : '—'}
          subtext={`${state.modelResponses.length} total executions`}
        />
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <MetricTile
          label="Completed Experiments"
          value={metrics.completedExps}
          subtext={`${metrics.failedExps} failed runs`}
        />
        <MetricTile
          label="Estimated AI Spend"
          value={formatUsd(metrics.totalCostUsd, 5)}
          subtext="Estimates — not provider billing"
        />
        <MetricTile
          label="Safety Pass Rate"
          value={metrics.safetyPassRate !== null ? formatPct(metrics.safetyPassRate) : '—'}
          subtext={`${state.safetyResults.length} safety suite run(s)`}
          tone={
            metrics.safetyPassRate === null
              ? 'neutral'
              : metrics.safetyPassRate >= 0.85
                ? 'positive'
                : 'danger'
          }
        />
        <MetricTile
          label="Deployment Gates"
          value={`${metrics.approvedDeployments} / ${metrics.blockedDeployments}`}
          subtext="Approved vs Blocked"
          tone={metrics.blockedDeployments > 0 ? 'warning' : 'neutral'}
        />
      </div>

      {!hasAnyData ? (
        <EmptyState
          title="Your workspace is clean and ready for experiments"
          description="PromptLab AI never displays fabricated metrics. Create your first structured prompt, load or import a dataset, and run a controlled experiment with Gemini or the Offline Mock Model Lab to populate live analytics."
          action={
            <>
              <Button variant="primary" onClick={() => onNavigate('prompt-library')}>
                Create First Prompt
              </Button>
              <Button variant="secondary" onClick={() => onNavigate('dataset-manager')}>
                Open Dataset Manager ({state.datasets.length} loaded)
              </Button>
            </>
          }
        />
      ) : (
        <>
          {/* Charts Row */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Panel className="p-5">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Experiment Performance Trend
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Mean evaluation score (%) across recent persisted experiments
                  </p>
                </div>
              </div>
              {experimentTrendData.length === 0 ? (
                <div className="h-56 flex items-center justify-center text-xs text-slate-500">
                  Run an experiment to plot performance trends.
                </div>
              ) : (
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={experimentTrendData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} />
                      <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} unit="%" />
                      <Tooltip />
                      <Line
                        type="monotone"
                        dataKey="score"
                        name="Mean Score (%)"
                        stroke="#4f46e5"
                        strokeWidth={2}
                        dot={{ r: 3 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Panel>

            <Panel className="p-5">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Model Performance Comparison
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Average score (%) by evaluated model identifier
                  </p>
                </div>
              </div>
              {modelComparisonData.length === 0 ? (
                <div className="h-56 flex items-center justify-center text-xs text-slate-500">
                  No model runs recorded yet.
                </div>
              ) : (
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={modelComparisonData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} />
                      <XAxis dataKey="model" tick={{ fontSize: 11 }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} unit="%" />
                      <Tooltip />
                      <Bar dataKey="avgScore" name="Mean Score (%)" fill="#4f46e5" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Panel>

            <Panel className="p-5">
              <div className="mb-4">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Token Consumption by Experiment
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Input + output tokens across persisted experiment executions
                </p>
              </div>
              {experimentTrendData.length === 0 ? (
                <div className="h-52 flex items-center justify-center text-xs text-slate-500">
                  No token telemetry yet.
                </div>
              ) : (
                <div className="h-52">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={experimentTrendData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} />
                      <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Bar dataKey="tokens" name="Total Tokens" fill="#0f766e" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Panel>

            <Panel className="p-5">
              <div className="mb-4">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Safety Evaluation Trend
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Pass rate (%) across defensive safety suite executions
                </p>
              </div>
              {safetyTrendData.length === 0 ? (
                <div className="h-52 flex items-center justify-center text-xs text-slate-500">
                  Run a safety suite in AI Safety Lab to track safety pass rates.
                </div>
              ) : (
                <div className="h-52">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={safetyTrendData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} />
                      <XAxis dataKey="run" tick={{ fontSize: 11 }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} unit="%" />
                      <Tooltip />
                      <Line
                        type="monotone"
                        dataKey="passRate"
                        name="Safety Pass Rate (%)"
                        stroke="#16a34a"
                        strokeWidth={2}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Panel>
          </div>

          {/* Recent Tables Row */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Panel className="p-5 lg:col-span-2">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Recent Experiments
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('experiment-history')}
                  className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                >
                  View all
                </button>
              </div>
              {state.experiments.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">No experiments executed yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                        <th className="py-2 pr-3 font-medium">Experiment</th>
                        <th className="py-2 pr-3 font-medium">Split</th>
                        <th className="py-2 pr-3 font-medium">Status</th>
                        <th className="py-2 pr-3 font-medium text-right">Requests</th>
                        <th className="py-2 font-medium text-right">Est. Cost</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {state.experiments.slice(0, 6).map((exp) => (
                        <tr key={exp.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-2.5 pr-3 font-medium text-slate-900 dark:text-slate-100">
                            {exp.name}
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-slate-500">{exp.datasetSplit}</td>
                          <td className="py-2.5 pr-3">
                            <StatusLabel
                              status={
                                exp.status === 'completed'
                                  ? 'success'
                                  : exp.status === 'failed'
                                    ? 'danger'
                                    : exp.status === 'running'
                                      ? 'running'
                                      : 'warning'
                              }
                              label={exp.status.replace('_', ' ')}
                            />
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums">
                            {exp.completedRequests}/{exp.plannedRequests}
                          </td>
                          <td className="py-2.5 text-right font-mono tabular-nums">
                            {formatUsd(exp.actualEstimatedCostUsd, 5)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>

            <Panel className="p-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Recent Audit Activity
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('audit-logs')}
                  className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                >
                  Audit log
                </button>
              </div>
              <div className="space-y-3 max-h-64 overflow-y-auto">
                {state.auditLogs.slice(0, 8).map((log) => (
                  <div
                    key={log.id}
                    className="pb-2.5 border-b border-slate-100 dark:border-slate-800/70 last:border-0 last:pb-0"
                  >
                    <div className="text-xs text-slate-800 dark:text-slate-200">{log.summary}</div>
                    <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      {log.actorName} · {formatDateShort(log.createdAt)}
                    </div>
                  </div>
                ))}
              </div>
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
