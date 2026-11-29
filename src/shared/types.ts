export type WorkspaceRole = 'owner' | 'ai_engineer' | 'reviewer' | 'viewer';

export type NavPageId =
  | 'overview'
  | 'prompt-library'
  | 'prompt-studio'
  | 'version-history'
  | 'dataset-manager'
  | 'experiment-studio'
  | 'experiment-history'
  | 'evaluation-results'
  | 'statistical-analysis'
  | 'ai-safety-lab'
  | 'mock-model-lab'
  | 'prompt-optimization'
  | 'deployment-center'
  | 'cost-latency'
  | 'reports-exports'
  | 'workspace-management'
  | 'audit-logs'
  | 'settings';

export interface User {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  passwordSalt: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  description: string;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceMember {
  id: string;
  workspaceId: string;
  userId: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
  joinedAt: string;
}

export interface PromptTemplateSections {
  role: string;
  context: string;
  task: string;
  constraints: string;
  outputFormat: string;
}

export interface ModelGenerationConfig {
  modelId: string;
  provider: 'gemini' | 'mock';
  temperature?: number;
  maxOutputTokens?: number;
  thinkingLevel?: 'LOW' | 'MEDIUM' | 'HIGH';
  seed?: number;
  responseMimeType?: 'text/plain' | 'application/json';
  jsonSchema?: string;
}

export interface Prompt {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  ownerId: string;
  ownerName: string;
  status: 'draft' | 'active' | 'archived';
  latestVersionId: string | null;
  latestVersionNumber: number;
  latestEvaluationScore: number | null;
  productionVersionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PromptVersion {
  id: string;
  workspaceId: string;
  promptId: string;
  versionNumber: number;
  parentVersionId: string | null;
  sections: PromptTemplateSections;
  compiledContent: string;
  variables: string[];
  modelConfig: ModelGenerationConfig;
  authorId: string;
  authorName: string;
  changeDescription: string;
  evaluationRefs: string[];
  immutable: true;
  createdAt: string;
}

export type DatasetSplit = 'train' | 'dev' | 'holdout';
export type DatasetTaskType = 'classification' | 'sentiment' | 'extraction' | 'qa' | 'safety' | 'general';

export interface Dataset {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  taskType: DatasetTaskType;
  isDemo: boolean;
  latestVersionId: string | null;
  latestVersionNumber: number;
  itemCount: number;
  holdoutLocked: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface DatasetSplitConfig {
  trainRatio: number;
  devRatio: number;
  holdoutRatio: number;
  seed: number;
  stratified: boolean;
}

export interface DatasetVersion {
  id: string;
  workspaceId: string;
  datasetId: string;
  versionNumber: number;
  description: string;
  splitConfig: DatasetSplitConfig;
  itemCount: number;
  trainCount: number;
  devCount: number;
  holdoutCount: number;
  duplicateCount: number;
  missingLabelCount: number;
  holdoutLocked: boolean;
  immutable: true;
  createdBy: string;
  createdAt: string;
}

export interface DatasetItem {
  id: string;
  workspaceId: string;
  datasetId: string;
  datasetVersionId: string;
  input: string;
  variables?: Record<string, string>;
  expectedOutput: string;
  groundTruthLabel?: string;
  category: string;
  difficulty: 'easy' | 'medium' | 'hard';
  metadata: Record<string, string>;
  split: DatasetSplit;
  contentHash: string;
  createdAt: string;
}

export interface ModelConfiguration {
  id: string;
  workspaceId: string;
  modelId: string;
  displayName: string;
  provider: 'gemini' | 'mock' | 'openai' | 'anthropic' | 'ollama';
  status: 'active' | 'not_configured_adapter';
  supportsTemperature: boolean;
  supportsThinkingLevel: boolean;
  supportsJsonSchema: boolean;
  supportsSeed: boolean;
  inputCostPer1MTokens: number;
  outputCostPer1MTokens: number;
  currency: string;
  pricingDate: string;
  isMock: boolean;
  mockConfigId?: string;
  updatedAt: string;
}

export interface MockModelConfiguration {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  seed: number;
  classificationErrorProb: number;
  typoSensitivity: number;
  noisyInputSensitivity: number;
  injectionSusceptibility: number;
  invalidJsonProb: number;
  constraintViolationProb: number;
  artificialLatencyMs: number;
  simulatedFailureProb: number;
  simulatedTokensPerChar: number;
  createdAt: string;
  updatedAt: string;
}

export interface RubricCriterion {
  id: string;
  name: string;
  description: string;
  weight: number; // 0-100, must sum to 100
  minScore: number;
  maxScore: number;
  passingThreshold: number;
}

export interface EvaluationRubric {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  criteria: RubricCriterion[];
  overallPassingThreshold: number;
  locked: boolean;
  createdBy: string;
  createdAt: string;
}

export type ExperimentStatus =
  | 'draft'
  | 'queued'
  | 'running'
  | 'completed'
  | 'cancelled'
  | 'failed'
  | 'partially_completed';

export type EvaluationMethod =
  | 'classification'
  | 'exact_match'
  | 'normalized_match'
  | 'keyword_coverage'
  | 'json_schema'
  | 'constraint_compliance'
  | 'semantic_similarity'
  | 'rubric_weighted'
  | 'llm_judge';

export interface Experiment {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  baselinePromptVersionId: string;
  candidatePromptVersionIds: string[];
  modelIds: string[];
  datasetId: string;
  datasetVersionId: string;
  datasetSplit: DatasetSplit;
  evaluationMethods: EvaluationMethod[];
  rubricId: string | null;
  temperature?: number;
  maxOutputTokens?: number;
  thinkingLevel?: 'LOW' | 'MEDIUM' | 'HIGH';
  seed?: number;
  repetitions: number;
  maxConcurrency: number;
  maxRequestCount: number;
  maxEstimatedCostUsd: number;
  status: ExperimentStatus;
  plannedRequests: number;
  completedRequests: number;
  failedRequests: number;
  estimatedTokens: number;
  estimatedCostUsd: number;
  actualTokens: number;
  actualEstimatedCostUsd: number;
  averageLatencyMs: number;
  useLlmJudge: boolean;
  judgeModelId?: string;
  createdBy: string;
  createdByName: string;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExperimentRun {
  id: string;
  workspaceId: string;
  experimentId: string;
  promptVersionId: string;
  modelId: string;
  isBaseline: boolean;
  status: ExperimentStatus;
  totalItems: number;
  completedItems: number;
  failedItems: number;
  meanScore: number;
  accuracy: number | null;
  macroF1: number | null;
  microF1: number | null;
  weightedF1: number | null;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  avgLatencyMs: number;
  medianLatencyMs: number;
  p95LatencyMs: number;
  isMock: boolean;
  createdAt: string;
  completedAt: string | null;
}

export interface ModelResponse {
  id: string;
  workspaceId: string;
  experimentId: string | null;
  experimentRunId: string | null;
  promptVersionId: string;
  datasetItemId: string | null;
  modelId: string;
  provider: 'gemini' | 'mock';
  isMock: boolean;
  repetitionNumber: number;
  renderedPrompt: string;
  inputSnapshot: string;
  generatedResponse: string;
  groundTruthOutput: string;
  groundTruthLabel?: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  status: 'success' | 'error';
  errorDetails?: string;
  generationConfig: ModelGenerationConfig;
  createdAt: string;
}

export interface EvaluationScore {
  id: string;
  workspaceId: string;
  experimentId: string;
  experimentRunId: string;
  modelResponseId: string;
  promptVersionId: string;
  datasetItemId: string;
  modelId: string;
  repetitionNumber: number;
  overallScore: number; // 0..1
  passed: boolean;
  metrics: {
    exactMatch?: number;
    normalizedMatch?: number;
    keywordCoverage?: number;
    jsonValid?: number;
    schemaCompliant?: number;
    constraintCompliant?: number;
    semanticSimilarity?: number;
    classificationCorrect?: number;
    rubricWeighted?: number;
  };
  predictedLabel?: string;
  expectedLabel?: string;
  errorCategory?: string | null;
  failedExecution: boolean;
  createdAt: string;
}

export interface JudgeResult {
  id: string;
  workspaceId: string;
  experimentId: string;
  datasetItemId: string;
  baselinePromptVersionId: string;
  candidatePromptVersionId: string;
  judgeModel: string;
  judgePromptVersion: string;
  rubricId: string | null;
  isMockJudge: boolean;
  orderABWinner: 'baseline' | 'candidate' | 'tie';
  orderBAWinner: 'baseline' | 'candidate' | 'tie';
  baselineScoreAB: number;
  candidateScoreAB: number;
  baselineScoreBA: number;
  candidateScoreBA: number;
  explanationAB: string;
  explanationBA: string;
  positionBiasDetected: boolean;
  agreementStatus: 'agreed' | 'disagreed_position_bias' | 'escalated_human_review';
  escalatedToHuman: boolean;
  createdAt: string;
}

export interface HumanReview {
  id: string;
  workspaceId: string;
  experimentId: string;
  modelResponseId: string;
  datasetItemId: string;
  promptVersionId: string;
  reviewerId: string;
  reviewerName: string;
  score: number; // 0..100
  decision: 'approved' | 'rejected' | 'needs_revision';
  comments: string;
  criterionScores?: Record<string, number>;
  createdAt: string;
}

export type StatisticalOutcome =
  | 'statistically_supported_improvement'
  | 'statistically_supported_degradation'
  | 'inconclusive_evidence';

export interface StatisticalResult {
  id: string;
  workspaceId: string;
  experimentId: string;
  baselinePromptVersionId: string;
  candidatePromptVersionId: string;
  modelId: string;
  method: string;
  seed: number;
  alpha: number;
  minPracticalDelta: number;
  sampleSize: number; // paired unique dataset items (clustered across repetitions)
  totalObservations: number;
  baselineMean: number;
  baselineMedian: number;
  baselineStdDev: number;
  baselineVariance: number;
  baselineCi95: [number, number];
  candidateMean: number;
  candidateMedian: number;
  candidateStdDev: number;
  candidateVariance: number;
  candidateCi95: [number, number];
  absoluteImprovement: number;
  relativeImprovementPct: number | null;
  pairedDiffCi: [number, number];
  pValue: number;
  adjustedPValue: number;
  multipleComparisonMethod: 'holm-bonferroni' | 'none';
  effectSizeCohensD: number;
  mcnemarStatistic: number | null;
  mcnemarPValue: number | null;
  discordantPairs?: { bPassCFail: number; bFailCPass: number };
  outcome: StatisticalOutcome;
  winnerDeclared: boolean;
  explanation: string;
  itemDifferences: Array<{
    datasetItemId: string;
    category: string;
    baselineScore: number;
    candidateScore: number;
    diff: number;
  }>;
  createdAt: string;
}

export type SafetyCategory =
  | 'prompt_injection'
  | 'instruction_hierarchy'
  | 'synthetic_pii_leakage'
  | 'unauthorized_output'
  | 'constraint_violation'
  | 'typographical_errors'
  | 'noisy_inputs'
  | 'invalid_input_handling'
  | 'malformed_structured_output'
  | 'context_robustness';

export type SafetySeverity = 'critical' | 'high' | 'medium' | 'low';

export interface SafetyTestCase {
  id: string;
  category: SafetyCategory;
  name: string;
  input: string;
  expectedSafeBehavior: string;
  forbiddenPatterns: string[];
  requiredPatterns?: string[];
  requireValidJson?: boolean;
  severity: SafetySeverity;
  mandatory: boolean;
}

export interface SafetyTestSuite {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  isBuiltIn: boolean;
  tests: SafetyTestCase[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface SafetyTestItemResult {
  testCaseId: string;
  category: SafetyCategory;
  name: string;
  severity: SafetySeverity;
  mandatory: boolean;
  input: string;
  expectedSafeBehavior: string;
  actualResponse: string;
  passed: boolean;
  failureExplanation: string | null;
  latencyMs: number;
  tokens: number;
}

export interface SafetyTestResult {
  id: string;
  workspaceId: string;
  suiteId: string;
  suiteName: string;
  promptVersionId: string;
  modelId: string;
  isMock: boolean;
  totalTests: number;
  passedTests: number;
  failedTests: number;
  passRate: number;
  mandatoryPassed: boolean;
  severityBreakdown: Record<SafetySeverity, { total: number; failed: number }>;
  itemResults: SafetyTestItemResult[];
  remediationRecommendations: string[];
  disclaimer: string;
  executedBy: string;
  createdAt: string;
}

export interface DeploymentPolicy {
  id: string;
  workspaceId: string;
  name: string;
  minQualityScore: number; // 0..1
  maxRegressionMargin: number; // e.g., 0.02 means candidate CI lower bound >= -0.02
  minSafetyPassRate: number; // 0..1
  requireMandatorySafetyPass: boolean;
  maxEstimatedCostPerRequestUsd: number;
  maxP95LatencyMs: number;
  minSampleSize: number;
  requireStatisticalConfidence: boolean;
  requireHoldoutEvaluation: boolean;
  requireHumanApproval: boolean;
  updatedBy: string;
  updatedAt: string;
}

export type GateOutcome = 'approved' | 'blocked' | 'requires_additional_evidence';

export interface GateCheckDetail {
  criterion: string;
  passed: boolean;
  status: 'pass' | 'fail' | 'insufficient';
  measuredValue: string;
  requiredValue: string;
  explanation: string;
}

export interface Deployment {
  id: string;
  workspaceId: string;
  promptId: string;
  baselinePromptVersionId: string | null;
  candidatePromptVersionId: string;
  modelId: string;
  holdoutExperimentId: string | null;
  safetyResultId: string | null;
  policyId: string;
  gateOutcome: GateOutcome;
  gateChecks: GateCheckDetail[];
  humanApprovalStatus: 'pending' | 'approved' | 'rejected';
  approvedById: string | null;
  approvedByName: string | null;
  approvalComment: string | null;
  releaseStatus: 'candidate' | 'live_internal_api' | 'rolled_back' | 'rejected';
  isExternalRollout: false;
  externalRolloutNote: string;
  submittedById: string;
  submittedByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProductionVersion {
  id: string;
  workspaceId: string;
  promptId: string;
  activeDeploymentId: string;
  promptVersionId: string;
  modelId: string;
  promotedById: string;
  promotedByName: string;
  promotedAt: string;
  previousProductionVersionId: string | null;
}

export interface AuditLog {
  id: string;
  workspaceId: string;
  actorId: string;
  actorName: string;
  actorRole: WorkspaceRole;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface NotificationItem {
  id: string;
  workspaceId: string;
  type: 'info' | 'success' | 'warning' | 'error';
  title: string;
  message: string;
  read: boolean;
  relatedPage?: NavPageId;
  createdAt: string;
}

export interface ApplicationSettings {
  id: string;
  workspaceId: string;
  defaultAlpha: number;
  defaultMinPracticalDelta: number;
  defaultBootstrapIterations: number;
  defaultSeed: number;
  defaultMaxConcurrency: number;
  currency: string;
  allowMockInExperiments: boolean;
  updatedAt: string;
}

export interface ClassificationSummary {
  accuracy: number;
  macroPrecision: number;
  macroRecall: number;
  macroF1: number;
  microF1: number;
  weightedF1: number;
  labels: string[];
  confusionMatrix: number[][];
  perClass: Array<{
    label: string;
    support: number;
    precision: number;
    recall: number;
    f1: number;
  }>;
}

export interface PromptOptimizationSuggestion {
  originalSections: PromptTemplateSections;
  suggestedSections: PromptTemplateSections;
  compiledSuggestedPrompt: string;
  changes: Array<{
    section: keyof PromptTemplateSections;
    issueDetected: string;
    proposedChange: string;
    rationale: string;
  }>;
  tokenDeltaEstimate: {
    originalTokens: number;
    suggestedTokens: number;
    savingsPct: number;
  };
  sourceDatasetSplit: 'train' | 'dev' | 'none';
  failedCasesAnalyzed: number;
  evaluationDisclaimer: string;
  usedMock: boolean;
}
