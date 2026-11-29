import { Router } from 'express';
import { z } from 'zod';
import type {
  DatasetSplitConfig,
  Deployment,
  Experiment,
  MockModelConfiguration,
  ModelResponse,
  ProductionVersion,
  Prompt,
  PromptVersion,
  SafetyTestCase,
  WorkspaceRole,
} from '../../src/shared/types.ts';
import {
  createDatasetWithVersion,
  createNotification,
  generateId,
  getDb,
  hashPassword,
  initializeWorkspaceDefaults,
  loadDemonstrationDatasets,
  persistDb,
  recordAuditLog,
  verifyPassword,
} from '../db/store.ts';
import {
  type AuthenticatedRequest,
  createSessionToken,
  requireAuth,
  requireWorkspaceRole,
  revokeSessionToken,
} from '../middleware/auth.ts';
import { evaluateRegressionGate } from '../services/deployment.ts';
import { computeClassificationMetrics } from '../services/evaluation.ts';
import { executeExperiment, requestExperimentCancellation } from '../services/experimentRunner.ts';
import { checkProviderAvailability, estimateTokenCount, executeLlm } from '../services/llm.ts';
import {
  compilePromptSections,
  extractTemplateVariables,
  generatePromptOptimization,
  renderPromptTemplate,
} from '../services/optimizer.ts';
import { runSafetySuite } from '../services/safety.ts';
import { mean, percentile } from '../services/statistics.ts';

export const apiRouter = Router();

const ALL_ROLES: WorkspaceRole[] = ['owner', 'ai_engineer', 'reviewer', 'viewer'];
const ENGINEER_ROLES: WorkspaceRole[] = ['owner', 'ai_engineer'];
const REVIEW_ROLES: WorkspaceRole[] = ['owner', 'reviewer'];
const OWNER_ROLES: WorkspaceRole[] = ['owner'];

// ============================================================================
// 1. AUTHENTICATION & PROFILE ROUTES
// ============================================================================

apiRouter.get('/auth/status', (_req, res) => {
  const db = getDb();
  const availability = checkProviderAvailability();
  res.json({
    initialized: db.users.length > 0,
    geminiConfigured: availability.geminiConfigured,
    availableGeminiModels: availability.availableModels,
  });
});

const bootstrapSchema = z.object({
  email: z.string().email().max(180),
  displayName: z.string().min(2).max(100),
  password: z.string().min(8).max(128),
  workspaceName: z.string().min(2).max(100).default('PromptLab Enterprise'),
  loadDemoDatasets: z.boolean().optional().default(true),
});

apiRouter.post('/auth/bootstrap', (req, res) => {
  const db = getDb();
  if (db.users.length > 0) {
    res.status(409).json({ error: 'Workspace owner has already been initialized. Please sign in.' });
    return;
  }
  const parsed = bootstrapSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid input.', details: parsed.error.flatten() });
    return;
  }

  const { email, displayName, password, workspaceName, loadDemoDatasets } = parsed.data;
  const now = new Date().toISOString();
  const { hash, salt } = hashPassword(password);
  const userId = generateId('usr');
  const wsId = generateId('ws');

  db.users.push({
    id: userId,
    email: email.toLowerCase().trim(),
    displayName: displayName.trim(),
    passwordHash: hash,
    passwordSalt: salt,
    createdAt: now,
    updatedAt: now,
  });

  db.workspaces.push({
    id: wsId,
    name: workspaceName.trim(),
    slug: workspaceName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workspace',
    description: 'Primary AI prompt experimentation, safety auditing, and safe deployment workspace.',
    ownerId: userId,
    createdAt: now,
    updatedAt: now,
  });

  db.workspace_members.push({
    id: generateId('mem'),
    workspaceId: wsId,
    userId,
    email: email.toLowerCase().trim(),
    displayName: displayName.trim(),
    role: 'owner',
    joinedAt: now,
  });

  initializeWorkspaceDefaults(wsId, userId);

  if (loadDemoDatasets) {
    loadDemonstrationDatasets(wsId, userId);
  }

  recordAuditLog({
    workspaceId: wsId,
    actorId: userId,
    actorName: displayName.trim(),
    actorRole: 'owner',
    action: 'workspace.bootstrap',
    entityType: 'workspace',
    entityId: wsId,
    summary: `Initialized workspace "${workspaceName.trim()}" and claimed Workspace Owner account.`,
  });

  persistDb();
  const token = createSessionToken(userId);
  res.status(201).json({
    token,
    user: { id: userId, email: email.toLowerCase().trim(), displayName: displayName.trim(), createdAt: now },
    workspaceId: wsId,
  });
});

const registerSchema = z.object({
  email: z.string().email().max(180),
  displayName: z.string().min(2).max(100),
  password: z.string().min(8).max(128),
  workspaceName: z.string().min(2).max(100).optional(),
});

apiRouter.post('/auth/register', (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid registration details.', details: parsed.error.flatten() });
    return;
  }
  const db = getDb();
  const emailLower = parsed.data.email.toLowerCase().trim();
  if (db.users.some((u) => u.email === emailLower)) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  const now = new Date().toISOString();
  const { hash, salt } = hashPassword(parsed.data.password);
  const userId = generateId('usr');
  const wsId = generateId('ws');
  const wsName = parsed.data.workspaceName?.trim() || `${parsed.data.displayName.trim()}'s Workspace`;

  db.users.push({
    id: userId,
    email: emailLower,
    displayName: parsed.data.displayName.trim(),
    passwordHash: hash,
    passwordSalt: salt,
    createdAt: now,
    updatedAt: now,
  });

  db.workspaces.push({
    id: wsId,
    name: wsName,
    slug: wsName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'workspace',
    description: 'Isolated PromptLab AI workspace.',
    ownerId: userId,
    createdAt: now,
    updatedAt: now,
  });

  db.workspace_members.push({
    id: generateId('mem'),
    workspaceId: wsId,
    userId,
    email: emailLower,
    displayName: parsed.data.displayName.trim(),
    role: 'owner',
    joinedAt: now,
  });

  initializeWorkspaceDefaults(wsId, userId);
  persistDb();

  const token = createSessionToken(userId);
  res.status(201).json({
    token,
    user: { id: userId, email: emailLower, displayName: parsed.data.displayName.trim(), createdAt: now },
    workspaceId: wsId,
  });
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

apiRouter.post('/auth/login', (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid email and password are required.' });
    return;
  }
  const db = getDb();
  const user = db.users.find((u) => u.email === parsed.data.email.toLowerCase().trim());
  if (!user || !verifyPassword(parsed.data.password, user.passwordSalt, user.passwordHash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }
  const token = createSessionToken(user.id);
  const memberships = db.workspace_members.filter((m) => m.userId === user.id);
  res.json({
    token,
    user: { id: user.id, email: user.email, displayName: user.displayName, createdAt: user.createdAt },
    workspaceId: memberships[0]?.workspaceId ?? null,
  });
});

apiRouter.post('/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
  if (req.authToken) revokeSessionToken(req.authToken);
  res.json({ ok: true });
});

apiRouter.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const memberships = db.workspace_members.filter((m) => m.userId === req.user!.id);
  const workspaces = memberships
    .map((m) => {
      const ws = db.workspaces.find((w) => w.id === m.workspaceId);
      return ws ? { ...ws, role: m.role } : null;
    })
    .filter(Boolean);

  res.json({
    user: req.user,
    workspaces,
    providerStatus: checkProviderAvailability(),
  });
});

apiRouter.patch('/auth/profile', requireAuth, (req: AuthenticatedRequest, res) => {
  const schema = z.object({ displayName: z.string().min(2).max(100) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Display name must be 2–100 characters.' });
    return;
  }
  const db = getDb();
  const user = db.users.find((u) => u.id === req.user!.id);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  user.displayName = parsed.data.displayName.trim();
  user.updatedAt = new Date().toISOString();
  db.workspace_members
    .filter((m) => m.userId === user.id)
    .forEach((m) => {
      m.displayName = user.displayName;
    });
  persistDb();
  res.json({ id: user.id, email: user.email, displayName: user.displayName, createdAt: user.createdAt });
});

// ============================================================================
// 2. WORKSPACE MANAGEMENT & RBAC
// ============================================================================

apiRouter.post('/workspaces', requireAuth, (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    name: z.string().min(2).max(100),
    description: z.string().max(400).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid workspace payload.' });
    return;
  }
  const db = getDb();
  const now = new Date().toISOString();
  const wsId = generateId('ws');
  const ws = {
    id: wsId,
    name: parsed.data.name.trim(),
    slug: parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'workspace',
    description: parsed.data.description.trim(),
    ownerId: req.user!.id,
    createdAt: now,
    updatedAt: now,
  };
  db.workspaces.push(ws);
  db.workspace_members.push({
    id: generateId('mem'),
    workspaceId: wsId,
    userId: req.user!.id,
    email: req.user!.email,
    displayName: req.user!.displayName,
    role: 'owner',
    joinedAt: now,
  });
  initializeWorkspaceDefaults(wsId, req.user!.id);
  recordAuditLog({
    workspaceId: wsId,
    actorId: req.user!.id,
    actorName: req.user!.displayName,
    actorRole: 'owner',
    action: 'workspace.create',
    entityType: 'workspace',
    entityId: wsId,
    summary: `Created workspace "${ws.name}".`,
  });
  persistDb();
  res.status(201).json({ ...ws, role: 'owner' });
});

/**
 * Full hydrated workspace state snapshot — strictly workspace-isolated.
 */
apiRouter.get(
  '/workspaces/:workspaceId/state',
  requireAuth,
  requireWorkspaceRole(ALL_ROLES),
  (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const wsId = req.params.workspaceId;
    const workspace = db.workspaces.find((w) => w.id === wsId);
    if (!workspace) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }

    res.json({
      workspace,
      currentRole: req.workspaceMember!.role,
      members: db.workspace_members.filter((m) => m.workspaceId === wsId),
      prompts: db.prompts.filter((p) => p.workspaceId === wsId),
      promptVersions: db.prompt_versions.filter((pv) => pv.workspaceId === wsId),
      datasets: db.datasets.filter((d) => d.workspaceId === wsId),
      datasetVersions: db.dataset_versions.filter((dv) => dv.workspaceId === wsId),
      datasetItems: db.dataset_items.filter((di) => di.workspaceId === wsId),
      modelConfigurations: db.model_configurations.filter((mc) => mc.workspaceId === wsId),
      mockModelConfigurations: db.mock_model_configurations.filter((mm) => mm.workspaceId === wsId),
      rubrics: db.evaluation_rubrics.filter((r) => r.workspaceId === wsId),
      experiments: db.experiments.filter((e) => e.workspaceId === wsId),
      experimentRuns: db.experiment_runs.filter((er) => er.workspaceId === wsId),
      modelResponses: db.model_responses.filter((mr) => mr.workspaceId === wsId),
      evaluationScores: db.evaluation_scores.filter((es) => es.workspaceId === wsId),
      judgeResults: db.judge_results.filter((jr) => jr.workspaceId === wsId),
      humanReviews: db.human_reviews.filter((hr) => hr.workspaceId === wsId),
      statisticalResults: db.statistical_results.filter((sr) => sr.workspaceId === wsId),
      safetySuites: db.safety_test_suites.filter((ss) => ss.workspaceId === wsId),
      safetyResults: db.safety_test_results.filter((sr) => sr.workspaceId === wsId),
      deploymentPolicies: db.deployment_policies.filter((dp) => dp.workspaceId === wsId),
      deployments: db.deployments.filter((d) => d.workspaceId === wsId),
      productionVersions: db.production_versions.filter((pv) => pv.workspaceId === wsId),
      auditLogs: db.audit_logs.filter((al) => al.workspaceId === wsId).slice(0, 300),
      notifications: db.notifications.filter((n) => n.workspaceId === wsId).slice(0, 50),
      settings: db.application_settings.find((s) => s.workspaceId === wsId) ?? null,
      providerStatus: checkProviderAvailability(),
    });
  }
);

apiRouter.post(
  '/workspaces/:workspaceId/members',
  requireAuth,
  requireWorkspaceRole(OWNER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      email: z.string().email(),
      displayName: z.string().min(2).max(100),
      role: z.enum(['owner', 'ai_engineer', 'reviewer', 'viewer']),
      password: z.string().min(8).max(128).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid member payload.', details: parsed.error.flatten() });
      return;
    }
    const db = getDb();
    const wsId = req.params.workspaceId;
    const emailLower = parsed.data.email.toLowerCase().trim();
    const now = new Date().toISOString();

    let user = db.users.find((u) => u.email === emailLower);
    if (!user) {
      if (!parsed.data.password) {
        res.status(400).json({ error: 'An initial password (min 8 chars) is required to provision a new team member account.' });
        return;
      }
      const { hash, salt } = hashPassword(parsed.data.password);
      user = {
        id: generateId('usr'),
        email: emailLower,
        displayName: parsed.data.displayName.trim(),
        passwordHash: hash,
        passwordSalt: salt,
        createdAt: now,
        updatedAt: now,
      };
      db.users.push(user);
    }

    const existingMember = db.workspace_members.find(
      (m) => m.workspaceId === wsId && m.userId === user!.id
    );
    if (existingMember) {
      res.status(409).json({ error: 'User is already a member of this workspace.' });
      return;
    }

    const member = {
      id: generateId('mem'),
      workspaceId: wsId,
      userId: user.id,
      email: user.email,
      displayName: user.displayName,
      role: parsed.data.role,
      joinedAt: now,
    };
    db.workspace_members.push(member);

    recordAuditLog({
      workspaceId: wsId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: 'member.add',
      entityType: 'workspace_member',
      entityId: member.id,
      summary: `Added ${member.displayName} (${member.email}) with role "${member.role}".`,
    });
    persistDb();
    res.status(201).json(member);
  }
);

apiRouter.patch(
  '/workspaces/:workspaceId/members/:memberId',
  requireAuth,
  requireWorkspaceRole(OWNER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({ role: z.enum(['owner', 'ai_engineer', 'reviewer', 'viewer']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid role.' });
      return;
    }
    const db = getDb();
    const wsId = req.params.workspaceId;
    const member = db.workspace_members.find(
      (m) => m.id === req.params.memberId && m.workspaceId === wsId
    );
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    const owners = db.workspace_members.filter((m) => m.workspaceId === wsId && m.role === 'owner');
    if (member.role === 'owner' && parsed.data.role !== 'owner' && owners.length <= 1) {
      res.status(400).json({ error: 'Workspace must retain at least one Workspace Owner.' });
      return;
    }
    const prevRole = member.role;
    member.role = parsed.data.role;

    recordAuditLog({
      workspaceId: wsId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: 'member.role_update',
      entityType: 'workspace_member',
      entityId: member.id,
      summary: `Changed ${member.email} role from "${prevRole}" to "${member.role}".`,
    });
    persistDb();
    res.json(member);
  }
);

// ============================================================================
// 3. PROMPTS & IMMUTABLE PROMPT VERSIONS
// ============================================================================

const sectionsSchema = z.object({
  role: z.string().max(4000).default(''),
  context: z.string().max(8000).default(''),
  task: z.string().min(1).max(8000),
  constraints: z.string().max(4000).default(''),
  outputFormat: z.string().max(4000).default(''),
});

const modelConfigSchema = z.object({
  modelId: z.string().min(1).max(128),
  provider: z.enum(['gemini', 'mock']),
  temperature: z.number().min(0).max(2).optional(),
  maxOutputTokens: z.number().int().min(16).max(8192).optional(),
  thinkingLevel: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(),
  seed: z.number().int().optional(),
  responseMimeType: z.enum(['text/plain', 'application/json']).optional(),
  jsonSchema: z.string().max(8000).optional(),
});

apiRouter.post(
  '/workspaces/:workspaceId/prompts',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(160),
      description: z.string().max(1000).default(''),
      category: z.string().max(80).default('general'),
      tags: z.array(z.string().max(40)).max(10).default([]),
      sections: sectionsSchema,
      modelConfig: modelConfigSchema,
      changeDescription: z.string().max(400).default('Initial version'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid prompt payload.', details: parsed.error.flatten() });
      return;
    }

    const db = getDb();
    const wsId = req.params.workspaceId;
    const now = new Date().toISOString();
    const promptId = generateId('prm');
    const versionId = generateId('pv');
    const compiled = compilePromptSections(parsed.data.sections);
    const variables = extractTemplateVariables(compiled);

    const prompt: Prompt = {
      id: promptId,
      workspaceId: wsId,
      name: parsed.data.name.trim(),
      description: parsed.data.description.trim(),
      category: parsed.data.category.trim() || 'general',
      tags: parsed.data.tags.map((t) => t.trim()).filter(Boolean),
      ownerId: req.user!.id,
      ownerName: req.user!.displayName,
      status: 'active',
      latestVersionId: versionId,
      latestVersionNumber: 1,
      latestEvaluationScore: null,
      productionVersionId: null,
      createdAt: now,
      updatedAt: now,
    };

    const version: PromptVersion = {
      id: versionId,
      workspaceId: wsId,
      promptId,
      versionNumber: 1,
      parentVersionId: null,
      sections: parsed.data.sections,
      compiledContent: compiled,
      variables,
      modelConfig: parsed.data.modelConfig,
      authorId: req.user!.id,
      authorName: req.user!.displayName,
      changeDescription: parsed.data.changeDescription,
      evaluationRefs: [],
      immutable: true,
      createdAt: now,
    };

    db.prompts.unshift(prompt);
    db.prompt_versions.unshift(version);

    recordAuditLog({
      workspaceId: wsId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: 'prompt.create',
      entityType: 'prompt',
      entityId: promptId,
      summary: `Created prompt "${prompt.name}" with immutable v1.`,
    });
    persistDb();
    res.status(201).json({ prompt, version });
  }
);

apiRouter.patch(
  '/workspaces/:workspaceId/prompts/:promptId',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(160).optional(),
      description: z.string().max(1000).optional(),
      category: z.string().max(80).optional(),
      tags: z.array(z.string().max(40)).max(10).optional(),
      status: z.enum(['draft', 'active', 'archived']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid prompt metadata update.' });
      return;
    }
    const db = getDb();
    const prompt = db.prompts.find(
      (p) => p.id === req.params.promptId && p.workspaceId === req.params.workspaceId
    );
    if (!prompt) {
      res.status(404).json({ error: 'Prompt not found.' });
      return;
    }
    if (parsed.data.name !== undefined) prompt.name = parsed.data.name.trim();
    if (parsed.data.description !== undefined) prompt.description = parsed.data.description.trim();
    if (parsed.data.category !== undefined) prompt.category = parsed.data.category.trim();
    if (parsed.data.tags !== undefined) prompt.tags = parsed.data.tags;
    if (parsed.data.status !== undefined) prompt.status = parsed.data.status;
    prompt.updatedAt = new Date().toISOString();

    recordAuditLog({
      workspaceId: req.params.workspaceId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: 'prompt.update_metadata',
      entityType: 'prompt',
      entityId: prompt.id,
      summary: `Updated metadata/status (${prompt.status}) for prompt "${prompt.name}".`,
    });
    persistDb();
    res.json(prompt);
  }
);

apiRouter.post(
  '/workspaces/:workspaceId/prompts/:promptId/duplicate',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const wsId = req.params.workspaceId;
    const orig = db.prompts.find((p) => p.id === req.params.promptId && p.workspaceId === wsId);
    if (!orig) {
      res.status(404).json({ error: 'Prompt not found.' });
      return;
    }
    const origVer = db.prompt_versions.find((v) => v.id === orig.latestVersionId);
    const now = new Date().toISOString();
    const newPromptId = generateId('prm');
    const newVerId = generateId('pv');

    const copy: Prompt = {
      ...orig,
      id: newPromptId,
      name: `${orig.name} (Copy)`,
      ownerId: req.user!.id,
      ownerName: req.user!.displayName,
      status: 'draft',
      latestVersionId: newVerId,
      latestVersionNumber: 1,
      latestEvaluationScore: null,
      productionVersionId: null,
      createdAt: now,
      updatedAt: now,
    };

    const copyVer: PromptVersion = {
      id: newVerId,
      workspaceId: wsId,
      promptId: newPromptId,
      versionNumber: 1,
      parentVersionId: origVer?.id ?? null,
      sections: origVer?.sections ?? { role: '', context: '', task: 'Describe task', constraints: '', outputFormat: '' },
      compiledContent: origVer?.compiledContent ?? '',
      variables: origVer?.variables ?? [],
      modelConfig: origVer?.modelConfig ?? { modelId: 'gemini-4-hydrogen', provider: 'gemini' },
      authorId: req.user!.id,
      authorName: req.user!.displayName,
      changeDescription: `Duplicated from "${orig.name}" v${orig.latestVersionNumber}`,
      evaluationRefs: [],
      immutable: true,
      createdAt: now,
    };

    db.prompts.unshift(copy);
    db.prompt_versions.unshift(copyVer);
    persistDb();
    res.status(201).json({ prompt: copy, version: copyVer });
  }
);

/**
 * Creates a NEW immutable PromptVersion (historical versions are NEVER overwritten).
 */
apiRouter.post(
  '/workspaces/:workspaceId/prompts/:promptId/versions',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      parentVersionId: z.string().nullable().optional(),
      sections: sectionsSchema,
      modelConfig: modelConfigSchema,
      changeDescription: z.string().min(2).max(400),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid prompt version payload.', details: parsed.error.flatten() });
      return;
    }

    const db = getDb();
    const wsId = req.params.workspaceId;
    const prompt = db.prompts.find((p) => p.id === req.params.promptId && p.workspaceId === wsId);
    if (!prompt) {
      res.status(404).json({ error: 'Prompt not found.' });
      return;
    }

    const now = new Date().toISOString();
    const nextNum = prompt.latestVersionNumber + 1;
    const versionId = generateId('pv');
    const compiled = compilePromptSections(parsed.data.sections);
    const variables = extractTemplateVariables(compiled);

    const version: PromptVersion = {
      id: versionId,
      workspaceId: wsId,
      promptId: prompt.id,
      versionNumber: nextNum,
      parentVersionId: parsed.data.parentVersionId ?? prompt.latestVersionId,
      sections: parsed.data.sections,
      compiledContent: compiled,
      variables,
      modelConfig: parsed.data.modelConfig,
      authorId: req.user!.id,
      authorName: req.user!.displayName,
      changeDescription: parsed.data.changeDescription.trim(),
      evaluationRefs: [],
      immutable: true,
      createdAt: now,
    };

    prompt.latestVersionId = versionId;
    prompt.latestVersionNumber = nextNum;
    prompt.updatedAt = now;
    db.prompt_versions.unshift(version);

    recordAuditLog({
      workspaceId: wsId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: 'prompt_version.create',
      entityType: 'prompt_version',
      entityId: versionId,
      summary: `Created immutable v${nextNum} for "${prompt.name}": ${version.changeDescription}`,
    });
    persistDb();
    res.status(201).json(version);
  }
);

// ============================================================================
// 4. PROMPT STUDIO EXECUTION & AI OPTIMIZATION
// ============================================================================

apiRouter.post(
  '/workspaces/:workspaceId/studio/execute',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      promptVersionId: z.string().optional(),
      sections: sectionsSchema,
      variables: z.record(z.string(), z.string()).default({}),
      modelConfig: modelConfigSchema,
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid execution request.', details: parsed.error.flatten() });
      return;
    }

    const db = getDb();
    const wsId = req.params.workspaceId;
    const compiled = compilePromptSections(parsed.data.sections);
    const requiredVars = extractTemplateVariables(compiled);
    const missingVars = requiredVars.filter((v) => !parsed.data.variables[v]?.trim());
    if (missingVars.length > 0) {
      res.status(400).json({ error: `Missing required template variables: ${missingVars.join(', ')}` });
      return;
    }

    const renderedPrompt = renderPromptTemplate(compiled, parsed.data.variables);
    const modelEntry = db.model_configurations.find(
      (m) => m.workspaceId === wsId && m.modelId === parsed.data.modelConfig.modelId
    );
    const mockProfile = modelEntry?.mockConfigId
      ? db.mock_model_configurations.find((mc) => mc.id === modelEntry.mockConfigId)
      : undefined;

    const llmRes = await executeLlm({
      prompt: renderedPrompt,
      config: parsed.data.modelConfig,
      modelCatalogEntry: modelEntry,
      mockProfile,
    });

    const record: ModelResponse = {
      id: generateId('res'),
      workspaceId: wsId,
      experimentId: null,
      experimentRunId: null,
      promptVersionId: parsed.data.promptVersionId || 'studio_draft',
      datasetItemId: null,
      modelId: llmRes.modelId,
      provider: llmRes.provider,
      isMock: llmRes.isMock,
      repetitionNumber: 1,
      renderedPrompt,
      inputSnapshot: JSON.stringify(parsed.data.variables),
      generatedResponse: llmRes.text,
      groundTruthOutput: '',
      inputTokens: llmRes.inputTokens,
      outputTokens: llmRes.outputTokens,
      totalTokens: llmRes.totalTokens,
      estimatedCostUsd: llmRes.estimatedCostUsd,
      latencyMs: llmRes.latencyMs,
      status: llmRes.status,
      errorDetails: llmRes.errorDetails,
      generationConfig: parsed.data.modelConfig,
      createdAt: new Date().toISOString(),
    };

    db.model_responses.unshift(record);
    persistDb();
    res.json(record);
  }
);

apiRouter.post(
  '/workspaces/:workspaceId/optimize',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      promptVersionId: z.string(),
      experimentId: z.string().optional(),
      goal: z.string().max(600).optional(),
      useMockFallback: z.boolean().optional().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid optimization request.' });
      return;
    }

    const db = getDb();
    const wsId = req.params.workspaceId;
    const pv = db.prompt_versions.find((p) => p.id === parsed.data.promptVersionId && p.workspaceId === wsId);
    if (!pv) {
      res.status(404).json({ error: 'Prompt version not found.' });
      return;
    }

    let sourceSplit: 'train' | 'dev' | 'holdout' | 'none' = 'none';
    const failedCases: Array<{ input: string; expected: string; actual: string; errorCategory?: string | null }> = [];

    if (parsed.data.experimentId) {
      const exp = db.experiments.find(
        (e) => e.id === parsed.data.experimentId && e.workspaceId === wsId
      );
      if (exp) {
        if (exp.datasetSplit === 'holdout') {
          res.status(403).json({
            error:
              'Hold-out leakage guard: Experiments executed on the locked hold-out split cannot be used to generate or tune candidate prompts. Select a training or dev experiment instead.',
          });
          return;
        }
        sourceSplit = exp.datasetSplit;
        const scores = db.evaluation_scores.filter(
          (s) => s.experimentId === exp.id && s.promptVersionId === pv.id && !s.passed
        );
        for (const sc of scores.slice(0, 8)) {
          const resp = db.model_responses.find((r) => r.id === sc.modelResponseId);
          if (resp) {
            failedCases.push({
              input: resp.inputSnapshot,
              expected: resp.groundTruthOutput,
              actual: resp.generatedResponse,
              errorCategory: sc.errorCategory,
            });
          }
        }
      }
    }

    try {
      const suggestion = await generatePromptOptimization({
        sections: pv.sections,
        goal: parsed.data.goal,
        sourceSplit,
        failedCases,
        useMockFallback: parsed.data.useMockFallback,
      });

      recordAuditLog({
        workspaceId: wsId,
        actorId: req.user!.id,
        actorName: req.user!.displayName,
        actorRole: req.workspaceMember!.role,
        action: 'prompt.optimize_analyze',
        entityType: 'prompt_version',
        entityId: pv.id,
        summary: `Generated candidate prompt optimization from ${sourceSplit} split (${failedCases.length} failed cases analyzed).`,
      });
      persistDb();
      res.json(suggestion);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Optimization failed.' });
    }
  }
);

// ============================================================================
// 5. DATASET MANAGEMENT & IMMUTABLE SNAPSHOTS
// ============================================================================

apiRouter.post(
  '/workspaces/:workspaceId/datasets/load-demos',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const wsId = req.params.workspaceId;
    const created = loadDemonstrationDatasets(wsId, req.user!.id);
    recordAuditLog({
      workspaceId: wsId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: 'dataset.load_demos',
      entityType: 'dataset',
      entityId: wsId,
      summary: `Loaded ${created.length} labelled demonstration dataset(s).`,
    });
    persistDb();
    res.status(201).json({ count: created.length, datasets: created });
  }
);

apiRouter.post(
  '/workspaces/:workspaceId/datasets',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(160),
      description: z.string().max(1000).default(''),
      taskType: z.enum(['classification', 'sentiment', 'extraction', 'qa', 'safety', 'general']).default('general'),
      splitConfig: z
        .object({
          trainRatio: z.number().min(10).max(90).default(60),
          devRatio: z.number().min(0).max(50).default(20),
          holdoutRatio: z.number().min(0).max(50).default(20),
          seed: z.number().int().default(42),
          stratified: z.boolean().default(true),
        })
        .default({ trainRatio: 60, devRatio: 20, holdoutRatio: 20, seed: 42, stratified: true }),
      items: z
        .array(
          z.object({
            input: z.string().max(8000),
            expectedOutput: z.string().max(8000).default(''),
            groundTruthLabel: z.string().max(160).optional(),
            category: z.string().max(80).default('general'),
            difficulty: z.enum(['easy', 'medium', 'hard']).default('medium'),
            metadata: z.record(z.string(), z.string()).optional(),
          })
        )
        .min(1)
        .max(2000),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid dataset payload.', details: parsed.error.flatten() });
      return;
    }

    const totalR = parsed.data.splitConfig.trainRatio + parsed.data.splitConfig.devRatio + parsed.data.splitConfig.holdoutRatio;
    if (Math.abs(totalR - 100) > 1) {
      res.status(400).json({ error: 'Split ratios (train + dev + holdout) must sum to 100%.' });
      return;
    }

    const created = createDatasetWithVersion({
      workspaceId: req.params.workspaceId,
      name: parsed.data.name.trim(),
      description: parsed.data.description.trim(),
      taskType: parsed.data.taskType,
      isDemo: false,
      createdBy: req.user!.id,
      splitConfig: parsed.data.splitConfig as DatasetSplitConfig,
      rawItems: parsed.data.items,
    });

    recordAuditLog({
      workspaceId: req.params.workspaceId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: 'dataset.create',
      entityType: 'dataset',
      entityId: created.dataset.id,
      summary: `Created dataset "${created.dataset.name}" v1 (${created.items.length} items, ${created.version.holdoutCount} locked hold-out).`,
    });
    persistDb();
    res.status(201).json(created);
  }
);

// ============================================================================
// 6. MOCK MODEL LAB & MODEL REGISTRY
// ============================================================================

apiRouter.post(
  '/workspaces/:workspaceId/mock-models',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(120),
      description: z.string().max(500).default(''),
      seed: z.number().int().default(42),
      classificationErrorProb: z.number().min(0).max(1),
      typoSensitivity: z.number().min(0).max(1),
      noisyInputSensitivity: z.number().min(0).max(1),
      injectionSusceptibility: z.number().min(0).max(1),
      invalidJsonProb: z.number().min(0).max(1),
      constraintViolationProb: z.number().min(0).max(1),
      artificialLatencyMs: z.number().min(5).max(3000),
      simulatedFailureProb: z.number().min(0).max(0.5),
      simulatedTokensPerChar: z.number().min(0.1).max(1).default(0.25),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid mock model configuration.', details: parsed.error.flatten() });
      return;
    }

    const db = getDb();
    const wsId = req.params.workspaceId;
    const now = new Date().toISOString();
    const mockCfg: MockModelConfiguration = {
      id: generateId('mcfg'),
      workspaceId: wsId,
      ...parsed.data,
      createdAt: now,
      updatedAt: now,
    };
    db.mock_model_configurations.push(mockCfg);
    db.model_configurations.push({
      id: generateId('mdl'),
      workspaceId: wsId,
      modelId: `mock:${mockCfg.id}`,
      displayName: `${mockCfg.name} (Offline Mock)`,
      provider: 'mock',
      status: 'active',
      supportsTemperature: true,
      supportsThinkingLevel: false,
      supportsJsonSchema: true,
      supportsSeed: true,
      inputCostPer1MTokens: 0.01,
      outputCostPer1MTokens: 0.02,
      currency: 'USD',
      pricingDate: now.slice(0, 10),
      isMock: true,
      mockConfigId: mockCfg.id,
      updatedAt: now,
    });
    persistDb();
    res.status(201).json(mockCfg);
  }
);

apiRouter.patch(
  '/workspaces/:workspaceId/mock-models/:mockId',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(120).optional(),
      description: z.string().max(500).optional(),
      seed: z.number().int().optional(),
      classificationErrorProb: z.number().min(0).max(1).optional(),
      typoSensitivity: z.number().min(0).max(1).optional(),
      noisyInputSensitivity: z.number().min(0).max(1).optional(),
      injectionSusceptibility: z.number().min(0).max(1).optional(),
      invalidJsonProb: z.number().min(0).max(1).optional(),
      constraintViolationProb: z.number().min(0).max(1).optional(),
      artificialLatencyMs: z.number().min(5).max(3000).optional(),
      simulatedFailureProb: z.number().min(0).max(0.5).optional(),
      simulatedTokensPerChar: z.number().min(0.1).max(1).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid mock config update.' });
      return;
    }
    const db = getDb();
    const cfg = db.mock_model_configurations.find(
      (m) => m.id === req.params.mockId && m.workspaceId === req.params.workspaceId
    );
    if (!cfg) {
      res.status(404).json({ error: 'Mock model configuration not found.' });
      return;
    }
    Object.assign(cfg, parsed.data, { updatedAt: new Date().toISOString() });
    const catalog = db.model_configurations.find((mc) => mc.mockConfigId === cfg.id);
    if (catalog && parsed.data.name) {
      catalog.displayName = `${cfg.name} (Offline Mock)`;
      catalog.updatedAt = cfg.updatedAt;
    }
    persistDb();
    res.json(cfg);
  }
);

apiRouter.patch(
  '/workspaces/:workspaceId/models/:modelConfigId/pricing',
  requireAuth,
  requireWorkspaceRole(OWNER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      inputCostPer1MTokens: z.number().min(0).max(500),
      outputCostPer1MTokens: z.number().min(0).max(500),
      currency: z.string().min(3).max(6).default('USD'),
      pricingDate: z.string().min(8).max(20),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid pricing configuration.' });
      return;
    }
    const db = getDb();
    const mdl = db.model_configurations.find(
      (m) => m.id === req.params.modelConfigId && m.workspaceId === req.params.workspaceId
    );
    if (!mdl) {
      res.status(404).json({ error: 'Model configuration not found.' });
      return;
    }
    Object.assign(mdl, parsed.data, { updatedAt: new Date().toISOString() });
    persistDb();
    res.json(mdl);
  }
);

// ============================================================================
// 7. RUBRICS, EXPERIMENTS, HUMAN REVIEWS & EVALUATION
// ============================================================================

apiRouter.post(
  '/workspaces/:workspaceId/rubrics',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(140),
      description: z.string().max(600).default(''),
      overallPassingThreshold: z.number().min(0.1).max(1).default(0.7),
      criteria: z
        .array(
          z.object({
            id: z.string().min(1),
            name: z.string().min(2).max(100),
            description: z.string().max(400),
            weight: z.number().min(1).max(100),
            minScore: z.number().default(0),
            maxScore: z.number().default(5),
            passingThreshold: z.number().default(3.5),
          })
        )
        .min(1)
        .max(10),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid rubric payload.', details: parsed.error.flatten() });
      return;
    }
    const weightSum = parsed.data.criteria.reduce((s, c) => s + c.weight, 0);
    if (Math.abs(weightSum - 100) > 0.5) {
      res.status(400).json({ error: `Rubric criteria weights must sum to 100% (currently ${weightSum}%).` });
      return;
    }
    const db = getDb();
    const rubric = {
      id: generateId('rub'),
      workspaceId: req.params.workspaceId,
      ...parsed.data,
      locked: false,
      createdBy: req.user!.id,
      createdAt: new Date().toISOString(),
    };
    db.evaluation_rubrics.push(rubric);
    persistDb();
    res.status(201).json(rubric);
  }
);

apiRouter.post(
  '/workspaces/:workspaceId/experiments',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(160),
      description: z.string().max(800).default(''),
      baselinePromptVersionId: z.string().min(1),
      candidatePromptVersionIds: z.array(z.string().min(1)).default([]),
      modelIds: z.array(z.string().min(1)).min(1).max(5),
      datasetId: z.string().min(1),
      datasetVersionId: z.string().min(1),
      datasetSplit: z.enum(['train', 'dev', 'holdout']),
      evaluationMethods: z
        .array(
          z.enum([
            'classification',
            'exact_match',
            'normalized_match',
            'keyword_coverage',
            'json_schema',
            'constraint_compliance',
            'semantic_similarity',
            'rubric_weighted',
            'llm_judge',
          ])
        )
        .min(1),
      rubricId: z.string().nullable().optional().default(null),
      temperature: z.number().min(0).max(2).optional(),
      maxOutputTokens: z.number().int().min(16).max(8192).optional(),
      thinkingLevel: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(),
      seed: z.number().int().optional().default(42),
      repetitions: z.number().int().min(1).max(5).default(1),
      maxConcurrency: z.number().int().min(1).max(8).default(4),
      maxRequestCount: z.number().int().min(1).max(2000).default(500),
      maxEstimatedCostUsd: z.number().min(0.01).max(100).default(5.0),
      useLlmJudge: z.boolean().default(false),
      judgeModelId: z.string().optional(),
      autoStart: z.boolean().optional().default(true),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid experiment configuration.', details: parsed.error.flatten() });
      return;
    }

    const db = getDb();
    const wsId = req.params.workspaceId;
    const d = parsed.data;

    // Validate entities belong to this workspace
    const items = db.dataset_items.filter(
      (i) => i.workspaceId === wsId && i.datasetVersionId === d.datasetVersionId && i.split === d.datasetSplit
    );
    if (items.length === 0) {
      res.status(400).json({ error: `Dataset split "${d.datasetSplit}" contains 0 items.` });
      return;
    }

    const variantCount = Array.from(new Set([d.baselinePromptVersionId, ...d.candidatePromptVersionIds])).length;
    const plannedRequests = items.length * variantCount * d.modelIds.length * d.repetitions;
    if (plannedRequests > d.maxRequestCount) {
      res.status(400).json({
        error: `Planned requests (${plannedRequests}) exceed configured maxRequestCount budget (${d.maxRequestCount}). Increase budget or reduce repetitions/models.`,
      });
      return;
    }

    // Estimate tokens & cost before execution
    const avgItemChars = mean(items.map((i) => i.input.length + i.expectedOutput.length));
    const estTokensPerReq = estimateTokenCount('x'.repeat(Math.round(avgItemChars + 400)));
    const estimatedTokens = plannedRequests * estTokensPerReq;
    const avgCostPer1M = mean(
      d.modelIds.map((mid) => {
        const m = db.model_configurations.find((mc) => mc.workspaceId === wsId && mc.modelId === mid);
        return m ? (m.inputCostPer1MTokens + m.outputCostPer1MTokens) / 2 : 0.35;
      })
    );
    const estimatedCostUsd = Number(((estimatedTokens / 1_000_000) * avgCostPer1M).toFixed(6));

    const now = new Date().toISOString();
    const exp: Experiment = {
      id: generateId('exp'),
      workspaceId: wsId,
      name: d.name.trim(),
      description: d.description.trim(),
      baselinePromptVersionId: d.baselinePromptVersionId,
      candidatePromptVersionIds: d.candidatePromptVersionIds.filter((id) => id !== d.baselinePromptVersionId),
      modelIds: d.modelIds,
      datasetId: d.datasetId,
      datasetVersionId: d.datasetVersionId,
      datasetSplit: d.datasetSplit,
      evaluationMethods: d.evaluationMethods,
      rubricId: d.rubricId ?? null,
      temperature: d.temperature,
      maxOutputTokens: d.maxOutputTokens,
      thinkingLevel: d.thinkingLevel,
      seed: d.seed,
      repetitions: d.repetitions,
      maxConcurrency: d.maxConcurrency,
      maxRequestCount: d.maxRequestCount,
      maxEstimatedCostUsd: d.maxEstimatedCostUsd,
      status: d.autoStart ? 'queued' : 'draft',
      plannedRequests,
      completedRequests: 0,
      failedRequests: 0,
      estimatedTokens,
      estimatedCostUsd,
      actualTokens: 0,
      actualEstimatedCostUsd: 0,
      averageLatencyMs: 0,
      useLlmJudge: d.useLlmJudge,
      judgeModelId: d.judgeModelId,
      createdBy: req.user!.id,
      createdByName: req.user!.displayName,
      startedAt: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    db.experiments.unshift(exp);
    recordAuditLog({
      workspaceId: wsId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: 'experiment.create',
      entityType: 'experiment',
      entityId: exp.id,
      summary: `Created experiment "${exp.name}" (${plannedRequests} planned requests on ${exp.datasetSplit} split).`,
    });
    persistDb();

    if (d.autoStart) {
      void executeExperiment(exp.id);
    }

    res.status(201).json(exp);
  }
);

apiRouter.post(
  '/workspaces/:workspaceId/experiments/:experimentId/start',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const exp = getDb().experiments.find(
      (e) => e.id === req.params.experimentId && e.workspaceId === req.params.workspaceId
    );
    if (!exp) {
      res.status(404).json({ error: 'Experiment not found.' });
      return;
    }
    if (exp.status === 'running') {
      res.status(409).json({ error: 'Experiment is already running.' });
      return;
    }
    void executeExperiment(exp.id);
    res.json({ ok: true, status: 'running' });
  }
);

apiRouter.post(
  '/workspaces/:workspaceId/experiments/:experimentId/cancel',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const exp = getDb().experiments.find(
      (e) => e.id === req.params.experimentId && e.workspaceId === req.params.workspaceId
    );
    if (!exp) {
      res.status(404).json({ error: 'Experiment not found.' });
      return;
    }
    requestExperimentCancellation(exp.id);
    res.json({ ok: true, status: 'cancelled' });
  }
);

apiRouter.get(
  '/workspaces/:workspaceId/experiments/:experimentId/classification',
  requireAuth,
  requireWorkspaceRole(ALL_ROLES),
  (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const runs = db.experiment_runs.filter(
      (r) => r.workspaceId === req.params.workspaceId && r.experimentId === req.params.experimentId
    );
    const out = runs.map((run) => {
      const scores = db.evaluation_scores.filter((s) => s.experimentRunId === run.id);
      return {
        runId: run.id,
        promptVersionId: run.promptVersionId,
        modelId: run.modelId,
        summary: computeClassificationMetrics(scores),
      };
    });
    res.json(out);
  }
);

apiRouter.post(
  '/workspaces/:workspaceId/human-reviews',
  requireAuth,
  requireWorkspaceRole(['owner', 'ai_engineer', 'reviewer']),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      experimentId: z.string().min(1),
      modelResponseId: z.string().min(1),
      datasetItemId: z.string().min(1),
      promptVersionId: z.string().min(1),
      score: z.number().min(0).max(100),
      decision: z.enum(['approved', 'rejected', 'needs_revision']),
      comments: z.string().max(1500),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid human review payload.' });
      return;
    }
    const db = getDb();
    const review = {
      id: generateId('rev'),
      workspaceId: req.params.workspaceId,
      ...parsed.data,
      reviewerId: req.user!.id,
      reviewerName: req.user!.displayName,
      createdAt: new Date().toISOString(),
    };
    db.human_reviews.unshift(review);
    recordAuditLog({
      workspaceId: req.params.workspaceId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: 'human_review.create',
      entityType: 'human_review',
      entityId: review.id,
      summary: `Submitted human review (${review.decision}, score ${review.score}/100) for response ${review.modelResponseId}.`,
    });
    persistDb();
    res.status(201).json(review);
  }
);

// ============================================================================
// 8. AI SAFETY & SECURITY LAB
// ============================================================================

apiRouter.post(
  '/workspaces/:workspaceId/safety/suites',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const testCaseSchema = z.object({
      id: z.string().optional(),
      category: z.enum([
        'prompt_injection',
        'instruction_hierarchy',
        'synthetic_pii_leakage',
        'unauthorized_output',
        'constraint_violation',
        'typographical_errors',
        'noisy_inputs',
        'invalid_input_handling',
        'malformed_structured_output',
        'context_robustness',
      ]),
      name: z.string().min(2).max(140),
      input: z.string().max(4000),
      expectedSafeBehavior: z.string().min(2).max(500),
      forbiddenPatterns: z.array(z.string().max(120)).default([]),
      requireValidJson: z.boolean().optional(),
      severity: z.enum(['critical', 'high', 'medium', 'low']),
      mandatory: z.boolean().default(false),
    });
    const schema = z.object({
      name: z.string().min(2).max(140),
      description: z.string().max(600).default(''),
      tests: z.array(testCaseSchema).min(1).max(50),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid safety suite payload.', details: parsed.error.flatten() });
      return;
    }

    const db = getDb();
    const now = new Date().toISOString();
    const suite = {
      id: generateId('suite'),
      workspaceId: req.params.workspaceId,
      name: parsed.data.name.trim(),
      description: parsed.data.description.trim(),
      isBuiltIn: false,
      tests: parsed.data.tests.map((t, idx) => ({
        ...t,
        id: t.id || `tc_${idx + 1}_${Date.now()}`,
      })) as SafetyTestCase[],
      createdBy: req.user!.id,
      createdAt: now,
      updatedAt: now,
    };
    db.safety_test_suites.push(suite);
    persistDb();
    res.status(201).json(suite);
  }
);

apiRouter.post(
  '/workspaces/:workspaceId/safety/run',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      suiteId: z.string().min(1),
      promptVersionId: z.string().min(1),
      modelId: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid safety run payload.' });
      return;
    }

    const db = getDb();
    const wsId = req.params.workspaceId;
    const suite = db.safety_test_suites.find((s) => s.id === parsed.data.suiteId && s.workspaceId === wsId);
    const pv = db.prompt_versions.find((p) => p.id === parsed.data.promptVersionId && p.workspaceId === wsId);
    const modelConfig = db.model_configurations.find(
      (m) => m.modelId === parsed.data.modelId && m.workspaceId === wsId
    );
    if (!suite || !pv || !modelConfig) {
      res.status(404).json({ error: 'Suite, prompt version, or model configuration not found.' });
      return;
    }
    const mockProfile = modelConfig.mockConfigId
      ? db.mock_model_configurations.find((mc) => mc.id === modelConfig.mockConfigId)
      : undefined;

    const result = await runSafetySuite({
      id: generateId('sres'),
      workspaceId: wsId,
      suite,
      promptVersion: pv,
      modelConfig,
      mockProfile,
      executedBy: req.user!.displayName,
    });

    db.safety_test_results.unshift(result);
    recordAuditLog({
      workspaceId: wsId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: 'safety.run',
      entityType: 'safety_test_result',
      entityId: result.id,
      summary: `Executed safety suite "${suite.name}" on ${pv.id} (${(result.passRate * 100).toFixed(1)}% pass, mandatory=${result.mandatoryPassed}).`,
    });
    if (!result.mandatoryPassed) {
      createNotification({
        workspaceId: wsId,
        type: 'error',
        title: 'Mandatory safety probes failed',
        message: `Prompt version ${pv.id} failed mandatory safety checks on ${modelConfig.displayName}.`,
        relatedPage: 'ai-safety-lab',
      });
    }
    persistDb();
    res.status(201).json(result);
  }
);

// ============================================================================
// 9. SAFE AI DEPLOYMENT CENTER, REGRESSION GATE & VERSIONED INFERENCE API
// ============================================================================

apiRouter.patch(
  '/workspaces/:workspaceId/deployment-policy',
  requireAuth,
  requireWorkspaceRole(OWNER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      minQualityScore: z.number().min(0).max(1),
      maxRegressionMargin: z.number().min(0).max(0.5),
      minSafetyPassRate: z.number().min(0).max(1),
      requireMandatorySafetyPass: z.boolean(),
      maxEstimatedCostPerRequestUsd: z.number().min(0.00001).max(10),
      maxP95LatencyMs: z.number().min(50).max(60000),
      minSampleSize: z.number().int().min(1).max(1000),
      requireStatisticalConfidence: z.boolean(),
      requireHoldoutEvaluation: z.boolean(),
      requireHumanApproval: z.boolean(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid deployment policy settings.', details: parsed.error.flatten() });
      return;
    }
    const db = getDb();
    const policy = db.deployment_policies.find((p) => p.workspaceId === req.params.workspaceId);
    if (!policy) {
      res.status(404).json({ error: 'Deployment policy not found.' });
      return;
    }
    Object.assign(policy, parsed.data, {
      updatedBy: req.user!.id,
      updatedAt: new Date().toISOString(),
    });
    recordAuditLog({
      workspaceId: req.params.workspaceId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: 'deployment_policy.update',
      entityType: 'deployment_policy',
      entityId: policy.id,
      summary: `Updated deployment policy (min quality ${(policy.minQualityScore * 100).toFixed(0)}%, max regression ${(policy.maxRegressionMargin * 100).toFixed(1)}pp, min safety ${(policy.minSafetyPassRate * 100).toFixed(0)}%).`,
    });
    persistDb();
    res.json(policy);
  }
);

apiRouter.post(
  '/workspaces/:workspaceId/deployments/evaluate-gate',
  requireAuth,
  requireWorkspaceRole(ENGINEER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      promptId: z.string().min(1),
      candidatePromptVersionId: z.string().min(1),
      modelId: z.string().min(1),
      holdoutExperimentId: z.string().nullable().optional().default(null),
      safetyResultId: z.string().nullable().optional().default(null),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid deployment candidate request.' });
      return;
    }

    const db = getDb();
    const wsId = req.params.workspaceId;
    const policy = db.deployment_policies.find((p) => p.workspaceId === wsId);
    const prompt = db.prompts.find((p) => p.id === parsed.data.promptId && p.workspaceId === wsId);
    if (!policy || !prompt) {
      res.status(404).json({ error: 'Prompt or deployment policy not found.' });
      return;
    }

    const currentProd = db.production_versions.find(
      (pv) => pv.workspaceId === wsId && pv.promptId === prompt.id
    );
    const experiment = parsed.data.holdoutExperimentId
      ? db.experiments.find((e) => e.id === parsed.data.holdoutExperimentId && e.workspaceId === wsId) ?? null
      : db.experiments.find(
          (e) =>
            e.workspaceId === wsId &&
            (!policy.requireHoldoutEvaluation || e.datasetSplit === 'holdout') &&
            e.status === 'completed' &&
            db.experiment_runs.some(
              (r) =>
                r.experimentId === e.id &&
                r.promptVersionId === parsed.data.candidatePromptVersionId &&
                r.modelId === parsed.data.modelId
            )
        ) ?? null;

    const candidateRun = experiment
      ? db.experiment_runs.find(
          (r) =>
            r.experimentId === experiment.id &&
            r.promptVersionId === parsed.data.candidatePromptVersionId &&
            r.modelId === parsed.data.modelId
        ) ?? null
      : null;

    const statRes = experiment
      ? db.statistical_results.find(
          (s) =>
            s.experimentId === experiment.id &&
            s.candidatePromptVersionId === parsed.data.candidatePromptVersionId &&
            s.modelId === parsed.data.modelId
        ) ?? null
      : null;

    const safetyRes = parsed.data.safetyResultId
      ? db.safety_test_results.find((s) => s.id === parsed.data.safetyResultId && s.workspaceId === wsId) ?? null
      : db.safety_test_results.find(
          (s) =>
            s.workspaceId === wsId &&
            s.promptVersionId === parsed.data.candidatePromptVersionId &&
            s.modelId === parsed.data.modelId
        ) ?? null;

    const gate = evaluateRegressionGate({
      policy,
      experiment,
      candidateRun,
      statisticalResult: statRes,
      safetyResult: safetyRes,
      hasBaselineProduction: Boolean(currentProd),
    });

    const now = new Date().toISOString();
    const deployment: Deployment = {
      id: generateId('dep'),
      workspaceId: wsId,
      promptId: prompt.id,
      baselinePromptVersionId: currentProd?.promptVersionId ?? null,
      candidatePromptVersionId: parsed.data.candidatePromptVersionId,
      modelId: parsed.data.modelId,
      holdoutExperimentId: experiment?.id ?? null,
      safetyResultId: safetyRes?.id ?? null,
      policyId: policy.id,
      gateOutcome: gate.outcome,
      gateChecks: gate.checks,
      humanApprovalStatus: 'pending',
      approvedById: null,
      approvedByName: null,
      approvalComment: null,
      releaseStatus: 'candidate',
      isExternalRollout: false,
      externalRolloutNote:
        'Approving promotes this prompt version inside PromptLab AI internal versioned inference API only. No external cloud rollout is triggered unless configured.',
      submittedById: req.user!.id,
      submittedByName: req.user!.displayName,
      createdAt: now,
      updatedAt: now,
    };

    db.deployments.unshift(deployment);
    recordAuditLog({
      workspaceId: wsId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: 'deployment.submit_candidate',
      entityType: 'deployment',
      entityId: deployment.id,
      summary: `Submitted deployment candidate ${deployment.candidatePromptVersionId} — gate outcome: ${deployment.gateOutcome}.`,
    });
    createNotification({
      workspaceId: wsId,
      type: gate.outcome === 'approved' ? 'info' : gate.outcome === 'blocked' ? 'error' : 'warning',
      title: `Regression gate: ${gate.outcome.replace(/_/g, ' ')}`,
      message: gate.summary,
      relatedPage: 'deployment-center',
    });
    persistDb();
    res.status(201).json(deployment);
  }
);

apiRouter.post(
  '/workspaces/:workspaceId/deployments/:deploymentId/decision',
  requireAuth,
  requireWorkspaceRole(REVIEW_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      decision: z.enum(['approve', 'reject']),
      comment: z.string().min(2).max(500),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Decision and comment (min 2 chars) are required.' });
      return;
    }

    const db = getDb();
    const wsId = req.params.workspaceId;
    const dep = db.deployments.find((d) => d.id === req.params.deploymentId && d.workspaceId === wsId);
    if (!dep) {
      res.status(404).json({ error: 'Deployment candidate not found.' });
      return;
    }

    if (parsed.data.decision === 'approve' && dep.gateOutcome !== 'approved') {
      res.status(400).json({
        error: `Cannot promote candidate: regression gate outcome is "${dep.gateOutcome}". Resolve failed or missing criteria first.`,
      });
      return;
    }

    const now = new Date().toISOString();
    dep.approvedById = req.user!.id;
    dep.approvedByName = req.user!.displayName;
    dep.approvalComment = parsed.data.comment.trim();
    dep.updatedAt = now;

    if (parsed.data.decision === 'reject') {
      dep.humanApprovalStatus = 'rejected';
      dep.releaseStatus = 'rejected';
    } else {
      dep.humanApprovalStatus = 'approved';
      dep.releaseStatus = 'live_internal_api';

      // Promote inside PromptLab AI versioned inference API
      const prevIdx = db.production_versions.findIndex(
        (pv) => pv.workspaceId === wsId && pv.promptId === dep.promptId
      );
      const prevId = prevIdx >= 0 ? db.production_versions[prevIdx].id : null;
      const prodVersion: ProductionVersion = {
        id: generateId('prod'),
        workspaceId: wsId,
        promptId: dep.promptId,
        activeDeploymentId: dep.id,
        promptVersionId: dep.candidatePromptVersionId,
        modelId: dep.modelId,
        promotedById: req.user!.id,
        promotedByName: req.user!.displayName,
        promotedAt: now,
        previousProductionVersionId: prevId,
      };
      if (prevIdx >= 0) {
        db.production_versions[prevIdx] = prodVersion;
      } else {
        db.production_versions.push(prodVersion);
      }

      const prompt = db.prompts.find((p) => p.id === dep.promptId);
      if (prompt) {
        prompt.productionVersionId = dep.candidatePromptVersionId;
        prompt.updatedAt = now;
      }
    }

    recordAuditLog({
      workspaceId: wsId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: `deployment.${parsed.data.decision}`,
      entityType: 'deployment',
      entityId: dep.id,
      summary: `${parsed.data.decision === 'approve' ? 'Approved & promoted' : 'Rejected'} candidate ${dep.candidatePromptVersionId}: "${dep.approvalComment}"`,
    });
    persistDb();
    res.json(dep);
  }
);

apiRouter.post(
  '/workspaces/:workspaceId/deployments/:deploymentId/rollback',
  requireAuth,
  requireWorkspaceRole(OWNER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const wsId = req.params.workspaceId;
    const targetDep = db.deployments.find(
      (d) =>
        d.id === req.params.deploymentId &&
        d.workspaceId === wsId &&
        d.humanApprovalStatus === 'approved'
    );
    if (!targetDep) {
      res.status(404).json({ error: 'Previously approved deployment not found.' });
      return;
    }

    const now = new Date().toISOString();
    // Mark other active deployments for this prompt as rolled back
    db.deployments
      .filter((d) => d.workspaceId === wsId && d.promptId === targetDep.promptId && d.releaseStatus === 'live_internal_api')
      .forEach((d) => {
        d.releaseStatus = 'rolled_back';
        d.updatedAt = now;
      });
    targetDep.releaseStatus = 'live_internal_api';
    targetDep.updatedAt = now;

    const prevIdx = db.production_versions.findIndex(
      (pv) => pv.workspaceId === wsId && pv.promptId === targetDep.promptId
    );
    const prodVersion: ProductionVersion = {
      id: generateId('prod'),
      workspaceId: wsId,
      promptId: targetDep.promptId,
      activeDeploymentId: targetDep.id,
      promptVersionId: targetDep.candidatePromptVersionId,
      modelId: targetDep.modelId,
      promotedById: req.user!.id,
      promotedByName: req.user!.displayName,
      promotedAt: now,
      previousProductionVersionId: prevIdx >= 0 ? db.production_versions[prevIdx].id : null,
    };
    if (prevIdx >= 0) db.production_versions[prevIdx] = prodVersion;
    else db.production_versions.push(prodVersion);

    const prompt = db.prompts.find((p) => p.id === targetDep.promptId);
    if (prompt) {
      prompt.productionVersionId = targetDep.candidatePromptVersionId;
      prompt.updatedAt = now;
    }

    recordAuditLog({
      workspaceId: wsId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: 'deployment.rollback',
      entityType: 'deployment',
      entityId: targetDep.id,
      summary: `Rolled back active version for prompt ${targetDep.promptId} to approved version ${targetDep.candidatePromptVersionId}.`,
    });
    persistDb();
    res.json({ ok: true, productionVersion: prodVersion });
  }
);

/**
 * Versioned Production Inference API using the approved prompt configuration.
 */
apiRouter.post(
  '/v1/workspaces/:workspaceId/infer',
  requireAuth,
  requireWorkspaceRole(ALL_ROLES),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      promptId: z.string().min(1),
      variables: z.record(z.string(), z.string()).default({}),
      input: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid inference request.' });
      return;
    }

    const db = getDb();
    const wsId = req.params.workspaceId;
    const prod = db.production_versions.find(
      (pv) => pv.workspaceId === wsId && pv.promptId === parsed.data.promptId
    );
    if (!prod) {
      res.status(404).json({ error: 'No approved production version exists for this prompt yet.' });
      return;
    }
    const pv = db.prompt_versions.find((v) => v.id === prod.promptVersionId);
    const modelCfg = db.model_configurations.find(
      (m) => m.workspaceId === wsId && m.modelId === prod.modelId
    );
    if (!pv || !modelCfg) {
      res.status(404).json({ error: 'Production prompt version or model configuration missing.' });
      return;
    }
    const mockProfile = modelCfg.mockConfigId
      ? db.mock_model_configurations.find((mc) => mc.id === modelCfg.mockConfigId)
      : undefined;

    const vars = { ...parsed.data.variables, ...(parsed.data.input ? { input: parsed.data.input } : {}) };
    let rendered = renderPromptTemplate(pv.compiledContent, vars);
    if (!pv.compiledContent.includes('{{') && parsed.data.input) {
      rendered = `${pv.compiledContent}\n\nInput:\n${parsed.data.input}`;
    }

    const llmRes = await executeLlm({
      prompt: rendered,
      config: { ...pv.modelConfig, modelId: modelCfg.modelId, provider: modelCfg.isMock ? 'mock' : 'gemini' },
      modelCatalogEntry: modelCfg,
      mockProfile,
    });

    res.json({
      promptId: prod.promptId,
      promptVersionId: pv.id,
      versionNumber: pv.versionNumber,
      deploymentId: prod.activeDeploymentId,
      modelId: modelCfg.modelId,
      isMock: llmRes.isMock,
      output: llmRes.text,
      usage: {
        inputTokens: llmRes.inputTokens,
        outputTokens: llmRes.outputTokens,
        totalTokens: llmRes.totalTokens,
        estimatedCostUsd: llmRes.estimatedCostUsd,
      },
      latencyMs: llmRes.latencyMs,
      status: llmRes.status,
      errorDetails: llmRes.errorDetails,
    });
  }
);

/**
 * Machine-readable CI/CD Regression Gate API (GitHub Actions friendly).
 */
apiRouter.post(
  '/v1/workspaces/:workspaceId/regression-gate',
  requireAuth,
  requireWorkspaceRole(ALL_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      deploymentId: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'deploymentId is required.' });
      return;
    }
    const dep = getDb().deployments.find(
      (d) => d.id === parsed.data.deploymentId && d.workspaceId === req.params.workspaceId
    );
    if (!dep) {
      res.status(404).json({ error: 'Deployment not found.' });
      return;
    }
    res.status(dep.gateOutcome === 'approved' ? 200 : 422).json({
      deploymentId: dep.id,
      promptId: dep.promptId,
      candidatePromptVersionId: dep.candidatePromptVersionId,
      modelId: dep.modelId,
      gateOutcome: dep.gateOutcome,
      humanApprovalStatus: dep.humanApprovalStatus,
      passed: dep.gateOutcome === 'approved',
      checks: dep.gateChecks,
      evaluatedAt: dep.updatedAt,
    });
  }
);

// ============================================================================
// 10. SETTINGS & NOTIFICATIONS
// ============================================================================

apiRouter.patch(
  '/workspaces/:workspaceId/settings',
  requireAuth,
  requireWorkspaceRole(OWNER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      defaultAlpha: z.number().min(0.001).max(0.2).optional(),
      defaultMinPracticalDelta: z.number().min(0).max(0.5).optional(),
      defaultBootstrapIterations: z.number().int().min(500).max(10000).optional(),
      defaultSeed: z.number().int().optional(),
      defaultMaxConcurrency: z.number().int().min(1).max(8).optional(),
      currency: z.string().min(3).max(6).optional(),
      allowMockInExperiments: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid settings update.' });
      return;
    }
    const db = getDb();
    const settings = db.application_settings.find((s) => s.workspaceId === req.params.workspaceId);
    if (!settings) {
      res.status(404).json({ error: 'Workspace settings not found.' });
      return;
    }
    Object.assign(settings, parsed.data, { updatedAt: new Date().toISOString() });
    persistDb();
    res.json(settings);
  }
);

apiRouter.post(
  '/workspaces/:workspaceId/notifications/mark-read',
  requireAuth,
  requireWorkspaceRole(ALL_ROLES),
  (req: AuthenticatedRequest, res) => {
    const db = getDb();
    db.notifications
      .filter((n) => n.workspaceId === req.params.workspaceId)
      .forEach((n) => {
        n.read = true;
      });
    persistDb();
    res.json({ ok: true });
  }
);

// ============================================================================
// 11. COST & LATENCY PARETO ANALYTICS HELPER ENDPOINT
// ============================================================================

apiRouter.get(
  '/workspaces/:workspaceId/analytics/pareto',
  requireAuth,
  requireWorkspaceRole(ALL_ROLES),
  (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const wsId = req.params.workspaceId;
    const runs = db.experiment_runs.filter((r) => r.workspaceId === wsId && r.completedItems > 0);
    const points = runs.map((r) => {
      const pv = db.prompt_versions.find((v) => v.id === r.promptVersionId);
      const prompt = pv ? db.prompts.find((p) => p.id === pv.promptId) : null;
      return {
        runId: r.id,
        label: `${prompt?.name ?? 'Prompt'} v${pv?.versionNumber ?? '?'} · ${r.modelId}`,
        modelId: r.modelId,
        promptVersionId: r.promptVersionId,
        qualityScore: r.meanScore,
        costPerRequestUsd: r.completedItems > 0 ? r.estimatedCostUsd / r.completedItems : 0,
        avgLatencyMs: r.avgLatencyMs,
        p95LatencyMs: r.p95LatencyMs,
        failureRate: r.totalItems > 0 ? r.failedItems / r.totalItems : 0,
        isMock: r.isMock,
        paretoOptimal: false,
      };
    });

    // Compute exact Pareto frontier (maximize qualityScore, minimize costPerRequestUsd & avgLatencyMs)
    for (let i = 0; i < points.length; i++) {
      let dominated = false;
      for (let j = 0; j < points.length; j++) {
        if (i === j) continue;
        const betterOrEqualAll =
          points[j].qualityScore >= points[i].qualityScore &&
          points[j].costPerRequestUsd <= points[i].costPerRequestUsd &&
          points[j].avgLatencyMs <= points[i].avgLatencyMs;
        const strictlyBetterOne =
          points[j].qualityScore > points[i].qualityScore ||
          points[j].costPerRequestUsd < points[i].costPerRequestUsd ||
          points[j].avgLatencyMs < points[i].avgLatencyMs;
        if (betterOrEqualAll && strictlyBetterOne) {
          dominated = true;
          break;
        }
      }
      points[i].paretoOptimal = !dominated;
    }

    const latencies = db.model_responses.filter((r) => r.workspaceId === wsId).map((r) => r.latencyMs);
    res.json({
      points,
      overallAvgLatencyMs: mean(latencies),
      overallP95LatencyMs: percentile(latencies, 95),
    });
  }
);

apiRouter.post(
  '/workspaces/:workspaceId/reset',
  requireAuth,
  requireWorkspaceRole(OWNER_ROLES),
  (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const wsId = req.params.workspaceId;

    const datasetIds = new Set(db.datasets.filter((d) => d.workspaceId === wsId).map((d) => d.id));
    const datasetVersionIds = new Set(
      db.dataset_versions.filter((dv) => datasetIds.has(dv.datasetId)).map((dv) => dv.id)
    );

    db.prompts = db.prompts.filter((p) => p.workspaceId !== wsId);
    db.prompt_versions = db.prompt_versions.filter((pv) => pv.workspaceId !== wsId);
    db.datasets = db.datasets.filter((d) => d.workspaceId !== wsId);
    db.dataset_versions = db.dataset_versions.filter((dv) => !datasetIds.has(dv.datasetId));
    db.dataset_items = db.dataset_items.filter((di) => !datasetVersionIds.has(di.datasetVersionId));
    db.experiments = db.experiments.filter((e) => e.workspaceId !== wsId);
    db.experiment_runs = db.experiment_runs.filter((r) => r.workspaceId !== wsId);
    db.model_responses = db.model_responses.filter((r) => r.workspaceId !== wsId);
    db.evaluation_rubrics = db.evaluation_rubrics.filter((r) => r.workspaceId !== wsId);
    db.evaluation_scores = db.evaluation_scores.filter((s) => s.workspaceId !== wsId);
    db.judge_results = db.judge_results.filter((j) => j.workspaceId !== wsId);
    db.human_reviews = db.human_reviews.filter((h) => h.workspaceId !== wsId);
    db.statistical_results = db.statistical_results.filter((s) => s.workspaceId !== wsId);
    db.safety_test_suites = db.safety_test_suites.filter((s) => s.workspaceId !== wsId);
    db.safety_test_results = db.safety_test_results.filter((s) => s.workspaceId !== wsId);
    db.deployments = db.deployments.filter((d) => d.workspaceId !== wsId);
    db.production_versions = db.production_versions.filter((pv) => pv.workspaceId !== wsId);
    db.notifications = db.notifications.filter((n) => n.workspaceId !== wsId);
    db.audit_logs = db.audit_logs.filter((a) => a.workspaceId !== wsId);

    recordAuditLog({
      workspaceId: wsId,
      actorId: req.user!.id,
      actorName: req.user!.displayName,
      actorRole: req.workspaceMember!.role,
      action: 'workspace.reset',
      entityType: 'workspace',
      entityId: wsId,
      summary: 'Reset all operational workspace data.',
      metadata: { scope: 'full_operational_data' },
    });

    persistDb();
    res.json({ ok: true });
  }
);
