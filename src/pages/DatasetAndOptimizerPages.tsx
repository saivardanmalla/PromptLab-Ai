import React, { useMemo, useState } from 'react';
import Papa from 'papaparse';
import { Download, Upload, Plus, Lock, Sparkles, Check, Database } from 'lucide-react';
import { toast } from 'sonner';
import type {
  DatasetSplit,
  DatasetTaskType,
  PromptOptimizationSuggestion,
  PromptVersion,
} from '../shared/types';
import { apiRequest, type WorkspaceStatePayload } from '../lib/api';
import { computeSideBySideDiff } from '../lib/diff';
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
} from '../components/ui/Primitives';

// ============================================================================
// PAGE 5: DATASET MANAGER
// ============================================================================

export function DatasetManagerPage({
  state,
  onRefresh,
}: {
  state: WorkspaceStatePayload;
  onRefresh: () => Promise<void>;
}) {
  const canEdit = state.currentRole === 'owner' || state.currentRole === 'ai_engineer';
  const [selectedDatasetId, setSelectedDatasetId] = useState<string>('');
  const [splitFilter, setSplitFilter] = useState<'all' | DatasetSplit>('all');
  const [searchItem, setSearchItem] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [loadingDemos, setLoadingDemos] = useState(false);

  // Create / Import modal state
  const [dsName, setDsName] = useState('');
  const [dsDesc, setDsDesc] = useState('');
  const [taskType, setTaskType] = useState<DatasetTaskType>('classification');
  const [trainRatio, setTrainRatio] = useState(60);
  const [devRatio, setDevRatio] = useState(20);
  const [holdoutRatio, setHoldoutRatio] = useState(20);
  const [seed, setSeed] = useState(42);
  const [stratified, setStratified] = useState(true);
  const [rawJsonOrCsv, setRawJsonOrCsv] = useState(
    'input,expectedOutput,groundTruthLabel,category,difficulty\n"Invoice #1042 billed twice","billing","billing","billing","easy"\n"Webhook returns HTTP 500","technical_issue","technical_issue","technical_issue","easy"\n"Need SSO reset link","account_access","account_access","account_access","medium"\n"Add dark mode export","feature_request","feature_request","feature_request","easy"\n"Refund for duplicate charge","billing","billing","billing","medium"'
  );
  const [importMode, setImportMode] = useState<'csv' | 'json'>('csv');
  const [creating, setCreating] = useState(false);

  const activeDataset =
    state.datasets.find((d) => d.id === selectedDatasetId) ?? state.datasets[0] ?? null;

  const activeVersion = activeDataset
    ? state.datasetVersions.find((v) => v.id === activeDataset.latestVersionId) ?? null
    : null;

  const items = useMemo(() => {
    if (!activeVersion) return [];
    const q = searchItem.trim().toLowerCase();
    return state.datasetItems.filter((i) => {
      if (i.datasetVersionId !== activeVersion.id) return false;
      if (splitFilter !== 'all' && i.split !== splitFilter) return false;
      if (
        q &&
        !i.input.toLowerCase().includes(q) &&
        !i.expectedOutput.toLowerCase().includes(q) &&
        !i.category.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [state.datasetItems, activeVersion, splitFilter, searchItem]);

  const handleLoadDemos = async () => {
    setLoadingDemos(true);
    try {
      const res = await apiRequest<{ count: number }>(
        `/workspaces/${state.workspace.id}/datasets/load-demos`,
        { method: 'POST' }
      );
      if (res.count === 0) {
        toast.info('All 5 demonstration datasets are already loaded in this workspace.');
      } else {
        toast.success(`Loaded ${res.count} labelled demonstration dataset(s).`);
      }
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load demo datasets.');
    } finally {
      setLoadingDemos(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? '');
      setRawJsonOrCsv(text);
      if (file.name.toLowerCase().endsWith('.json')) setImportMode('json');
      else setImportMode('csv');
      if (!dsName) setDsName(file.name.replace(/\.(csv|json)$/i, ''));
      toast.success(`Loaded file "${file.name}" into import editor.`);
    };
    reader.readAsText(file);
  };

  const handleCreateDataset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (trainRatio + devRatio + holdoutRatio !== 100) {
      toast.error('Train + Dev + Holdout split percentages must equal 100%.');
      return;
    }

    let parsedItems: Array<{
      input: string;
      expectedOutput: string;
      groundTruthLabel?: string;
      category: string;
      difficulty: 'easy' | 'medium' | 'hard';
    }> = [];

    try {
      if (importMode === 'csv') {
        const res = Papa.parse<Record<string, string>>(rawJsonOrCsv.trim(), {
          header: true,
          skipEmptyLines: true,
        });
        if (res.errors.length > 0 && res.data.length === 0) {
          throw new Error(res.errors[0].message);
        }
        parsedItems = res.data.map((row) => ({
          input: String(row.input ?? row.text ?? row.prompt ?? '').trim(),
          expectedOutput: String(row.expectedOutput ?? row.expected ?? row.output ?? row.label ?? '').trim(),
          groundTruthLabel: row.groundTruthLabel || row.label || undefined,
          category: String(row.category ?? 'general').trim() || 'general',
          difficulty:
            row.difficulty === 'easy' || row.difficulty === 'hard' ? row.difficulty : 'medium',
        }));
      } else {
        const arr = JSON.parse(rawJsonOrCsv) as Array<Record<string, unknown>>;
        if (!Array.isArray(arr)) throw new Error('JSON must be an array of dataset items.');
        parsedItems = arr.map((row) => ({
          input: String(row.input ?? row.text ?? '').trim(),
          expectedOutput: String(row.expectedOutput ?? row.expected ?? '').trim(),
          groundTruthLabel:
            typeof row.groundTruthLabel === 'string'
              ? row.groundTruthLabel
              : typeof row.label === 'string'
                ? row.label
                : undefined,
          category: typeof row.category === 'string' ? row.category : 'general',
          difficulty:
            row.difficulty === 'easy' || row.difficulty === 'hard' ? row.difficulty : 'medium',
        }));
      }
    } catch (err) {
      toast.error(`Schema validation failed: ${err instanceof Error ? err.message : 'Invalid format'}`);
      return;
    }

    if (parsedItems.length === 0) {
      toast.error('At least 1 valid dataset item is required.');
      return;
    }

    setCreating(true);
    try {
      await apiRequest(`/workspaces/${state.workspace.id}/datasets`, {
        method: 'POST',
        body: JSON.stringify({
          name: dsName,
          description: dsDesc,
          taskType,
          splitConfig: { trainRatio, devRatio, holdoutRatio, seed, stratified },
          items: parsedItems,
        }),
      });
      toast.success(`Created immutable dataset "${dsName}" (${parsedItems.length} items).`);
      setCreateOpen(false);
      setDsName('');
      setDsDesc('');
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create dataset.');
    } finally {
      setCreating(false);
    }
  };

  const handleExportCsv = () => {
    if (!activeDataset) return;
    const csv = Papa.unparse(
      items.map((i) => ({
        id: i.id,
        split: i.split,
        input: i.input,
        expectedOutput: i.expectedOutput,
        groundTruthLabel: i.groundTruthLabel ?? '',
        category: i.category,
        difficulty: i.difficulty,
      }))
    );
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeDataset.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${splitFilter}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Dataset Manager"
        description="Versioned evaluation datasets with CSV/JSON import, duplicate & missing-label diagnostics, deterministic stratified 60/20/20 splits, and locked hold-out protection."
        actions={
          <>
            {canEdit && (
              <>
                <Button variant="secondary" size="sm" disabled={loadingDemos} onClick={() => void handleLoadDemos()}>
                  <Database className="w-3.5 h-3.5" />
                  <span>{loadingDemos ? 'Loading...' : 'Load 5 Demo Datasets'}</span>
                </Button>
                <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                  <Plus className="w-3.5 h-3.5" />
                  <span>Import / Create Dataset</span>
                </Button>
              </>
            )}
          </>
        }
      />

      {state.datasets.length === 0 ? (
        <EmptyState
          title="No datasets in this workspace"
          description="Import a CSV or JSON file, create a dataset manually, or load the 5 labelled demonstration datasets."
          action={
            canEdit && (
              <>
                <Button variant="primary" onClick={() => void handleLoadDemos()}>
                  Load 5 Demo Datasets
                </Button>
                <Button variant="secondary" onClick={() => setCreateOpen(true)}>
                  Import CSV / JSON
                </Button>
              </>
            )
          }
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Dataset Catalog Sidebar */}
          <Panel className="lg:col-span-4 p-4 space-y-2">
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 pb-2 border-b border-slate-200 dark:border-slate-800">
              Datasets ({state.datasets.length})
            </div>
            <div className="space-y-1.5 max-h-[600px] overflow-y-auto">
              {state.datasets.map((ds) => {
                const selected = ds.id === activeDataset?.id;
                return (
                  <button
                    key={ds.id}
                    type="button"
                    onClick={() => setSelectedDatasetId(ds.id)}
                    className={`w-full text-left p-3 rounded-md border transition-colors cursor-pointer ${
                      selected
                        ? 'border-indigo-500 bg-indigo-50/60 dark:bg-indigo-950/40'
                        : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {ds.name}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      {ds.taskType} · {ds.itemCount} items · v{ds.latestVersionNumber}
                      {ds.isDemo ? ' · Demo Dataset' : ''}
                    </div>
                  </button>
                );
              })}
            </div>
          </Panel>

          {/* Selected Dataset Details & Split Inspector */}
          {activeDataset && activeVersion && (
            <div className="lg:col-span-8 space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <MetricTile label="Total Items" value={activeVersion.itemCount} subtext={`Seed ${activeVersion.splitConfig.seed}`} />
                <MetricTile label="Train Split" value={activeVersion.trainCount} subtext={`${activeVersion.splitConfig.trainRatio}% target`} />
                <MetricTile label="Dev Split" value={activeVersion.devCount} subtext={`${activeVersion.splitConfig.devRatio}% target`} />
                <MetricTile
                  label="Locked Hold-out"
                  value={activeVersion.holdoutCount}
                  subtext="Blocked from optimizer"
                  tone="positive"
                />
                <MetricTile
                  label="Data Quality"
                  value={`${activeVersion.duplicateCount} dup`}
                  subtext={`${activeVersion.missingLabelCount} missing labels`}
                  tone={activeVersion.duplicateCount > 0 || activeVersion.missingLabelCount > 0 ? 'warning' : 'neutral'}
                />
              </div>

              <Panel className="p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {activeDataset.name}
                      </h2>
                      <span className="inline-flex items-center gap-1 text-[11px] font-mono text-emerald-700 dark:text-emerald-400">
                        <Lock className="w-3 h-3" /> Hold-out Locked
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {activeDataset.description}
                    </p>
                  </div>
                  <Button size="sm" variant="secondary" onClick={handleExportCsv}>
                    <Download className="w-3.5 h-3.5" />
                    <span>Export CSV</span>
                  </Button>
                </div>

                <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
                  <Input
                    value={searchItem}
                    onChange={(e) => setSearchItem(e.target.value)}
                    placeholder="Search input, expected output, or category..."
                  />
                  <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md shrink-0">
                    {(['all', 'train', 'dev', 'holdout'] as const).map((sp) => (
                      <button
                        key={sp}
                        type="button"
                        onClick={() => setSplitFilter(sp)}
                        className={`px-2.5 py-1 text-xs font-medium rounded capitalize cursor-pointer ${
                          splitFilter === sp
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {sp}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-white dark:bg-slate-900">
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <th className="py-2 pr-3 font-medium">Split</th>
                        <th className="py-2 pr-3 font-medium">Input</th>
                        <th className="py-2 pr-3 font-medium">Expected Output / Label</th>
                        <th className="py-2 font-medium">Category · Difficulty</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {items.map((item) => (
                        <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-2 pr-3 font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 whitespace-nowrap">
                            {item.split}
                          </td>
                          <td className="py-2 pr-3 max-w-sm text-slate-800 dark:text-slate-200">
                            {item.input || <span className="italic text-slate-400">(empty input)</span>}
                          </td>
                          <td className="py-2 pr-3 max-w-xs font-mono text-slate-700 dark:text-slate-300 break-all">
                            {item.expectedOutput}
                          </td>
                          <td className="py-2 text-slate-500 whitespace-nowrap">
                            {item.category} · {item.difficulty}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Panel>
            </div>
          )}
        </div>
      )}

      {/* Import / Create Dataset Modal */}
      <Modal open={createOpen} title="Import or Create Versioned Dataset" onClose={() => setCreateOpen(false)} wide>
        <form onSubmit={handleCreateDataset} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Dataset Name
              </label>
              <Input required value={dsName} onChange={(e) => setDsName(e.target.value)} placeholder="Customer Escalation Benchmark" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Task Type
              </label>
              <Select value={taskType} onChange={(e) => setTaskType(e.target.value as DatasetTaskType)}>
                <option value="classification">Classification</option>
                <option value="sentiment">Sentiment Analysis</option>
                <option value="extraction">Structured JSON Extraction</option>
                <option value="qa">Question Answering</option>
                <option value="safety">AI Safety Evaluation</option>
                <option value="general">General</option>
              </Select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Description
            </label>
            <Input value={dsDesc} onChange={(e) => setDsDesc(e.target.value)} placeholder="Evaluation dataset with ground-truth labels" />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 items-end">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Train %</label>
              <Input type="number" min={10} max={90} value={trainRatio} onChange={(e) => setTrainRatio(Number(e.target.value))} />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Dev %</label>
              <Input type="number" min={0} max={50} value={devRatio} onChange={(e) => setDevRatio(Number(e.target.value))} />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Hold-out %</label>
              <Input type="number" min={0} max={50} value={holdoutRatio} onChange={(e) => setHoldoutRatio(Number(e.target.value))} />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Random Seed</label>
              <Input type="number" value={seed} onChange={(e) => setSeed(Number(e.target.value))} />
            </div>
            <label className="flex items-center gap-2 pb-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input type="checkbox" checked={stratified} onChange={(e) => setStratified(e.target.checked)} />
              <span>Stratified</span>
            </label>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setImportMode('csv')}
                  className={`px-2.5 py-1 text-xs rounded cursor-pointer ${importMode === 'csv' ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}
                >
                  CSV Format
                </button>
                <button
                  type="button"
                  onClick={() => setImportMode('json')}
                  className={`px-2.5 py-1 text-xs rounded cursor-pointer ${importMode === 'json' ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}
                >
                  JSON Array
                </button>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>Upload .csv / .json file</span>
                <input type="file" accept=".csv,.json" onChange={handleFileUpload} className="hidden" />
              </label>
            </div>
            <Textarea
              rows={8}
              className="font-mono text-xs"
              value={rawJsonOrCsv}
              onChange={(e) => setRawJsonOrCsv(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={creating}>
              {creating ? 'Creating Snapshot...' : 'Create Immutable Snapshot'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// ============================================================================
// PAGE 12: AI-ASSISTED PROMPT OPTIMIZATION
// ============================================================================

export function PromptOptimizationPage({
  state,
  onRefresh,
}: {
  state: WorkspaceStatePayload;
  onRefresh: () => Promise<void>;
}) {
  const canEdit = state.currentRole === 'owner' || state.currentRole === 'ai_engineer';
  const [promptVersionId, setPromptVersionId] = useState<string>(state.promptVersions[0]?.id ?? '');
  const [experimentId, setExperimentId] = useState<string>('');
  const [goal, setGoal] = useState(
    'Clarify task ambiguity, strengthen prompt-injection constraints, enforce exact output schema, and reduce unnecessary token verbosity.'
  );
  const [useMockFallback, setUseMockFallback] = useState(!state.providerStatus.geminiConfigured);
  const [analyzing, setAnalyzing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [suggestion, setSuggestion] = useState<PromptOptimizationSuggestion | null>(null);

  // Strictly list only train/dev experiments for optimization (holdout blocked both visually AND on server)
  const trainDevExperiments = useMemo(
    () => state.experiments.filter((e) => e.datasetSplit !== 'holdout'),
    [state.experiments]
  );

  const selectedPv =
    state.promptVersions.find((v) => v.id === promptVersionId) ?? state.promptVersions[0] ?? null;
  const parentPrompt = selectedPv
    ? state.prompts.find((p) => p.id === selectedPv.promptId) ?? null
    : null;

  const handleAnalyze = async () => {
    if (!selectedPv) return;
    setAnalyzing(true);
    try {
      const res = await apiRequest<PromptOptimizationSuggestion>(
        `/workspaces/${state.workspace.id}/optimize`,
        {
          method: 'POST',
          body: JSON.stringify({
            promptVersionId: selectedPv.id,
            experimentId: experimentId || undefined,
            goal,
            useMockFallback,
          }),
        }
      );
      setSuggestion(res);
      toast.success('Candidate optimization generated. Review side-by-side before saving.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Optimization failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleApproveAndSave = async () => {
    if (!suggestion || !selectedPv || !parentPrompt) return;
    setSaving(true);
    try {
      const created = await apiRequest<PromptVersion>(
        `/workspaces/${state.workspace.id}/prompts/${parentPrompt.id}/versions`,
        {
          method: 'POST',
          body: JSON.stringify({
            parentVersionId: selectedPv.id,
            sections: suggestion.suggestedSections,
            modelConfig: selectedPv.modelConfig,
            changeDescription: `AI-assisted candidate optimization from v${selectedPv.versionNumber} (${suggestion.changes.length} changes; pending evaluation)`,
          }),
        }
      );
      toast.success(`Saved approved candidate as immutable v${created.versionNumber}. Run an experiment to test it.`);
      setSuggestion(null);
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save version.');
    } finally {
      setSaving(false);
    }
  };

  const diffLines = useMemo(() => {
    if (!suggestion || !selectedPv) return [];
    return computeSideBySideDiff(selectedPv.compiledContent, suggestion.compiledSuggestedPrompt);
  }, [suggestion, selectedPv]);

  return (
    <div className="space-y-5">
      <PageHeader
        title="AI-Assisted Prompt Optimization"
        description="Analyze prompt instructions and training/development failures to synthesize structured candidate versions. Hold-out datasets are strictly blocked from optimization to prevent data leakage."
      />

      {state.promptVersions.length === 0 ? (
        <EmptyState
          title="No prompt versions available"
          description="Create a prompt first to run AI-assisted structural clarity, constraint, and failure analysis."
        />
      ) : (
        <>
          <Panel className="p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Source Prompt Version
                </label>
                <Select
                  value={selectedPv?.id ?? ''}
                  onChange={(e) => {
                    setPromptVersionId(e.target.value);
                    setSuggestion(null);
                  }}
                >
                  {state.promptVersions.map((v) => {
                    const p = state.prompts.find((x) => x.id === v.promptId);
                    return (
                      <option key={v.id} value={v.id}>
                        {p?.name ?? 'Prompt'} · v{v.versionNumber} ({v.changeDescription.slice(0, 32)})
                      </option>
                    );
                  })}
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Attach Failed Cases (Train / Dev Splits Only)
                </label>
                <Select value={experimentId} onChange={(e) => setExperimentId(e.target.value)}>
                  <option value="">None (Structural audit only)</option>
                  {trainDevExperiments.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name} ({e.datasetSplit} split · {formatDateShort(e.createdAt)})
                    </option>
                  ))}
                </Select>
              </div>
              <div className="flex flex-col justify-end">
                <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 pb-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useMockFallback}
                    onChange={(e) => setUseMockFallback(e.target.checked)}
                  />
                  <span>Use deterministic offline structural analyzer</span>
                </label>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Optimization Objective
              </label>
              <Input value={goal} onChange={(e) => setGoal(e.target.value)} />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <Lock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Hold-out test answers are isolated on the server and never sent to the optimizer.</span>
              </div>
              {canEdit && (
                <Button variant="primary" disabled={analyzing} onClick={() => void handleAnalyze()}>
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{analyzing ? 'Analyzing Prompt...' : 'Generate Candidate Optimization'}</span>
                </Button>
              )}
            </div>
          </Panel>

          {suggestion && (
            <div className="space-y-4">
              <Panel className="p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Candidate Prompt Proposal ({suggestion.usedMock ? 'Offline Analyzer' : 'Gemini 4 Hydrogen'})
                      </h2>
                      <StatusLabel status="warning" label="Unverified Candidate" />
                    </div>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                      {suggestion.evaluationDisclaimer}
                    </p>
                  </div>
                  {canEdit && (
                    <Button variant="primary" disabled={saving} onClick={() => void handleApproveAndSave()}>
                      <Check className="w-3.5 h-3.5" />
                      <span>{saving ? 'Saving...' : 'Approve & Save as New Version'}</span>
                    </Button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <MetricTile
                    label="Original Token Est."
                    value={suggestion.tokenDeltaEstimate.originalTokens}
                    subtext={`Source split: ${suggestion.sourceDatasetSplit}`}
                  />
                  <MetricTile
                    label="Suggested Token Est."
                    value={suggestion.tokenDeltaEstimate.suggestedTokens}
                    subtext={`Delta: ${suggestion.tokenDeltaEstimate.savingsPct >= 0 ? '-' : '+'}${Math.abs(suggestion.tokenDeltaEstimate.savingsPct)}%`}
                  />
                  <MetricTile
                    label="Failed Cases Analyzed"
                    value={suggestion.failedCasesAnalyzed}
                    subtext="Strictly train/dev only"
                  />
                </div>

                {/* Change Rationales */}
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Proposed Changes &amp; Engineering Rationale
                  </div>
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
                    {suggestion.changes.map((c, idx) => (
                      <div key={idx} className="p-3 text-xs space-y-1">
                        <div className="font-mono text-indigo-700 dark:text-indigo-400 font-medium">
                          Section: {c.section}
                        </div>
                        <div className="text-slate-700 dark:text-slate-300">
                          <span className="font-medium">Issue:</span> {c.issueDetected}
                        </div>
                        <div className="text-slate-900 dark:text-slate-100">
                          <span className="font-medium">Change:</span> {c.proposedChange}
                        </div>
                        <div className="text-slate-500 dark:text-slate-400">
                          <span className="font-medium">Rationale:</span> {c.rationale}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Side-by-Side Diff */}
                <div className="border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden font-mono text-xs">
                  <div className="grid grid-cols-2 bg-slate-100 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                    <div className="px-3 py-1.5 border-r border-slate-200 dark:border-slate-800">
                      Original (v{selectedPv?.versionNumber})
                    </div>
                    <div className="px-3 py-1.5">Suggested Candidate</div>
                  </div>
                  <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/60">
                    {diffLines.map((line, idx) => (
                      <div key={idx} className="grid grid-cols-2">
                        <div
                          className={`px-3 py-1 border-r border-slate-200 dark:border-slate-800 whitespace-pre-wrap break-words ${
                            line.type === 'removed'
                              ? 'bg-red-50 text-red-900 dark:bg-red-950/40 dark:text-red-200'
                              : 'text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {line.leftText}
                        </div>
                        <div
                          className={`px-3 py-1 whitespace-pre-wrap break-words ${
                            line.type === 'added'
                              ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'
                              : 'text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {line.rightText}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </Panel>
            </div>
          )}
        </>
      )}
    </div>
  );
}
