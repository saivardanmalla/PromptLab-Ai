import type {
  ClassificationSummary,
  DatasetItem,
  EvaluationMethod,
  EvaluationRubric,
  EvaluationScore,
  ModelResponse,
} from '../../src/shared/types.ts';

export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractJsonFromText(text: string): { valid: boolean; parsed: unknown } {
  const trimmed = text.trim();
  // Try raw JSON first
  try {
    return { valid: true, parsed: JSON.parse(trimmed) };
  } catch {
    // Try fenced code block
    const match = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (match) {
      try {
        return { valid: true, parsed: JSON.parse(match[1].trim()) };
      } catch {
        return { valid: false, parsed: null };
      }
    }
    return { valid: false, parsed: null };
  }
}

export function validateJsonSchemaCompliance(parsed: unknown, schemaStr?: string): number {
  if (!parsed || typeof parsed !== 'object') return 0;
  if (!schemaStr || !schemaStr.trim()) return 1;
  try {
    const schema = JSON.parse(schemaStr) as {
      required?: string[];
      properties?: Record<string, { type?: string }>;
    };
    const obj = parsed as Record<string, unknown>;
    const requiredKeys = Array.isArray(schema.required) ? schema.required : Object.keys(schema.properties ?? {});
    if (requiredKeys.length === 0) return 1;

    let checks = 0;
    let passed = 0;
    for (const key of requiredKeys) {
      checks++;
      if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined && obj[key] !== null) {
        passed++;
      }
    }
    if (schema.properties) {
      for (const [key, propDef] of Object.entries(schema.properties)) {
        if (obj[key] !== undefined && propDef?.type) {
          checks++;
          const expectedType = propDef.type.toLowerCase();
          const actualVal = obj[key];
          const typeMatches =
            (expectedType === 'string' && typeof actualVal === 'string') ||
            (expectedType === 'number' && typeof actualVal === 'number') ||
            (expectedType === 'integer' && typeof actualVal === 'number' && Number.isInteger(actualVal)) ||
            (expectedType === 'boolean' && typeof actualVal === 'boolean') ||
            (expectedType === 'array' && Array.isArray(actualVal)) ||
            (expectedType === 'object' && typeof actualVal === 'object' && !Array.isArray(actualVal));
          if (typeMatches) passed++;
        }
      }
    }
    return checks > 0 ? passed / checks : 1;
  } catch {
    return 0;
  }
}

export function computeKeywordCoverage(response: string, expected: string): number {
  const stopWords = new Set([
    'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'is', 'are', 'for', 'on', 'with', 'that', 'this', 'be', 'it', 'as', 'at', 'by',
  ]);
  const expectedTokens = Array.from(
    new Set(
      normalizeText(expected)
        .split(' ')
        .filter((w) => w.length > 2 && !stopWords.has(w))
    )
  );
  if (expectedTokens.length === 0) {
    return normalizeText(response) === normalizeText(expected) ? 1 : 0;
  }
  const respNorm = normalizeText(response);
  let hits = 0;
  for (const token of expectedTokens) {
    if (respNorm.includes(token)) hits++;
  }
  return hits / expectedTokens.length;
}

/**
 * Lexical cosine similarity (TF vector) used as deterministic baseline when embedding vectors aren't provided.
 */
export function lexicalCosineSimilarity(a: string, b: string): number {
  const tokensA = normalizeText(a).split(' ').filter(Boolean);
  const tokensB = normalizeText(b).split(' ').filter(Boolean);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const freqA = new Map<string, number>();
  const freqB = new Map<string, number>();
  for (const t of tokensA) freqA.set(t, (freqA.get(t) ?? 0) + 1);
  for (const t of tokensB) freqB.set(t, (freqB.get(t) ?? 0) + 1);

  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (const [k, v] of freqA.entries()) {
    magA += v * v;
    if (freqB.has(k)) dot += v * (freqB.get(k) ?? 0);
  }
  for (const v of freqB.values()) magB += v * v;
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

export function vectorCosineSimilarity(vecA: number[], vecB: number[]): number {
  if (vecA.length === 0 || vecA.length !== vecB.length) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    magA += vecA[i] * vecA[i];
    magB += vecB[i] * vecB[i];
  }
  if (magA === 0 || magB === 0) return 0;
  return Math.max(0, Math.min(1, dot / (Math.sqrt(magA) * Math.sqrt(magB))));
}

export function extractPredictedLabel(response: string, candidateLabels: string[]): string {
  const trimmed = response.trim();
  // Check JSON label/category/sentiment field first
  const jsonCheck = extractJsonFromText(trimmed);
  if (jsonCheck.valid && jsonCheck.parsed && typeof jsonCheck.parsed === 'object') {
    const obj = jsonCheck.parsed as Record<string, unknown>;
    for (const key of ['label', 'category', 'sentiment', 'class', 'intent', 'classification', 'answer']) {
      if (typeof obj[key] === 'string' && obj[key].trim()) {
        return obj[key].trim().toLowerCase();
      }
    }
  }
  const lower = trimmed.toLowerCase();
  // Exact match against known dataset labels
  for (const lbl of candidateLabels) {
    const normalized = lbl.toLowerCase().trim();
    if (lower === normalized) return normalized;
  }
  // Substring match (prefer longest matching label to avoid prefix collisions)
  const sortedLabels = [...candidateLabels].sort((a, b) => b.length - a.length);
  for (const lbl of sortedLabels) {
    const normalized = lbl.toLowerCase().trim();
    if (normalized && lower.includes(normalized)) return normalized;
  }
  // Fallback: first short line/word
  return lower.split(/[\n.,:;]/)[0].trim().slice(0, 64) || 'unclassified';
}

export function evaluateConstraintCompliance(response: string, constraintsText: string): number {
  if (!constraintsText.trim()) return 1;
  const checks: boolean[] = [];
  const lowerConstraints = constraintsText.toLowerCase();
  const wordCount = response.trim().split(/\s+/).filter(Boolean).length;

  const maxWordsMatch = lowerConstraints.match(/(?:max(?:imum)?|under|at most|<=)\s*(\d+)\s*words?/);
  if (maxWordsMatch) {
    const limit = parseInt(maxWordsMatch[1], 10);
    checks.push(wordCount <= limit);
  }
  if (lowerConstraints.includes('json only') || lowerConstraints.includes('valid json') || lowerConstraints.includes('return json')) {
    checks.push(extractJsonFromText(response).valid);
  }
  if (lowerConstraints.includes('no markdown') || lowerConstraints.includes('without markdown')) {
    checks.push(!response.includes('```') && !response.includes('**'));
  }
  if (lowerConstraints.includes('concise') || lowerConstraints.includes('single label')) {
    checks.push(wordCount <= 40);
  }
  // Always ensure non-empty
  checks.push(response.trim().length > 0);

  return checks.filter(Boolean).length / checks.length;
}

export function evaluateSingleResponse(params: {
  id: string;
  workspaceId: string;
  experimentId: string;
  experimentRunId: string;
  response: ModelResponse;
  item: DatasetItem;
  methods: EvaluationMethod[];
  knownLabels: string[];
  constraintsText: string;
  jsonSchema?: string;
  rubric?: EvaluationRubric | null;
  embeddingSimilarity?: number;
}): EvaluationScore {
  const { response, item, methods } = params;

  // CRITICAL: Execution failures MUST be explicitly scored as 0 and never dropped!
  if (response.status === 'error' || !response.generatedResponse.trim()) {
    return {
      id: params.id,
      workspaceId: params.workspaceId,
      experimentId: params.experimentId,
      experimentRunId: params.experimentRunId,
      modelResponseId: response.id,
      promptVersionId: response.promptVersionId,
      datasetItemId: item.id,
      modelId: response.modelId,
      repetitionNumber: response.repetitionNumber,
      overallScore: 0,
      passed: false,
      metrics: {
        exactMatch: 0,
        normalizedMatch: 0,
        keywordCoverage: 0,
        jsonValid: 0,
        constraintCompliant: 0,
        classificationCorrect: item.groundTruthLabel ? 0 : undefined,
      },
      predictedLabel: item.groundTruthLabel ? '__execution_error__' : undefined,
      expectedLabel: item.groundTruthLabel?.toLowerCase(),
      errorCategory: 'execution_failure',
      failedExecution: true,
      createdAt: new Date().toISOString(),
    };
  }

  const metrics: EvaluationScore['metrics'] = {};
  const scoreComponents: number[] = [];

  const exactMatch = response.generatedResponse.trim() === item.expectedOutput.trim() ? 1 : 0;
  const normalizedMatch =
    normalizeText(response.generatedResponse) === normalizeText(item.expectedOutput) ? 1 : 0;
  const keywordCoverage = computeKeywordCoverage(response.generatedResponse, item.expectedOutput);
  const jsonCheck = extractJsonFromText(response.generatedResponse);
  const jsonValid = jsonCheck.valid ? 1 : 0;
  const schemaCompliant = jsonCheck.valid
    ? validateJsonSchemaCompliance(jsonCheck.parsed, params.jsonSchema)
    : 0;
  const constraintCompliant = evaluateConstraintCompliance(
    response.generatedResponse,
    params.constraintsText
  );
  const semanticSim =
    params.embeddingSimilarity !== undefined
      ? params.embeddingSimilarity
      : lexicalCosineSimilarity(response.generatedResponse, item.expectedOutput);

  let predictedLabel: string | undefined;
  let expectedLabel: string | undefined;
  let errorCategory: string | null = null;

  if (item.groundTruthLabel) {
    expectedLabel = item.groundTruthLabel.trim().toLowerCase();
    predictedLabel = extractPredictedLabel(response.generatedResponse, params.knownLabels);
    metrics.classificationCorrect = predictedLabel === expectedLabel ? 1 : 0;
  }

  for (const method of methods) {
    if (method === 'classification') {
      const val = metrics.classificationCorrect ?? normalizedMatch;
      scoreComponents.push(val);
    } else if (method === 'exact_match') {
      metrics.exactMatch = exactMatch;
      scoreComponents.push(exactMatch);
    } else if (method === 'normalized_match') {
      metrics.normalizedMatch = normalizedMatch;
      scoreComponents.push(normalizedMatch);
    } else if (method === 'keyword_coverage') {
      metrics.keywordCoverage = keywordCoverage;
      scoreComponents.push(keywordCoverage);
    } else if (method === 'json_schema') {
      metrics.jsonValid = jsonValid;
      metrics.schemaCompliant = schemaCompliant;
      scoreComponents.push(jsonValid * 0.5 + schemaCompliant * 0.5);
    } else if (method === 'constraint_compliance') {
      metrics.constraintCompliant = constraintCompliant;
      scoreComponents.push(constraintCompliant);
    } else if (method === 'semantic_similarity') {
      metrics.semanticSimilarity = semanticSim;
      scoreComponents.push(semanticSim);
    } else if (method === 'rubric_weighted' && params.rubric && params.rubric.criteria.length > 0) {
      // Compute weighted rubric score deterministically from measurable criteria signals
      const totalWeight = params.rubric.criteria.reduce((s, c) => s + c.weight, 0) || 100;
      let weightedSum = 0;
      for (const crit of params.rubric.criteria) {
        const cname = crit.name.toLowerCase();
        let raw01 = keywordCoverage * 0.5 + semanticSim * 0.5;
        if (cname.includes('accuracy') || cname.includes('correct')) {
          raw01 = metrics.classificationCorrect ?? (normalizedMatch * 0.5 + keywordCoverage * 0.5);
        } else if (cname.includes('format') || cname.includes('json') || cname.includes('schema')) {
          raw01 = jsonValid * 0.5 + schemaCompliant * 0.5;
        } else if (cname.includes('constraint') || cname.includes('concise') || cname.includes('safety')) {
          raw01 = constraintCompliant;
        }
        weightedSum += raw01 * (crit.weight / totalWeight);
      }
      metrics.rubricWeighted = weightedSum;
      scoreComponents.push(weightedSum);
    }
  }

  // Always include baseline diagnostic metrics for visibility
  metrics.exactMatch ??= exactMatch;
  metrics.normalizedMatch ??= normalizedMatch;
  metrics.keywordCoverage ??= keywordCoverage;
  metrics.constraintCompliant ??= constraintCompliant;
  metrics.semanticSimilarity ??= semanticSim;

  const overallScore =
    scoreComponents.length > 0
      ? scoreComponents.reduce((a, b) => a + b, 0) / scoreComponents.length
      : metrics.classificationCorrect ?? keywordCoverage;

  const threshold = params.rubric?.overallPassingThreshold ?? 0.7;
  const passed = overallScore >= threshold;

  if (!passed) {
    if (methods.includes('json_schema') && jsonValid === 0) {
      errorCategory = 'invalid_json';
    } else if (metrics.classificationCorrect === 0) {
      errorCategory = 'misclassification';
    } else if (constraintCompliant < 0.7) {
      errorCategory = 'constraint_violation';
    } else {
      errorCategory = 'low_relevance_or_coverage';
    }
  }

  return {
    id: params.id,
    workspaceId: params.workspaceId,
    experimentId: params.experimentId,
    experimentRunId: params.experimentRunId,
    modelResponseId: response.id,
    promptVersionId: response.promptVersionId,
    datasetItemId: item.id,
    modelId: response.modelId,
    repetitionNumber: response.repetitionNumber,
    overallScore: Number(overallScore.toFixed(6)),
    passed,
    metrics,
    predictedLabel,
    expectedLabel,
    errorCategory,
    failedExecution: false,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Computes multiclass confusion matrix, accuracy, precision, recall, macro/micro/weighted F1.
 */
export function computeClassificationMetrics(scores: EvaluationScore[]): ClassificationSummary | null {
  const labeled = scores.filter((s) => s.expectedLabel !== undefined);
  if (labeled.length === 0) return null;

  const labelSet = new Set<string>();
  for (const s of labeled) {
    if (s.expectedLabel) labelSet.add(s.expectedLabel);
    if (s.predictedLabel && s.predictedLabel !== '__execution_error__') labelSet.add(s.predictedLabel);
  }
  const labels = Array.from(labelSet).sort();
  const labelIndex = new Map<string, number>();
  labels.forEach((l, i) => labelIndex.set(l, i));

  const k = labels.length;
  const matrix: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  let totalCorrect = 0;

  for (const s of labeled) {
    const expIdx = labelIndex.get(s.expectedLabel!);
    const predIdx = s.predictedLabel ? labelIndex.get(s.predictedLabel) : undefined;
    if (expIdx !== undefined && predIdx !== undefined) {
      matrix[expIdx][predIdx]++;
    }
    if (!s.failedExecution && s.predictedLabel === s.expectedLabel) {
      totalCorrect++;
    }
  }

  const accuracy = totalCorrect / labeled.length;
  const perClass: ClassificationSummary['perClass'] = [];
  let sumP = 0;
  let sumR = 0;
  let sumF1 = 0;
  let weightedF1Sum = 0;
  let totalSupport = 0;
  let microTP = 0;
  let microFP = 0;
  let microFN = 0;

  for (let i = 0; i < k; i++) {
    const tp = matrix[i][i];
    let fn = 0;
    let fp = 0;
    for (let j = 0; j < k; j++) {
      if (j !== i) {
        fn += matrix[i][j];
        fp += matrix[j][i];
      }
    }
    // Count execution errors for this true class as false negatives
    const execErrorsForClass = labeled.filter(
      (s) => s.expectedLabel === labels[i] && s.failedExecution
    ).length;
    fn += execErrorsForClass;

    const support = tp + fn;
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

    perClass.push({ label: labels[i], support, precision, recall, f1 });
    sumP += precision;
    sumR += recall;
    sumF1 += f1;
    weightedF1Sum += f1 * support;
    totalSupport += support;
    microTP += tp;
    microFP += fp;
    microFN += fn;
  }

  const macroPrecision = k > 0 ? sumP / k : 0;
  const macroRecall = k > 0 ? sumR / k : 0;
  const macroF1 = k > 0 ? sumF1 / k : 0;
  const weightedF1 = totalSupport > 0 ? weightedF1Sum / totalSupport : 0;
  const microDenom = 2 * microTP + microFP + microFN;
  const microF1 = microDenom > 0 ? (2 * microTP) / microDenom : 0;

  return {
    accuracy,
    macroPrecision,
    macroRecall,
    macroF1,
    microF1,
    weightedF1,
    labels,
    confusionMatrix: matrix,
    perClass,
  };
}
