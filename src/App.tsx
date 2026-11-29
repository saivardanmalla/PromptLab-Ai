import React, { useCallback, useEffect, useState } from 'react';
import { Toaster, toast } from 'sonner';
import type { NavPageId, PublicUser } from './shared/types';
import {
  apiRequest,
  authApi,
  setAuthToken,
  type WorkspaceStatePayload,
  type WorkspaceSummary,
} from './lib/api';
import { AuthGate } from './components/AuthGate';
import { AppShell } from './components/AppShell';
import { OverviewDashboard } from './pages/OverviewDashboard';
import { PromptLibraryPage, PromptStudioPage, VersionHistoryPage } from './pages/PromptPages';
import { DatasetManagerPage, PromptOptimizationPage } from './pages/DatasetAndOptimizerPages';
import {
  EvaluationResultsPage,
  ExperimentHistoryPage,
  ExperimentStudioPage,
} from './pages/ExperimentAndEvalPages';
import {
  AiSafetyLabPage,
  MockModelLabPage,
  StatisticalAnalysisPage,
} from './pages/StatisticalAndSafetyPages';
import {
  AuditLogsPage,
  CostLatencyAnalyticsPage,
  DeploymentCenterPage,
  ReportsExportsPage,
  SettingsPage,
  WorkspaceManagementPage,
} from './pages/OpsAndAdminPages';

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50 dark:bg-slate-950">
          <div className="max-w-md w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-3">
            <h1 className="text-base font-semibold text-red-700 dark:text-red-400">
              Application Recovery Required
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-400 font-mono break-words">
              {this.state.error.message}
            </p>
            <button
              type="button"
              onClick={() => this.setState({ error: null })}
              className="px-3 py-1.5 text-xs font-medium bg-indigo-600 text-white rounded-md cursor-pointer"
            >
              Retry View
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [dark, setDark] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });

  const [user, setUser] = useState<PublicUser | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [workspaceState, setWorkspaceState] = useState<WorkspaceStatePayload | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);

  const [activePage, setActivePage] = useState<NavPageId>('overview');
  const [selectedPromptId, setSelectedPromptId] = useState<string | null>(null);
  const [selectedExperimentId, setSelectedExperimentId] = useState<string | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (dark) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [dark]);

  const loadWorkspaceState = useCallback(async (wsId: string) => {
    setLoadingWorkspace(true);
    try {
      const payload = await apiRequest<WorkspaceStatePayload>(`/workspaces/${wsId}/state`);
      setWorkspaceState(payload);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load workspace state.');
    } finally {
      setLoadingWorkspace(false);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    if (!activeWorkspaceId) return;
    await loadWorkspaceState(activeWorkspaceId);
  }, [activeWorkspaceId, loadWorkspaceState]);

  const handleAuthenticated = async (authedUser: PublicUser, initialWsId: string | null) => {
    setUser(authedUser);
    try {
      const me = await authApi.me();
      setWorkspaces(me.workspaces);
      const chosenWs = initialWsId ?? me.workspaces[0]?.id ?? null;
      setActiveWorkspaceId(chosenWs);
      if (chosenWs) {
        await loadWorkspaceState(chosenWs);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load user workspaces.');
    }
  };

  const handleSelectWorkspace = async (wsId: string) => {
    setActiveWorkspaceId(wsId);
    setSelectedPromptId(null);
    setSelectedExperimentId(null);
    await loadWorkspaceState(wsId);
  };

  const handleCreateWorkspace = async (name: string, description: string) => {
    try {
      const created = await apiRequest<WorkspaceSummary>('/workspaces', {
        method: 'POST',
        body: JSON.stringify({ name, description }),
      });
      setWorkspaces((prev) => [...prev, created]);
      setActiveWorkspaceId(created.id);
      await loadWorkspaceState(created.id);
      toast.success(`Created isolated workspace "${created.name}".`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create workspace.');
    }
  };

  const handleMarkNotificationsRead = async () => {
    if (!activeWorkspaceId) return;
    await apiRequest(`/workspaces/${activeWorkspaceId}/notifications/mark-read`, {
      method: 'POST',
    });
    await refreshAll();
  };

  const handleLogout = async () => {
    try {
      await authApi.logout();
    } catch {
      // Ignore network errors during logout
    }
    setAuthToken(null);
    setUser(null);
    setWorkspaces([]);
    setActiveWorkspaceId(null);
    setWorkspaceState(null);
    setActivePage('overview');
  };

  return (
    <AppErrorBoundary>
      <Toaster position="bottom-right" richColors closeButton />
      {!user || !activeWorkspaceId ? (
        <AuthGate
          dark={dark}
          onToggleDark={() => setDark((d) => !d)}
          onAuthenticated={(u, wsId) => void handleAuthenticated(u, wsId)}
        />
      ) : (
        <AppShell
          activePage={activePage}
          onNavigate={setActivePage}
          user={user}
          workspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId}
          onSelectWorkspace={(wsId) => void handleSelectWorkspace(wsId)}
          onCreateWorkspace={handleCreateWorkspace}
          workspaceState={workspaceState}
          onMarkNotificationsRead={handleMarkNotificationsRead}
          onLogout={() => void handleLogout()}
          dark={dark}
          onToggleDark={() => setDark((d) => !d)}
        >
          {loadingWorkspace && !workspaceState ? (
            <div className="space-y-4 animate-pulse">
              <div className="h-8 bg-slate-200 dark:bg-slate-800 rounded w-64" />
              <div className="grid grid-cols-4 gap-3">
                <div className="h-24 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-24 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-24 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-24 bg-slate-200 dark:bg-slate-800 rounded" />
              </div>
              <div className="h-72 bg-slate-200 dark:bg-slate-800 rounded" />
            </div>
          ) : workspaceState ? (
            <>
              {activePage === 'overview' && (
                <OverviewDashboard
                  state={workspaceState}
                  onNavigate={setActivePage}
                  onRefresh={refreshAll}
                />
              )}
              {activePage === 'prompt-library' && (
                <PromptLibraryPage
                  state={workspaceState}
                  onRefresh={refreshAll}
                  onOpenInStudio={(id) => {
                    setSelectedPromptId(id);
                    setActivePage('prompt-studio');
                  }}
                  onOpenHistory={(id) => {
                    setSelectedPromptId(id);
                    setActivePage('version-history');
                  }}
                />
              )}
              {activePage === 'prompt-studio' && (
                <PromptStudioPage
                  state={workspaceState}
                  selectedPromptId={selectedPromptId}
                  onSelectPromptId={setSelectedPromptId}
                  onRefresh={refreshAll}
                  onNavigate={setActivePage}
                />
              )}
              {activePage === 'version-history' && (
                <VersionHistoryPage
                  state={workspaceState}
                  selectedPromptId={selectedPromptId}
                  onSelectPromptId={setSelectedPromptId}
                  onRefresh={refreshAll}
                  onNavigate={setActivePage}
                />
              )}
              {activePage === 'dataset-manager' && (
                <DatasetManagerPage state={workspaceState} onRefresh={refreshAll} />
              )}
              {activePage === 'prompt-optimization' && (
                <PromptOptimizationPage state={workspaceState} onRefresh={refreshAll} />
              )}
              {activePage === 'experiment-studio' && (
                <ExperimentStudioPage
                  state={workspaceState}
                  onRefresh={refreshAll}
                  onNavigate={setActivePage}
                />
              )}
              {activePage === 'experiment-history' && (
                <ExperimentHistoryPage
                  state={workspaceState}
                  onRefresh={refreshAll}
                  onInspectExperiment={(expId) => {
                    setSelectedExperimentId(expId);
                    setActivePage('evaluation-results');
                  }}
                  onOpenStatistics={(expId) => {
                    setSelectedExperimentId(expId);
                    setActivePage('statistical-analysis');
                  }}
                  onNavigate={setActivePage}
                />
              )}
              {activePage === 'evaluation-results' && (
                <EvaluationResultsPage
                  state={workspaceState}
                  selectedExperimentId={selectedExperimentId}
                  onSelectExperimentId={setSelectedExperimentId}
                  onRefresh={refreshAll}
                />
              )}
              {activePage === 'statistical-analysis' && (
                <StatisticalAnalysisPage
                  state={workspaceState}
                  selectedExperimentId={selectedExperimentId}
                  onSelectExperimentId={setSelectedExperimentId}
                />
              )}
              {activePage === 'ai-safety-lab' && (
                <AiSafetyLabPage state={workspaceState} onRefresh={refreshAll} />
              )}
              {activePage === 'mock-model-lab' && (
                <MockModelLabPage state={workspaceState} onRefresh={refreshAll} />
              )}
              {activePage === 'deployment-center' && (
                <DeploymentCenterPage state={workspaceState} onRefresh={refreshAll} />
              )}
              {activePage === 'cost-latency' && (
                <CostLatencyAnalyticsPage state={workspaceState} onRefresh={refreshAll} />
              )}
              {activePage === 'reports-exports' && <ReportsExportsPage state={workspaceState} />}
              {activePage === 'workspace-management' && (
                <WorkspaceManagementPage state={workspaceState} onRefresh={refreshAll} />
              )}
              {activePage === 'audit-logs' && <AuditLogsPage state={workspaceState} />}
              {activePage === 'settings' && (
                <SettingsPage
                  state={workspaceState}
                  user={user}
                  onUserUpdated={setUser}
                  onRefresh={refreshAll}
                />
              )}
            </>
          ) : null}
        </AppShell>
      )}
    </AppErrorBoundary>
  );
}
