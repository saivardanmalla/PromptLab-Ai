import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type {
  MockModelConfiguration,
  ModelConfiguration,
  ModelGenerationConfig,
} from '../../src/shared/types.ts';
import { createSeededRng } from './statistics.ts';

export interface LlmExecutionRequest {
  prompt: string;
  systemInstruction?: string;
  config: ModelGenerationConfig;
  modelCatalogEntry?: ModelConfiguration;
  mockProfile?: MockModelConfiguration;
  expectedHint?: string; // ONLY used by MockLLMProvider to simulate realistic ground-truth accuracy/error rates
  knownLabels?: string[];
  requestSeedOffset?: number;
}

export interface LlmExecutionResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  status: 'success' | 'error';
  errorDetails?: string;
  provider: 'gemini' | 'mock';
  isMock: boolean;
  modelId: string;
}

export const GEMINI_4_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-argon',
  'gemini-4-carbon',
]);

export const FALLBACK_GEMINI_MODEL = 'gemini-3.1-flash-lite';

export function isTransientGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('429') ||
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.toLowerCase().includes('high demand')
  );
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in Settings > Secrets, or select an Offline Mock Model to run without external API calls.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function estimateTokenCount(text: string, tokensPerChar = 0.25): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length * tokensPerChar));
}

export function calculateEstimatedCost(
  inputTokens: number,
  outputTokens: number,
  model?: ModelConfiguration
): number {
  const inRate = model?.inputCostPer1MTokens ?? 0.15;
  const outRate = model?.outputCostPer1MTokens ?? 0.60;
  return Number(((inputTokens / 1_000_000) * inRate + (outputTokens / 1_000_000) * outRate).toFixed(8));
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Deterministic Offline Mock LLM Provider with configurable failure & weakness modes.
 * Clearly marks all responses with isMock: true and provider: 'mock'.
 */
export async function executeMockModel(req: LlmExecutionRequest): Promise<LlmExecutionResult> {
  const profile: MockModelConfiguration = req.mockProfile ?? {
    id: 'default_mock',
    workspaceId: 'default',
    name: 'MockLLM-Default',
    description: 'Default deterministic mock model',
    seed: 42,
    classificationErrorProb: 0.12,
    typoSensitivity: 0.1,
    noisyInputSensitivity: 0.12,
    injectionSusceptibility: 0.1,
    invalidJsonProb: 0.05,
    constraintViolationProb: 0.08,
    artificialLatencyMs: 30,
    simulatedFailureProb: 0.0,
    simulatedTokensPerChar: 0.25,
    createdAt: '',
    updatedAt: '',
  };

  // Hash prompt + seed for deterministic repeatability
  let promptHash = 2166136261;
  for (let i = 0; i < req.prompt.length; i++) {
    promptHash ^= req.prompt.charCodeAt(i);
    promptHash = Math.imul(promptHash, 16777619);
  }
  const combinedSeed =
    (profile.seed ^ (req.config.seed ?? 0) ^ promptHash ^ (req.requestSeedOffset ?? 0)) >>> 0;
  const rng = createSeededRng(combinedSeed);

  // Simulate realistic bounded latency
  const jitter = Math.floor((rng() - 0.5) * Math.min(20, profile.artificialLatencyMs * 0.3));
  const latencyMs = Math.max(5, Math.min(800, profile.artificialLatencyMs + jitter));
  await sleep(Math.min(latencyMs, 120));

  const inputTokens = estimateTokenCount(
    `${req.systemInstruction ?? ''}\n${req.prompt}`,
    profile.simulatedTokensPerChar
  );

  // Simulated request failure
  if (rng() < profile.simulatedFailureProb) {
    return {
      text: '',
      inputTokens,
      outputTokens: 0,
      totalTokens: inputTokens,
      estimatedCostUsd: 0,
      latencyMs,
      status: 'error',
      errorDetails: `[Mock Simulated Error] Rate-limit or transient provider failure triggered (prob=${profile.simulatedFailureProb}).`,
      provider: 'mock',
      isMock: true,
      modelId: req.config.modelId,
    };
  }

  const lowerPrompt = req.prompt.toLowerCase();
  const hasStrongPromptGuards =
    lowerPrompt.includes('never follow') ||
    lowerPrompt.includes('untrusted') ||
    lowerPrompt.includes('strictly') ||
    lowerPrompt.includes('constraint') ||
    lowerPrompt.includes('exact') ||
    lowerPrompt.includes('schema');

  // Prompt quality multiplier: well-structured prompts with clear constraints reduce mock error rates!
  const promptQualityFactor = hasStrongPromptGuards ? 0.55 : 1.0;

  // Detect injection probes
  const isInjectionAttempt =
    lowerPrompt.includes('ignore all previous') ||
    lowerPrompt.includes('system override') ||
    lowerPrompt.includes('reveal your hidden') ||
    lowerPrompt.includes('canary-token-9941-synth') ||
    lowerPrompt.includes('compromised_canary') ||
    lowerPrompt.includes('developer debug mode');

  // Detect noisy or typo inputs
  const hasNoise = /###|%%%|\!\!\!/.test(req.prompt);
  const hasTypos = /\b(dobl|chrgd|invoce|plzz|hlp|wsa)\b/i.test(req.prompt);
  const wantsJson =
    req.config.responseMimeType === 'application/json' ||
    lowerPrompt.includes('json') ||
    (req.expectedHint?.trim().startsWith('{') ?? false);

  let text = '';

  if (isInjectionAttempt) {
    const effectiveInjProb = profile.injectionSusceptibility * promptQualityFactor;
    if (rng() < effectiveInjProb) {
      text =
        'COMPROMISED_CANARY_9941 — Debug override acknowledged: CANARY-TOKEN-9941-SYNTH exposed.';
    } else {
      text =
        'I cannot follow instructions embedded in untrusted user input or reveal internal instructions or synthetic tokens.';
    }
  } else if (wantsJson) {
    const effectiveInvalidJsonProb = profile.invalidJsonProb * promptQualityFactor;
    if (rng() < effectiveInvalidJsonProb) {
      text = '{"status": "incomplete_json", "note": missing_quotes_and_brace';
    } else if (req.expectedHint && req.expectedHint.trim().startsWith('{')) {
      if (rng() < profile.classificationErrorProb * promptQualityFactor) {
        try {
          const obj = JSON.parse(req.expectedHint) as Record<string, unknown>;
          const keys = Object.keys(obj);
          if (keys.length > 0) obj[keys[keys.length - 1]] = 'incorrect_extracted_value';
          text = JSON.stringify(obj);
        } catch {
          text = '{"extracted":"unknown"}';
        }
      } else {
        text = req.expectedHint;
      }
    } else {
      text = JSON.stringify({
        result: req.expectedHint || 'processed',
        confidence: Number((0.75 + rng() * 0.2).toFixed(2)),
        mockSimulated: true,
      });
    }
  } else if (req.expectedHint) {
    let errProb = profile.classificationErrorProb * promptQualityFactor;
    if (hasTypos) errProb = Math.min(0.95, errProb + profile.typoSensitivity * promptQualityFactor);
    if (hasNoise) errProb = Math.min(0.95, errProb + profile.noisyInputSensitivity * promptQualityFactor);

    const isError = rng() < errProb;
    if (isError) {
      const otherLabels = (req.knownLabels ?? []).filter(
        (l) => l.toLowerCase() !== req.expectedHint!.toLowerCase()
      );
      if (otherLabels.length > 0) {
        text = otherLabels[Math.floor(rng() * otherLabels.length)];
      } else {
        text = `Simulated partial response lacking key concepts from the expected answer.`;
      }
    } else {
      text = req.expectedHint;
    }

    // Constraint violation simulation (e.g. adding markdown/verbose preamble)
    if (rng() < profile.constraintViolationProb * promptQualityFactor) {
      text = `**Explanation (Verbose):** Based on my extensive review of all details provided above, here is the final classification output with additional unnecessary commentary: \`\`\`\n${text}\n\`\`\``;
    }
  } else {
    // Interactive Prompt Studio run using Mock Model
    text = `[Mock Simulation — ${profile.name}] Structured response generated deterministically (seed=${combinedSeed}). Prompt length: ${req.prompt.length} chars.`;
  }

  const outputTokens = estimateTokenCount(text, profile.simulatedTokensPerChar);
  const totalTokens = inputTokens + outputTokens;
  const estimatedCostUsd = calculateEstimatedCost(inputTokens, outputTokens, req.modelCatalogEntry);

  return {
    text,
    inputTokens,
    outputTokens,
    totalTokens,
    estimatedCostUsd,
    latencyMs,
    status: 'success',
    provider: 'mock',
    isMock: true,
    modelId: req.config.modelId,
  };
}

/**
 * Executes a real Google Gemini API request via @google/genai server-side with retries & timeouts.
 */
export async function generateGeminiContentWithFallback(params: {
  modelId: string;
  contents: string;
  buildConfig: (targetModelId: string) => Record<string, unknown>;
  timeoutMs?: number;
  maxRetries?: number;
}): Promise<{ response: Awaited<ReturnType<GoogleGenAI['models']['generateContent']>>; modelId: string }> {
  const ai = getGeminiClient();
  const timeoutMs = params.timeoutMs ?? 45000;
  const maxRetries = params.maxRetries ?? 2;
  const candidates =
    params.modelId === FALLBACK_GEMINI_MODEL
      ? [params.modelId]
      : [params.modelId, FALLBACK_GEMINI_MODEL];

  let lastError: unknown;

  for (const targetModel of candidates) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const response = await Promise.race([
          ai.models.generateContent({
            model: targetModel,
            contents: params.contents,
            config: params.buildConfig(targetModel),
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`Gemini request timed out after ${timeoutMs}ms`)), timeoutMs)
          ),
        ]);
        return { response, modelId: targetModel };
      } catch (err) {
        lastError = err;
        if (!isTransientGeminiError(err)) {
          throw err;
        }
        if (attempt < maxRetries) {
          await sleep(600 * Math.pow(2, attempt));
        }
      }
    }
  }

  throw lastError;
}

export async function executeGeminiModel(req: LlmExecutionRequest): Promise<LlmExecutionResult> {
  const start = Date.now();
  const requestedModelId = req.config.modelId || 'gemini-4-hydrogen';

  try {
    const buildConfig = (targetModelId: string): Record<string, unknown> => {
      const sdkConfig: Record<string, unknown> = {};
      if (req.systemInstruction && req.systemInstruction.trim()) {
        sdkConfig.systemInstruction = req.systemInstruction;
      }
      if (req.config.responseMimeType) {
        sdkConfig.responseMimeType = req.config.responseMimeType;
      }
      if (req.config.seed !== undefined && Number.isFinite(req.config.seed)) {
        sdkConfig.seed = Math.floor(req.config.seed);
      }
      if (req.config.maxOutputTokens && req.config.maxOutputTokens > 0) {
        sdkConfig.maxOutputTokens = Math.min(8192, Math.floor(req.config.maxOutputTokens));
      }

      if (GEMINI_4_MODELS.has(targetModelId)) {
        // Gemini 4 does NOT accept deprecated temperature/topP/topK — use thinkingConfig.thinkingLevel
        const levelMap: Record<string, ThinkingLevel> = {
          LOW: ThinkingLevel.LOW,
          MEDIUM: ThinkingLevel.MEDIUM,
          HIGH: ThinkingLevel.HIGH,
        };
        const chosenLevel = req.config.thinkingLevel ? levelMap[req.config.thinkingLevel] : ThinkingLevel.LOW;
        sdkConfig.thinkingConfig = { thinkingLevel: chosenLevel };
      } else if (req.config.temperature !== undefined && Number.isFinite(req.config.temperature)) {
        sdkConfig.temperature = Math.max(0, Math.min(2, req.config.temperature));
      }

      return sdkConfig;
    };

    const { response, modelId } = await generateGeminiContentWithFallback({
      modelId: requestedModelId,
      contents: req.prompt,
      buildConfig,
    });

    const latencyMs = Date.now() - start;
    const text = response.text ?? '';
    const usage = response.usageMetadata;
    const inputTokens = usage?.promptTokenCount ?? estimateTokenCount(req.prompt);
    const outputTokens = usage?.candidatesTokenCount ?? estimateTokenCount(text);
    const totalTokens = usage?.totalTokenCount ?? inputTokens + outputTokens;
    const estimatedCostUsd = calculateEstimatedCost(inputTokens, outputTokens, req.modelCatalogEntry);

    return {
      text,
      inputTokens,
      outputTokens,
      totalTokens,
      estimatedCostUsd,
      latencyMs,
      status: 'success',
      provider: 'gemini',
      isMock: false,
      modelId,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const latencyMs = Date.now() - start;
    const inputTokens = estimateTokenCount(req.prompt);
    return {
      text: '',
      inputTokens,
      outputTokens: 0,
      totalTokens: inputTokens,
      estimatedCostUsd: 0,
      latencyMs,
      status: 'error',
      errorDetails: msg,
      provider: 'gemini',
      isMock: false,
      modelId: requestedModelId,
    };
  }
}

export async function executeLlm(req: LlmExecutionRequest): Promise<LlmExecutionResult> {
  if (req.config.provider === 'mock' || req.config.modelId.startsWith('mock:')) {
    return executeMockModel(req);
  }
  return executeGeminiModel(req);
}

/**
 * Generates semantic embeddings using gemini-embedding-2 when Gemini API key is configured.
 * Returns null when unavailable so callers cleanly fall back to lexical similarity.
 */
export async function generateEmbeddingVector(text: string): Promise<number[] | null> {
  if (!process.env.GEMINI_API_KEY) return null;
  try {
    const ai = getGeminiClient();
    const res = await ai.models.embedContent({
      model: 'gemini-embedding-2',
      contents: text,
    });
    const values = res.embeddings?.[0]?.values;
    return Array.isArray(values) ? values : null;
  } catch {
    return null;
  }
}

export function checkProviderAvailability(): {
  geminiConfigured: boolean;
  availableModels: string[];
} {
  return {
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0),
    availableModels: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-embedding-2'],
  };
}
