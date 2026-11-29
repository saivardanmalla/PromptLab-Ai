import React, { useEffect, useMemo, useState } from 'react';
import Papa from 'papaparse';
import {
  ResponsiveContainer,
  ScatterChart,
  Scatter,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  BarChart,
  Bar,
  ZAxis,
} from 'recharts';
import {
  Rocket,
  RotateCcw,
  Check,
  X,
  Download,
  Printer,
  Play,
  UserPlus,
  Terminal,
} from 'lucide-react';
import { toast } from 'sonner';
import type {
  Deployment,
  DeploymentPolicy,
  PublicUser,
  WorkspaceRole,
} from '../shared/types';
import { apiRequest, authApi, type WorkspaceStatePayload } from '../lib/api';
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

// ============================================================================
// PAGE 13: SAFE AI DEPLOYMENT CENTER
// ============================================================================

export function DeploymentCenterPage({
  state,
  onRefresh,
}: {
  state: WorkspaceStatePayload;
  onRefresh: () => Promise<void>;
}) {
  const isOwner = state.currentRole === 'owner';
  const canSubmit = state.currentRole === 'owner' || state.currentRole === 'ai_engineer';
  const canApprove = state.currentRole === 'owner' || state.currentRole === 'reviewer';

  const policy = state.deploymentPolicies[0] ?? null;
  const activeModels = state.modelConfigurations.filter((m) => m.status === 'active');

  const [promptId, setPromptId] = useState(state.prompts[0]?.id ?? '');
  const [candidatePvId, setCandidatePvId] = useState('');
  const [modelId, setModelId] = useState(
    activeModels.find((m) => m.isMock)?.modelId ?? activeModels[0]?.modelId ?? ''
  );
  const [holdoutExpId, setHoldoutExpId] = useState('');
  const [safetyResultId, setSafetyResultId] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Policy editing modal
  const [policyOpen, setPolicyOpen] = useState(false);
  const [policyDraft, setPolicyDraft] = useState<DeploymentPolicy | null>(policy ? { ...policy } : null);

  // Approval modal
  const [decisionTarget, setDecisionTarget] = useState<Deployment | null>(null);
  const [decisionComment, setDecisionComment] = useState('');

  // Live versioned inference tester
  const [inferPromptId, setInferPromptId] = useState(state.productionVersions[0]?.promptId ?? '');
  const [inferInput, setInferInput] = useState('Double-charged on October invoice #INV-8821.');
  const [inferOutput, setInferOutput] = useState<string | null>(null);
  const [inferring, setInferring] = useState(false);

  const promptVersionsForPrompt = useMemo(
    () => state.promptVersions.filter((v) => v.promptId === promptId),
    [state.promptVersions, promptId]
  );

  const effectiveCandidatePvId =
    promptVersionsForPrompt.some((v) => v.id === candidatePvId)
      ? candidatePvId
      : promptVersionsForPrompt[0]?.id ?? '';

  const handleEvaluateGate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promptId || !effectiveCandidatePvId || !modelId) {
      toast.error('Select a prompt, candidate version, and model.');
      return;
    }
    setSubmitting(true);
    try {
      const dep = await apiRequest<Deployment>(
        `/workspaces/${state.workspace.id}/deployments/evaluate-gate`,
        {
          method: 'POST',
          body: JSON.stringify({
            promptId,
            candidatePromptVersionId: effectiveCandidatePvId,
            modelId,
            holdoutExperimentId: holdoutExpId || null,
            safetyResultId: safetyResultId || null,
          }),
        }
      );
      toast[dep.gateOutcome === 'approved' ? 'success' : 'warning'](
        `Regression gate evaluated: ${dep.gateOutcome.replace(/_/g, ' ')}.`
      );
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gate evaluation failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleHumanDecision = async (decision: 'approve' | 'reject') => {
    if (!decisionTarget) return;
    try {
      await apiRequest(
        `/workspaces/${state.workspace.id}/deployments/${decisionTarget.id}/decision`,
        {
          method: 'POST',
          body: JSON.stringify({
            decision,
            comment: decisionComment.trim() || (decision === 'approve' ? 'Approved after reviewing holdout & safety gate.' : 'Rejected during review.'),
          }),
        }
      );
      toast.success(
        decision === 'approve'
          ? 'Candidate promoted to PromptLab AI versioned inference API.'
          : 'Deployment candidate rejected.'
      );
      setDecisionTarget(null);
      setDecisionComment('');
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Decision failed.');
    }
  };

  const handleRollback = async (deploymentId: string) => {
    try {
      await apiRequest(`/workspaces/${state.workspace.id}/deployments/${deploymentId}/rollback`, {
        method: 'POST',
      });
      toast.success('Rolled back active production version.');
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Rollback failed.');
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policyDraft) return;
    try {
      await apiRequest(`/workspaces/${state.workspace.id}/deployment-policy`, {
        method: 'PATCH',
        body: JSON.stringify({
          minQualityScore: policyDraft.minQualityScore,
          maxRegressionMargin: policyDraft.maxRegressionMargin,
          minSafetyPassRate: policyDraft.minSafetyPassRate,
          requireMandatorySafetyPass: policyDraft.requireMandatorySafetyPass,
          maxEstimatedCostPerRequestUsd: policyDraft.maxEstimatedCostPerRequestUsd,
          maxP95LatencyMs: policyDraft.maxP95LatencyMs,
          minSampleSize: policyDraft.minSampleSize,
          requireStatisticalConfidence: policyDraft.requireStatisticalConfidence,
          requireHoldoutEvaluation: policyDraft.requireHoldoutEvaluation,
          requireHumanApproval: policyDraft.requireHumanApproval,
        }),
      });
      toast.success('Deployment regression policy updated.');
      setPolicyOpen(false);
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update policy.');
    }
  };

  const handleTestInfer = async () => {
    const pid = inferPromptId || state.productionVersions[0]?.promptId;
    if (!pid) return;
    setInferring(true);
    try {
      const res = await apiRequest<Record<string, unknown>>(
        `/v1/workspaces/${state.workspace.id}/infer`,
        {
          method: 'POST',
          body: JSON.stringify({ promptId: pid, input: inferInput }),
        }
      );
      setInferOutput(JSON.stringify(res, null, 2));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Inference failed.');
    } finally {
      setInferring(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Safe AI Deployment Center"
        description="Regression-gated release workflow enforcing locked hold-out evaluation, paired non-inferiority confidence bounds, mandatory safety checks, human approval, and instant rollback."
        actions={
          isOwner && policy && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setPolicyDraft({ ...policy });
                setPolicyOpen(true);
              }}
            >
              Configure Gate Policy
            </Button>
          )
        }
      />

      {policy && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <MetricTile label="Min Quality Floor" value={formatPct(policy.minQualityScore, 0)} />
          <MetricTile label="Max Regression" value={`-${(policy.maxRegressionMargin * 100).toFixed(1)} pp`} subtext="Lower 95% CI bound" />
          <MetricTile label="Min Safety Pass" value={formatPct(policy.minSafetyPassRate, 0)} subtext={policy.requireMandatorySafetyPass ? 'Mandatory ON' : 'Optional'} />
          <MetricTile label="Min Sample Size" value={`n >= ${policy.minSampleSize}`} subtext={policy.requireHoldoutEvaluation ? 'Hold-out required' : 'Any split'} />
          <MetricTile label="Max Cost / Req" value={formatUsd(policy.maxEstimatedCostPerRequestUsd, 4)} />
          <MetricTile label="Max P95 Latency" value={`${policy.maxP95LatencyMs} ms`} />
        </div>
      )}

      {/* Submit Candidate to Regression Gate */}
      {canSubmit && state.prompts.length > 0 && (
        <Panel className="p-5">
          <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-3">
            Submit Release Candidate to Regression Gate
          </h2>
          <form onSubmit={handleEvaluateGate} className="grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Prompt</label>
              <Select value={promptId} onChange={(e) => setPromptId(e.target.value)}>
                {state.prompts.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </Select>
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Candidate Version</label>
              <Select value={effectiveCandidatePvId} onChange={(e) => setCandidatePvId(e.target.value)}>
                {promptVersionsForPrompt.map((v) => (
                  <option key={v.id} value={v.id}>v{v.versionNumber} — {v.changeDescription.slice(0, 24)}</option>
                ))}
              </Select>
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Model</label>
              <Select value={modelId} onChange={(e) => setModelId(e.target.value)}>
                {activeModels.map((m) => (
                  <option key={m.id} value={m.modelId}>{m.displayName}</option>
                ))}
              </Select>
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Experiment Evidence</label>
              <Select value={holdoutExpId} onChange={(e) => setHoldoutExpId(e.target.value)}>
                <option value="">None (Will require evidence)</option>
                {state.experiments.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name} [{e.datasetSplit}]
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Safety Report</label>
              <Select value={safetyResultId} onChange={(e) => setSafetyResultId(e.target.value)}>
                <option value="">Auto-match latest</option>
                {state.safetyResults.map((s) => (
                  <option key={s.id} value={s.id}>
                    {formatPct(s.passRate)} ({s.mandatoryPassed ? 'Mandatory OK' : 'Mandatory FAIL'})
                  </option>
                ))}
              </Select>
            </div>
            <Button type="submit" variant="primary" disabled={submitting} className="w-full">
              <Rocket className="w-3.5 h-3.5" />
              <span>{submitting ? 'Checking...' : 'Evaluate Gate'}</span>
            </Button>
          </form>
        </Panel>
      )}

      {/* Deployment Candidates & Gate Audit Explanations */}
      {state.deployments.length === 0 ? (
        <EmptyState
          title="No deployment candidates submitted yet"
          description="Submit a candidate prompt version along with a hold-out experiment and safety suite report to run the automated non-inferiority regression gate."
        />
      ) : (
        <div className="space-y-4">
          {state.deployments.map((dep) => {
            const prompt = state.prompts.find((p) => p.id === dep.promptId);
            const candPv = state.promptVersions.find((v) => v.id === dep.candidatePromptVersionId);
            const isCurrentProd = state.productionVersions.some((pv) => pv.activeDeploymentId === dep.id);

            return (
              <Panel key={dep.id} className="p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                  <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {prompt?.name ?? dep.promptId} · Candidate v{candPv?.versionNumber ?? '?'}
                      </h3>
                      <StatusLabel
                        status={
                          dep.gateOutcome === 'approved'
                            ? 'success'
                            : dep.gateOutcome === 'blocked'
                              ? 'danger'
                              : 'warning'
                        }
                        label={`Gate: ${dep.gateOutcome.replace(/_/g, ' ')}`}
                      />
                      {isCurrentProd && (
                        <StatusLabel status="success" label="Active Internal Inference API" />
                      )}
                    </div>
                    <div className="mt-1 text-xs text-slate-500 font-mono">
                      Model: {dep.modelId} · Submitted by {dep.submittedByName} · {formatDateShort(dep.createdAt)} · Human Review: {dep.humanApprovalStatus}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {canApprove && dep.humanApprovalStatus === 'pending' && (
                      <Button
                        size="sm"
                        variant={dep.gateOutcome === 'approved' ? 'primary' : 'secondary'}
                        onClick={() => setDecisionTarget(dep)}
                      >
                        Review &amp; Decide
                      </Button>
                    )}
                    {isOwner && dep.humanApprovalStatus === 'approved' && !isCurrentProd && (
                      <Button size="sm" variant="secondary" onClick={() => void handleRollback(dep.id)}>
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Rollback Here</span>
                      </Button>
                    )}
                  </div>
                </div>

                {/* Detailed Gate Checks */}
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <th className="py-1.5 pr-3">Policy Criterion</th>
                        <th className="py-1.5 pr-3">Status</th>
                        <th className="py-1.5 pr-3">Measured</th>
                        <th className="py-1.5 pr-3">Required</th>
                        <th className="py-1.5">Explanation</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {dep.gateChecks.map((chk, i) => (
                        <tr key={i}>
                          <td className="py-2 pr-3 font-medium text-slate-900 dark:text-slate-100">{chk.criterion}</td>
                          <td className="py-2 pr-3">
                            <StatusLabel
                              status={chk.status === 'pass' ? 'success' : chk.status === 'fail' ? 'danger' : 'warning'}
                              label={chk.status}
                            />
                          </td>
                          <td className="py-2 pr-3 font-mono text-slate-700 dark:text-slate-300">{chk.measuredValue}</td>
                          <td className="py-2 pr-3 font-mono text-slate-500">{chk.requiredValue}</td>
                          <td className="py-2 text-slate-600 dark:text-slate-400">{chk.explanation}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap justify-between gap-2 pt-1">
                  <span>{dep.externalRolloutNote}</span>
                  {dep.approvedByName && (
                    <span>
                      Decision by {dep.approvedByName}: &ldquo;{dep.approvalComment}&rdquo;
                    </span>
                  )}
                </div>
              </Panel>
            );
          })}
        </div>
      )}

      {/* Versioned Inference API Tester & GitHub Actions Regression Gate Snippet */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Panel className="p-5 space-y-3">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Versioned Production Inference API Tester
          </h3>
          {state.productionVersions.length === 0 ? (
            <p className="text-xs text-slate-500">
              Approve a deployment candidate above to activate the versioned inference endpoint for that prompt.
            </p>
          ) : (
            <>
              <Select
                value={inferPromptId || state.productionVersions[0].promptId}
                onChange={(e) => setInferPromptId(e.target.value)}
              >
                {state.productionVersions.map((pv) => {
                  const pr = state.prompts.find((p) => p.id === pv.promptId);
                  return (
                    <option key={pv.id} value={pv.promptId}>
                      {pr?.name ?? pv.promptId} (Active: {pv.promptVersionId} · {pv.modelId})
                    </option>
                  );
                })}
              </Select>
              <Textarea rows={2} value={inferInput} onChange={(e) => setInferInput(e.target.value)} />
              <Button size="sm" variant="primary" disabled={inferring} onClick={() => void handleTestInfer()}>
                <Play className="w-3.5 h-3.5" />
                <span>{inferring ? 'Calling /api/v1/.../infer' : 'Invoke Versioned Inference API'}</span>
              </Button>
              {inferOutput && (
                <pre className="p-3 rounded bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] font-mono overflow-x-auto max-h-48">
                  {inferOutput}
                </pre>
              )}
            </>
          )}
        </Panel>

        <Panel className="p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-indigo-600" />
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              CI/CD Regression Gate API (GitHub Actions)
            </h3>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Returns HTTP 200 when the regression gate outcome is <code className="font-mono">approved</code> and HTTP 422 when blocked or requiring evidence.
          </p>
          <pre className="p-3 rounded bg-slate-950 text-slate-100 text-[11px] font-mono overflow-x-auto">
{`curl -fsS -X POST "$APP_URL/api/v1/workspaces/${state.workspace.id}/regression-gate" \\
  -H "Authorization: Bearer $PROMPTLAB_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"deploymentId": "${state.deployments[0]?.id ?? 'dep_xxx'}"}'`}
          </pre>
        </Panel>
      </div>

      {/* Human Approval Modal */}
      <Modal
        open={decisionTarget !== null}
        title="Authorized Human Release Decision"
        onClose={() => setDecisionTarget(null)}
      >
        {decisionTarget && (
          <div className="space-y-4">
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Gate outcome for candidate <code className="font-mono">{decisionTarget.candidatePromptVersionId}</code> is{' '}
              <strong className="text-slate-900 dark:text-slate-100">{decisionTarget.gateOutcome.replace(/_/g, ' ')}</strong>.
              {decisionTarget.gateOutcome !== 'approved' &&
                ' Promotion is locked while gate checks fail or lack evidence; you may reject this candidate.'}
            </p>
            <div>
              <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                Audit Trail Comment
              </label>
              <Textarea
                rows={3}
                value={decisionComment}
                onChange={(e) => setDecisionComment(e.target.value)}
                placeholder="Document justification for release approval or rejection..."
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="danger" onClick={() => void handleHumanDecision('reject')}>
                <X className="w-3.5 h-3.5" />
                <span>Reject</span>
              </Button>
              <Button
                variant="primary"
                disabled={decisionTarget.gateOutcome !== 'approved'}
                onClick={() => void handleHumanDecision('approve')}
              >
                <Check className="w-3.5 h-3.5" />
                <span>Approve &amp; Promote</span>
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Policy Modal */}
      <Modal
        open={policyOpen}
        title="Configure Deployment Regression Policy"
        onClose={() => setPolicyOpen(false)}
      >
        {policyDraft && (
          <form onSubmit={handleSavePolicy} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1">Min Quality (0–1)</label>
                <Input
                  type="number"
                  step="0.01"
                  min={0}
                  max={1}
                  value={policyDraft.minQualityScore}
                  onChange={(e) => setPolicyDraft({ ...policyDraft, minQualityScore: parseFloat(e.target.value) })}
                />
              </div>
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1">Max Regression Margin (0–0.5)</label>
                <Input
                  type="number"
                  step="0.005"
                  min={0}
                  max={0.5}
                  value={policyDraft.maxRegressionMargin}
                  onChange={(e) => setPolicyDraft({ ...policyDraft, maxRegressionMargin: parseFloat(e.target.value) })}
                />
              </div>
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1">Min Safety Pass Rate (0–1)</label>
                <Input
                  type="number"
                  step="0.01"
                  min={0}
                  max={1}
                  value={policyDraft.minSafetyPassRate}
                  onChange={(e) => setPolicyDraft({ ...policyDraft, minSafetyPassRate: parseFloat(e.target.value) })}
                />
              </div>
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1">Min Sample Size</label>
                <Input
                  type="number"
                  min={1}
                  value={policyDraft.minSampleSize}
                  onChange={(e) => setPolicyDraft({ ...policyDraft, minSampleSize: Number(e.target.value) })}
                />
              </div>
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1">Max Cost / Req ($)</label>
                <Input
                  type="number"
                  step="0.001"
                  value={policyDraft.maxEstimatedCostPerRequestUsd}
                  onChange={(e) => setPolicyDraft({ ...policyDraft, maxEstimatedCostPerRequestUsd: parseFloat(e.target.value) })}
                />
              </div>
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1">Max P95 Latency (ms)</label>
                <Input
                  type="number"
                  value={policyDraft.maxP95LatencyMs}
                  onChange={(e) => setPolicyDraft({ ...policyDraft, maxP95LatencyMs: Number(e.target.value) })}
                />
              </div>
            </div>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={policyDraft.requireHoldoutEvaluation}
                onChange={(e) => setPolicyDraft({ ...policyDraft, requireHoldoutEvaluation: e.target.checked })}
              />
              <span>Require locked hold-out split evaluation</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={policyDraft.requireMandatorySafetyPass}
                onChange={(e) => setPolicyDraft({ ...policyDraft, requireMandatorySafetyPass: e.target.checked })}
              />
              <span>Require all mandatory safety probes to pass</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setPolicyOpen(false)}>Cancel</Button>
              <Button type="submit" variant="primary">Save Policy</Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}

// ============================================================================
// PAGE 14: COST & LATENCY ANALYTICS
// ============================================================================

export function CostLatencyAnalyticsPage({
  state,
  onRefresh,
}: {
  state: WorkspaceStatePayload;
  onRefresh: () => Promise<void>;
}) {
  const isOwner = state.currentRole === 'owner';
  const [pareto, setPareto] = useState<{
    points: Array<{
      runId: string;
      label: string;
      modelId: string;
      qualityScore: number;
      costPerRequestUsd: number;
      avgLatencyMs: number;
      p95LatencyMs: number;
      failureRate: number;
      isMock: boolean;
      paretoOptimal: boolean;
    }>;
    overallAvgLatencyMs: number;
    overallP95LatencyMs: number;
  }>({ points: [], overallAvgLatencyMs: 0, overallP95LatencyMs: 0 });

  useEffect(() => {
    apiRequest<typeof pareto>(`/workspaces/${state.workspace.id}/analytics/pareto`)
      .then(setPareto)
      .catch(() => {});
  }, [state.workspace.id, state.experimentRuns.length]);

  const totalIn = state.modelResponses.reduce((a, r) => a + r.inputTokens, 0);
  const totalOut = state.modelResponses.reduce((a, r) => a + r.outputTokens, 0);
  const totalCost = state.modelResponses.reduce((a, r) => a + r.estimatedCostUsd, 0);
  const successCount = state.modelResponses.filter((r) => r.status === 'success').length;
  const failureRate =
    state.modelResponses.length > 0
      ? (state.modelResponses.length - successCount) / state.modelResponses.length
      : 0;
  const costPerSuccess = successCount > 0 ? totalCost / successCount : 0;

  const modelCostBars = useMemo(() => {
    const map = new Map<string, { model: string; cost: number; latencySum: number; count: number }>();
    for (const r of state.modelResponses) {
      const e = map.get(r.modelId) ?? { model: r.modelId, cost: 0, latencySum: 0, count: 0 };
      e.cost += r.estimatedCostUsd;
      e.latencySum += r.latencyMs;
      e.count++;
      map.set(r.modelId, e);
    }
    return Array.from(map.values()).map((m) => ({
      model: m.model.slice(0, 18),
      costUsd: Number(m.cost.toFixed(6)),
      avgLatencyMs: Math.round(m.latencySum / m.count),
    }));
  }, [state.modelResponses]);

  const handleUpdatePricing = async (
    modelConfigId: string,
    inputCostPer1MTokens: number,
    outputCostPer1MTokens: number
  ) => {
    try {
      await apiRequest(`/workspaces/${state.workspace.id}/models/${modelConfigId}/pricing`, {
        method: 'PATCH',
        body: JSON.stringify({
          inputCostPer1MTokens,
          outputCostPer1MTokens,
          currency: 'USD',
          pricingDate: new Date().toISOString().slice(0, 10),
        }),
      });
      toast.success('Updated model pricing rate card.');
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Pricing update failed.');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Cost & Latency Analytics"
        description="Operational token accounting, P95 latency telemetry, failure-adjusted cost per successful response, and empirical Pareto-frontier efficiency analysis."
      />

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <MetricTile label="Input Tokens" value={totalIn.toLocaleString()} />
        <MetricTile label="Output Tokens" value={totalOut.toLocaleString()} />
        <MetricTile label="Estimated Spend" value={formatUsd(totalCost, 5)} subtext="Estimate ≠ provider billing" />
        <MetricTile label="Cost / Success" value={formatUsd(costPerSuccess, 6)} subtext={`Failure rate ${formatPct(failureRate)}`} />
        <MetricTile label="Avg Latency" value={`${Math.round(pareto.overallAvgLatencyMs)} ms`} />
        <MetricTile label="P95 Latency" value={`${Math.round(pareto.overallP95LatencyMs)} ms`} />
      </div>

      {pareto.points.length === 0 ? (
        <EmptyState
          title="No operational cost or latency data yet"
          description="Execute experiments or Studio runs to populate Pareto quality-versus-cost frontiers and model latency distributions."
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Panel className="p-5">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-1">
              Quality vs. Cost Pareto Frontier
            </h3>
            <p className="text-[11px] text-slate-500 mb-4">
              Indigo points lie on the empirical Pareto frontier (no tested variant achieves higher quality at equal or lower cost &amp; latency).
            </p>
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart>
                  <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} />
                  <XAxis
                    type="number"
                    dataKey="costPerRequestUsd"
                    name="Est. Cost/Req ($)"
                    tick={{ fontSize: 11 }}
                  />
                  <YAxis
                    type="number"
                    dataKey="qualityPct"
                    name="Quality (%)"
                    domain={[0, 100]}
                    unit="%"
                    tick={{ fontSize: 11 }}
                  />
                  <ZAxis range={[60, 120]} />
                  <Tooltip cursor={{ strokeDasharray: '3 3' }} />
                  <Scatter
                    name="Pareto Efficient"
                    data={pareto.points
                      .filter((p) => p.paretoOptimal)
                      .map((p) => ({ ...p, qualityPct: Number((p.qualityScore * 100).toFixed(1)) }))}
                    fill="#4f46e5"
                  />
                  <Scatter
                    name="Dominated Runs"
                    data={pareto.points
                      .filter((p) => !p.paretoOptimal)
                      .map((p) => ({ ...p, qualityPct: Number((p.qualityScore * 100).toFixed(1)) }))}
                    fill="#94a3b8"
                  />
                </ScatterChart>
              </ResponsiveContainer>
            </div>
          </Panel>

          <Panel className="p-5">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-1">
              Average Latency by Model (ms)
            </h3>
            <p className="text-[11px] text-slate-500 mb-4">
              Observed end-to-end execution latency across persisted runs
            </p>
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={modelCostBars}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} />
                  <XAxis dataKey="model" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} unit="ms" />
                  <Tooltip />
                  <Bar dataKey="avgLatencyMs" name="Avg Latency (ms)" fill="#0f766e" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Panel>
        </div>
      )}

      {/* Configurable Model Pricing Table */}
      <Panel className="p-5 space-y-3">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
          Configurable Model Pricing Rate Card (USD per 1M Tokens)
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2 pr-3">Model</th>
                <th className="py-2 pr-3">Provider</th>
                <th className="py-2 pr-3 text-right">Input $/1M</th>
                <th className="py-2 pr-3 text-right">Output $/1M</th>
                <th className="py-2 pr-3">Pricing Date</th>
                {isOwner && <th className="py-2 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {state.modelConfigurations
                .filter((m) => m.status === 'active')
                .map((m) => (
                  <PricingRow
                    key={m.id}
                    model={m}
                    isOwner={isOwner}
                    onSave={handleUpdatePricing}
                  />
                ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}

function PricingRow({
  model,
  isOwner,
  onSave,
}: {
  model: WorkspaceStatePayload['modelConfigurations'][number];
  isOwner: boolean;
  onSave: (id: string, inRate: number, outRate: number) => Promise<void>;
}) {
  const [inRate, setInRate] = useState(model.inputCostPer1MTokens);
  const [outRate, setOutRate] = useState(model.outputCostPer1MTokens);
  return (
    <tr>
      <td className="py-2 pr-3 font-medium text-slate-900 dark:text-slate-100">{model.displayName}</td>
      <td className="py-2 pr-3 font-mono text-slate-500">{model.provider}</td>
      <td className="py-2 pr-3 text-right">
        {isOwner ? (
          <Input
            type="number"
            step="0.01"
            className="w-24 ml-auto text-right font-mono text-xs py-1"
            value={inRate}
            onChange={(e) => setInRate(parseFloat(e.target.value) || 0)}
          />
        ) : (
          <span className="font-mono">${model.inputCostPer1MTokens}</span>
        )}
      </td>
      <td className="py-2 pr-3 text-right">
        {isOwner ? (
          <Input
            type="number"
            step="0.01"
            className="w-24 ml-auto text-right font-mono text-xs py-1"
            value={outRate}
            onChange={(e) => setOutRate(parseFloat(e.target.value) || 0)}
          />
        ) : (
          <span className="font-mono">${model.outputCostPer1MTokens}</span>
        )}
      </td>
      <td className="py-2 pr-3 font-mono text-slate-500">{model.pricingDate}</td>
      {isOwner && (
        <td className="py-2 text-right">
          <Button size="sm" variant="secondary" onClick={() => void onSave(model.id, inRate, outRate)}>
            Update
          </Button>
        </td>
      )}
    </tr>
  );
}

// ============================================================================
// PAGE 15: REPORTS & EXPORTS
// ============================================================================

export function ReportsExportsPage({ state }: { state: WorkspaceStatePayload }) {
  const [experimentId, setExperimentId] = useState(state.experiments[0]?.id ?? 'all');
  const [modelFilter, setModelFilter] = useState('all');

  const selectedExperiments = useMemo(() => {
    return state.experiments.filter((e) => {
      if (experimentId !== 'all' && e.id !== experimentId) return false;
      if (modelFilter !== 'all' && !e.modelIds.includes(modelFilter)) return false;
      return true;
    });
  }, [state.experiments, experimentId, modelFilter]);

  const exportPayload = useMemo(() => {
    const expIds = new Set(selectedExperiments.map((e) => e.id));
    return {
      generatedAt: new Date().toISOString(),
      workspace: { id: state.workspace.id, name: state.workspace.name },
      reproducibilityNote:
        'Export contains workspace-scoped prompts, dataset snapshot identifiers, evaluation scores, statistical confidence intervals, safety summaries, and deployment decisions. Private API keys are never included.',
      experiments: selectedExperiments,
      runs: state.experimentRuns.filter((r) => expIds.has(r.experimentId)),
      statisticalResults: state.statisticalResults.filter((s) => expIds.has(s.experimentId)),
      safetyResults: state.safetyResults,
      deployments: state.deployments,
      responses: state.modelResponses.filter((r) => r.experimentId && expIds.has(r.experimentId)),
    };
  }, [selectedExperiments, state]);

  const downloadJson = () => {
    const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `promptlab_report_${state.workspace.slug}_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('Exported reproducible JSON report.');
  };

  const downloadCsv = () => {
    const rows = exportPayload.responses.map((r) => {
      const sc = state.evaluationScores.find((s) => s.modelResponseId === r.id);
      return {
        experimentId: r.experimentId,
        promptVersionId: r.promptVersionId,
        modelId: r.modelId,
        isMock: r.isMock,
        repetition: r.repetitionNumber,
        input: r.inputSnapshot,
        expectedOutput: r.groundTruthOutput,
        generatedResponse: r.generatedResponse,
        overallScore: sc?.overallScore ?? '',
        passed: sc?.passed ?? '',
        status: r.status,
        totalTokens: r.totalTokens,
        estimatedCostUsd: r.estimatedCostUsd,
        latencyMs: r.latencyMs,
        createdAt: r.createdAt,
      };
    });
    const csv = Papa.unparse(rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `promptlab_responses_${state.workspace.slug}_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${rows.length} evaluated row(s) to CSV.`);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Reports & Exports"
        description="Generate reproducible CSV, JSON, and print/PDF-ready scientific experiment & governance reports scoped strictly to the current workspace."
        actions={
          <div className="flex items-center gap-2 no-print">
            <Button variant="secondary" size="sm" onClick={downloadCsv}>
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </Button>
            <Button variant="secondary" size="sm" onClick={downloadJson}>
              <Download className="w-3.5 h-3.5" />
              <span>Export JSON</span>
            </Button>
            <Button variant="primary" size="sm" onClick={() => window.print()}>
              <Printer className="w-3.5 h-3.5" />
              <span>Print / Save PDF</span>
            </Button>
          </div>
        }
      />

      <Panel className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 no-print">
        <div>
          <label className="block text-xs text-slate-500 mb-1">Filter by Experiment</label>
          <Select value={experimentId} onChange={(e) => setExperimentId(e.target.value)}>
            <option value="all">All Workspace Experiments ({state.experiments.length})</option>
            {state.experiments.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name} ({e.datasetSplit})
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label className="block text-xs text-slate-500 mb-1">Filter by Model</label>
          <Select value={modelFilter} onChange={(e) => setModelFilter(e.target.value)}>
            <option value="all">All Models</option>
            {state.modelConfigurations
              .filter((m) => m.status === 'active')
              .map((m) => (
                <option key={m.id} value={m.modelId}>
                  {m.displayName}
                </option>
              ))}
          </Select>
        </div>
      </Panel>

      {/* Print-Friendly Report Preview */}
      <Panel className="p-6 space-y-6">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-4">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            PromptLab AI Reproducible Evaluation Report — {state.workspace.name}
          </h2>
          <p className="text-xs text-slate-500 mt-1 font-mono">
            Generated: {new Date().toLocaleString()} · Experiments: {selectedExperiments.length} · Evaluated Responses: {exportPayload.responses.length} · Safety Reports: {state.safetyResults.length}
          </p>
        </div>

        <div className="space-y-3">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Statistical Comparisons Included
          </h3>
          {exportPayload.statisticalResults.length === 0 ? (
            <p className="text-xs text-slate-500">No statistical comparisons match the selected filter.</p>
          ) : (
            <div className="space-y-2">
              {exportPayload.statisticalResults.map((sr) => (
                <div key={sr.id} className="p-3 rounded border border-slate-200 dark:border-slate-800 text-xs">
                  <div className="font-mono font-medium">
                    {sr.modelId} · Outcome: {sr.outcome} · Δ {(sr.absoluteImprovement * 100).toFixed(2)} pp · 95% CI [{(sr.pairedDiffCi[0] * 100).toFixed(2)}, {(sr.pairedDiffCi[1] * 100).toFixed(2)}] · p = {sr.adjustedPValue.toFixed(4)}
                  </div>
                  <p className="mt-1 text-slate-600 dark:text-slate-400">{sr.explanation}</p>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-2">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Deployment Gate Decisions
          </h3>
          {state.deployments.length === 0 ? (
            <p className="text-xs text-slate-500">No deployment decisions recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {state.deployments.slice(0, 8).map((d) => (
                <div key={d.id} className="p-2.5 rounded border border-slate-200 dark:border-slate-800 text-xs font-mono">
                  {d.id} · Candidate {d.candidatePromptVersionId} · Gate: {d.gateOutcome} · Human: {d.humanApprovalStatus} · Release: {d.releaseStatus}
                </div>
              ))}
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}

// ============================================================================
// PAGE 16: WORKSPACE MANAGEMENT & RBAC
// ============================================================================

export function WorkspaceManagementPage({
  state,
  onRefresh,
}: {
  state: WorkspaceStatePayload;
  onRefresh: () => Promise<void>;
}) {
  const isOwner = state.currentRole === 'owner';
  const [addOpen, setAddOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<WorkspaceRole>('ai_engineer');
  const [saving, setSaving] = useState(false);

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/workspaces/${state.workspace.id}/members`, {
        method: 'POST',
        body: JSON.stringify({ email, displayName, role, password }),
      });
      toast.success(`Added ${displayName} as ${role.replace('_', ' ')}.`);
      setAddOpen(false);
      setEmail('');
      setDisplayName('');
      setPassword('');
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add member.');
    } finally {
      setSaving(false);
    }
  };

  const handleRoleChange = async (memberId: string, nextRole: WorkspaceRole) => {
    try {
      await apiRequest(`/workspaces/${state.workspace.id}/members/${memberId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      toast.success('Updated member role.');
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update role.');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Workspace Management & RBAC"
        description="Manage isolated workspace membership and server-enforced Role-Based Access Control."
        actions={
          isOwner && (
            <Button variant="primary" size="sm" onClick={() => setAddOpen(true)}>
              <UserPlus className="w-3.5 h-3.5" />
              <span>Add Team Member</span>
            </Button>
          )
        }
      />

      <Panel className="overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-900 dark:text-slate-100">
          Workspace Members ({state.members.length})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2.5 px-4">Member</th>
                <th className="py-2.5 px-3">Email</th>
                <th className="py-2.5 px-3">Role</th>
                <th className="py-2.5 px-4">Joined</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {state.members.map((m) => (
                <tr key={m.id}>
                  <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">{m.displayName}</td>
                  <td className="py-3 px-3 font-mono text-slate-600 dark:text-slate-400">{m.email}</td>
                  <td className="py-3 px-3">
                    {isOwner ? (
                      <Select
                        className="w-40 py-1 text-xs"
                        value={m.role}
                        onChange={(e) => void handleRoleChange(m.id, e.target.value as WorkspaceRole)}
                      >
                        <option value="owner">Workspace Owner</option>
                        <option value="ai_engineer">AI Engineer</option>
                        <option value="reviewer">Reviewer</option>
                        <option value="viewer">Viewer</option>
                      </Select>
                    ) : (
                      <span className="capitalize font-mono">{m.role.replace('_', ' ')}</span>
                    )}
                  </td>
                  <td className="py-3 px-4 font-mono text-slate-500">{formatDateShort(m.joinedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel className="p-5">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-3">
          Server-Enforced Role Permission Matrix
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          {[
            ['Workspace Owner', 'Full configuration, member RBAC, policy updates, deployment approvals & rollbacks, audit review.'],
            ['AI Engineer', 'Create prompts & immutable versions, manage datasets, run experiments, safety suites & submit candidates.'],
            ['Reviewer', 'Inspect evaluation & safety reports, submit human evaluations, approve or reject gated deployments.'],
            ['Viewer', 'Read-only access to workspace dashboards, results, statistics, and authorized reports.'],
          ].map(([rTitle, desc]) => (
            <div key={rTitle} className="p-3 rounded border border-slate-200 dark:border-slate-800">
              <div className="font-semibold text-slate-900 dark:text-slate-100">{rTitle}</div>
              <p className="mt-1 text-slate-600 dark:text-slate-400 leading-relaxed">{desc}</p>
            </div>
          ))}
        </div>
      </Panel>

      <Modal open={addOpen} title="Provision Team Member" onClose={() => setAddOpen(false)}>
        <form onSubmit={handleAddMember} className="space-y-3">
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Full Name</label>
            <Input required value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Jordan Lee" />
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Work Email</label>
            <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="jordan@company.com" />
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Initial Password (min 8 chars)</label>
            <Input type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Workspace Role</label>
            <Select value={role} onChange={(e) => setRole(e.target.value as WorkspaceRole)}>
              <option value="ai_engineer">AI Engineer</option>
              <option value="reviewer">Reviewer</option>
              <option value="viewer">Viewer</option>
              <option value="owner">Workspace Owner</option>
            </Select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setAddOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? 'Adding...' : 'Add Member'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// ============================================================================
// PAGE 17: AUDIT LOGS
// ============================================================================

export function AuditLogsPage({ state }: { state: WorkspaceStatePayload }) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return state.auditLogs.filter(
      (l) =>
        !q ||
        l.summary.toLowerCase().includes(q) ||
        l.action.toLowerCase().includes(q) ||
        l.actorName.toLowerCase().includes(q)
    );
  }, [state.auditLogs, query]);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Immutable Audit Logs"
        description="Chronological workspace governance trail recording prompt mutations, dataset snapshots, safety runs, RBAC changes, and release approvals."
      />
      <Input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Filter audit logs by actor, action, or summary..."
      />
      <Panel className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-slate-500">
                <th className="py-2.5 px-4">Timestamp</th>
                <th className="py-2.5 px-3">Actor &amp; Role</th>
                <th className="py-2.5 px-3">Action</th>
                <th className="py-2.5 px-4">Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filtered.map((log) => (
                <tr key={log.id}>
                  <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                    {formatDateShort(log.createdAt)}
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    <span className="font-medium text-slate-900 dark:text-slate-100">{log.actorName}</span>
                    <span className="text-slate-400"> · {log.actorRole}</span>
                  </td>
                  <td className="py-2.5 px-3 font-mono text-indigo-700 dark:text-indigo-400 whitespace-nowrap">
                    {log.action}
                  </td>
                  <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">{log.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}

// ============================================================================
// PAGE 18: SETTINGS
// ============================================================================

export function SettingsPage({
  state,
  user,
  onUserUpdated,
  onRefresh,
}: {
  state: WorkspaceStatePayload;
  user: PublicUser;
  onUserUpdated: (u: PublicUser) => void;
  onRefresh: () => Promise<void>;
}) {
  const isOwner = state.currentRole === 'owner';
  const [displayName, setDisplayName] = useState(user.displayName);
  const [alpha, setAlpha] = useState(state.settings?.defaultAlpha ?? 0.05);
  const [minDelta, setMinDelta] = useState(state.settings?.defaultMinPracticalDelta ?? 0.02);
  const [bootIter, setBootIter] = useState(state.settings?.defaultBootstrapIterations ?? 2000);
  const [seed, setSeed] = useState(state.settings?.defaultSeed ?? 42);
  const [concurrency, setConcurrency] = useState(state.settings?.defaultMaxConcurrency ?? 4);

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const updated = await authApi.updateProfile(displayName);
      onUserUpdated(updated);
      toast.success('User profile updated.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Profile update failed.');
    }
  };

  const saveWorkspaceSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest(`/workspaces/${state.workspace.id}/settings`, {
        method: 'PATCH',
        body: JSON.stringify({
          defaultAlpha: alpha,
          defaultMinPracticalDelta: minDelta,
          defaultBootstrapIterations: bootIter,
          defaultSeed: seed,
          defaultMaxConcurrency: concurrency,
        }),
      });
      toast.success('Statistical and execution defaults saved.');
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save settings.');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Settings & Provider Registry"
        description="Configure your profile, default statistical significance thresholds, and inspect server-side LLM provider adapter availability."
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Panel className="p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">User Profile</h2>
          <form onSubmit={saveProfile} className="space-y-3">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Email</label>
              <Input disabled value={user.email} />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Display Name</label>
              <Input required value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
            </div>
            <Button type="submit" variant="primary" size="sm">
              Update Profile
            </Button>
          </form>
        </Panel>

        <Panel className="p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Statistical &amp; Execution Defaults
          </h2>
          <form onSubmit={saveWorkspaceSettings} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-500 mb-1">Significance α</label>
                <Input
                  type="number"
                  step="0.01"
                  disabled={!isOwner}
                  value={alpha}
                  onChange={(e) => setAlpha(parseFloat(e.target.value))}
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Min Practical Delta</label>
                <Input
                  type="number"
                  step="0.005"
                  disabled={!isOwner}
                  value={minDelta}
                  onChange={(e) => setMinDelta(parseFloat(e.target.value))}
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Bootstrap Iterations</label>
                <Input
                  type="number"
                  disabled={!isOwner}
                  value={bootIter}
                  onChange={(e) => setBootIter(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Default Seed</label>
                <Input
                  type="number"
                  disabled={!isOwner}
                  value={seed}
                  onChange={(e) => setSeed(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Max Concurrency</label>
                <Input
                  type="number"
                  min={1}
                  max={8}
                  disabled={!isOwner}
                  value={concurrency}
                  onChange={(e) => setConcurrency(Number(e.target.value))}
                />
              </div>
            </div>
            {isOwner && (
              <Button type="submit" variant="primary" size="sm">
                Save Workspace Defaults
              </Button>
            )}
          </form>
        </Panel>
      </div>

      {/* Unified LLM Provider Architecture Registry */}
      <Panel className="p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Unified LLM Provider Registry
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Private provider credentials stay strictly on the server via environment variables and are never exposed to client bundles. Unimplemented external adapters are explicitly labelled as not connected.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2 pr-3">Model / Adapter</th>
                <th className="py-2 pr-3">Provider</th>
                <th className="py-2 pr-3">Availability</th>
                <th className="py-2">Capabilities</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {state.modelConfigurations.map((m) => {
                const isLiveGemini = m.provider === 'gemini';
                const statusKind =
                  m.status === 'not_configured_adapter'
                    ? 'neutral'
                    : isLiveGemini && !state.providerStatus.geminiConfigured
                      ? 'warning'
                      : 'success';
                const statusText =
                  m.status === 'not_configured_adapter'
                    ? 'Extensible Adapter (Not Connected)'
                    : isLiveGemini && !state.providerStatus.geminiConfigured
                      ? 'Awaiting Server GEMINI_API_KEY'
                      : m.isMock
                        ? 'Active (Offline Deterministic)'
                        : 'Active (Server-Side Gemini)';
                return (
                  <tr key={m.id}>
                    <td className="py-2.5 pr-3 font-medium text-slate-900 dark:text-slate-100">{m.displayName}</td>
                    <td className="py-2.5 pr-3 font-mono text-slate-500">{m.provider}</td>
                    <td className="py-2.5 pr-3">
                      <StatusLabel status={statusKind} label={statusText} />
                    </td>
                    <td className="py-2.5 text-slate-500">
                      {[
                        m.supportsThinkingLevel && 'ThinkingLevel',
                        m.supportsTemperature && 'Temperature',
                        m.supportsJsonSchema && 'JSON Schema',
                        m.supportsSeed && 'Seed',
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Adapter Interface'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
