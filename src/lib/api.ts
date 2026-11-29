import type {
  ApplicationSettings,
  AuditLog,
  Dataset,
  DatasetItem,
  DatasetVersion,
  Deployment,
  DeploymentPolicy,
  EvaluationRubric,
  EvaluationScore,
  Experiment,
  ExperimentRun,
  HumanReview,
  JudgeResult,
  MockModelConfiguration,
  ModelConfiguration,
  ModelResponse,
  NotificationItem,
  ProductionVersion,
  Prompt,
  PromptVersion,
  PublicUser,
  SafetyTestResult,
  SafetyTestSuite,
  StatisticalResult,
  Workspace,
  WorkspaceMember,
  WorkspaceRole,
} from '../shared/types';

// Keep Bearer session token strictly in JS memory (never localStorage/sessionStorage)
let authToken: string | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export interface WorkspaceSummary extends Workspace {
  role: WorkspaceRole;
}

export interface WorkspaceStatePayload {
  workspace: Workspace;
  currentRole: WorkspaceRole;
  members: WorkspaceMember[];
  prompts: Prompt[];
  promptVersions: PromptVersion[];
  datasets: Dataset[];
  datasetVersions: DatasetVersion[];
  datasetItems: DatasetItem[];
  modelConfigurations: ModelConfiguration[];
  mockModelConfigurations: MockModelConfiguration[];
  rubrics: EvaluationRubric[];
  experiments: Experiment[];
  experimentRuns: ExperimentRun[];
  modelResponses: ModelResponse[];
  evaluationScores: EvaluationScore[];
  judgeResults: JudgeResult[];
  humanReviews: HumanReview[];
  statisticalResults: StatisticalResult[];
  safetySuites: SafetyTestSuite[];
  safetyResults: SafetyTestResult[];
  deploymentPolicies: DeploymentPolicy[];
  deployments: Deployment[];
  productionVersions: ProductionVersion[];
  auditLogs: AuditLog[];
  notifications: NotificationItem[];
  settings: ApplicationSettings | null;
  providerStatus: {
    geminiConfigured: boolean;
    availableModels: string[];
  };
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  const res = await fetch(`/api${path}`, {
    ...options,
    headers,
  });

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }

  if (!res.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed with HTTP ${res.status}`;
    throw new Error(errMsg);
  }

  return data as T;
}

export const authApi = {
  status: () =>
    apiRequest<{
      initialized: boolean;
      geminiConfigured: boolean;
      availableGeminiModels: string[];
    }>('/auth/status'),
  bootstrap: (body: {
    email: string;
    displayName: string;
    password: string;
    workspaceName: string;
    loadDemoDatasets: boolean;
  }) =>
    apiRequest<{ token: string; user: PublicUser; workspaceId: string }>('/auth/bootstrap', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  register: (body: {
    email: string;
    displayName: string;
    password: string;
    workspaceName?: string;
  }) =>
    apiRequest<{ token: string; user: PublicUser; workspaceId: string }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  login: (body: { email: string; password: string }) =>
    apiRequest<{ token: string; user: PublicUser; workspaceId: string | null }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logout: () => apiRequest<{ ok: boolean }>('/auth/logout', { method: 'POST' }),
  me: () =>
    apiRequest<{
      user: PublicUser;
      workspaces: WorkspaceSummary[];
      providerStatus: { geminiConfigured: boolean; availableModels: string[] };
    }>('/auth/me'),
  updateProfile: (displayName: string) =>
    apiRequest<PublicUser>('/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify({ displayName }),
    }),
};
