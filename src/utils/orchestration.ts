import {
  AGENT_ROLE_MODEL_PREFERENCES,
  getTokenPoolId,
  MAX_SIMULTANEOUS_AGENTS_PER_MODEL,
  ORCHESTRATION_MODEL_ORDER,
} from './workspace.ts';

export interface TaskComplexityAssessment {
  level: 'standard' | 'complex';
  reason: string;
  score: number;
}

const COMPLEX_INTENT_RE =
  /\b(architect(?:ure)?|multi[- ]?file|refactor\s+(?:the\s+)?entire|deep\s+(?:debug|audit|analysis|research|review)|security\s+audit|database\s+migration|race\s+condition|distributed|state\s+machine|optimize\s+performance|end[- ]to[- ]end|concurrency|deadlock|regression\s+suite|redesign\s+(?:the\s+)?(?:app|system|ui|pipeline))\b/i;

export function assessTaskComplexity(params: {
  prompt: string;
  fileCount?: number;
  subAgentCount?: number;
  bundledBytes?: number;
  attachmentCount?: number;
}): TaskComplexityAssessment {
  const prompt = params.prompt.trim();
  const fileCount = params.fileCount ?? 0;
  const subAgentCount = params.subAgentCount ?? 0;
  const bundledBytes = params.bundledBytes ?? 0;
  const attachmentCount = params.attachmentCount ?? 0;

  let score = 0;
  const reasons: string[] = [];

  if (COMPLEX_INTENT_RE.test(prompt)) {
    score += 2;
    reasons.push('complex architectural/debugging intent');
  }
  if (prompt.length >= 900) {
    score += 2;
    reasons.push('long multi-constraint prompt');
  } else if (prompt.length >= 420) {
    score += 1;
    reasons.push('detailed prompt');
  }

  const numberedOrBulletedLines = prompt
    .split('\n')
    .filter((line) => /^\s*(?:\d+[.)]|[-*])\s+/.test(line)).length;
  if (numberedOrBulletedLines >= 3) {
    score += 2;
    reasons.push(`${numberedOrBulletedLines} structured requirements`);
  }

  if (fileCount >= 8 || bundledBytes >= 45_000) {
    score += 2;
    reasons.push(`large workspace scope (${fileCount} files)`);
  } else if (fileCount >= 4 || bundledBytes >= 18_000) {
    score += 1;
    reasons.push(`multi-file scope (${fileCount} files)`);
  }

  if (attachmentCount >= 2) {
    score += 1;
    reasons.push(`${attachmentCount} attachments`);
  }

  if (subAgentCount >= 4 && score >= 2) {
    score += 1;
  }

  if (score >= 3) {
    return {
      level: 'complex',
      score,
      reason: `Complex task (${reasons.join(', ')}): escalating from Hydrogen to Helium and ordered orchestration fallbacks.`,
    };
  }

  return {
    level: 'standard',
    score,
    reason: 'Standard task: delegated to default orchestrator Gemini 4 Hydrogen for optimal efficiency.',
  };
}

export function buildOrchestrationPriorityList(params: {
  requestedId: string;
  complexity: TaskComplexityAssessment;
  autoRouteEnabled: boolean;
  freeOnlyRouting: boolean;
  isHealthyFn: (id: string, isExplicitPrimary: boolean) => boolean;
  rankedFallbackIds: string[];
}): string[] {
  const {
    requestedId,
    complexity,
    autoRouteEnabled,
    freeOnlyRouting,
    isHealthyFn,
    rankedFallbackIds,
  } = params;

  const isDefaultHydrogen = requestedId === 'gemini-4-hydrogen';
  const ordered: string[] = [];
  const pushIfHealthy = (id: string, isExplicitPrimary: boolean) => {
    if (!id || ordered.includes(id)) return;
    if (isHealthyFn(id, isExplicitPrimary)) {
      ordered.push(id);
    }
  };

  if (isDefaultHydrogen && autoRouteEnabled) {
    if (complexity.level === 'complex') {
      // Escalate complex tasks to Helium first, then follow the orchestration order
      pushIfHealthy('gemini-helium', false);
      for (const id of ORCHESTRATION_MODEL_ORDER) {
        if (id === 'gemini-helium' || id === 'gemini-4-hydrogen') continue;
        if (freeOnlyRouting && id.startsWith('gemini-4-')) continue;
        pushIfHealthy(id, false);
      }
      // Keep Hydrogen as fallback behind ordered escalations
      pushIfHealthy('gemini-4-hydrogen', true);
    } else {
      // Default: delegate to Hydrogen first, then Helium and orchestration order
      pushIfHealthy('gemini-4-hydrogen', true);
      for (const id of ORCHESTRATION_MODEL_ORDER) {
        if (id === 'gemini-4-hydrogen') continue;
        if (freeOnlyRouting && id.startsWith('gemini-4-')) continue;
        pushIfHealthy(id, false);
      }
    }
    for (const id of rankedFallbackIds) {
      pushIfHealthy(id, false);
    }
    return ordered;
  }

  // Non-default explicit orchestrator choice: respect requestedId first, then follow orchestration order
  if (requestedId) {
    pushIfHealthy(requestedId, true);
  }
  if (autoRouteEnabled) {
    for (const id of ORCHESTRATION_MODEL_ORDER) {
      if (freeOnlyRouting && id.startsWith('gemini-4-') && id !== 'gemini-4-hydrogen') continue;
      pushIfHealthy(id, false);
    }
    for (const id of rankedFallbackIds) {
      pushIfHealthy(id, false);
    }
  }
  return ordered;
}

export interface RebalanceableAgent {
  slug: string;
  name: string;
  modelId?: string;
}

export function rebalanceActiveSubAgents<T extends RebalanceableAgent>(params: {
  agents: T[];
  workspaceModelId: string;
  buildCandidatesForRole: (slug: string, preferredModelId: string) => string[];
}): {
  agents: Array<T & { resolvedModelId: string }>;
  rebalancedNotes: string[];
  modelCounts: Record<string, number>;
  poolCounts: Record<string, number>;
} {
  const { agents, workspaceModelId, buildCandidatesForRole } = params;
  const counts = new Map<string, number>();
  const poolCountsMap = new Map<string, number>();
  const rebalancedNotes: string[] = [];

  const result = agents.map((agent) => {
    const prefs = AGENT_ROLE_MODEL_PREFERENCES[agent.slug] ?? ORCHESTRATION_MODEL_ORDER;
    const currentPool = agent.modelId ? getTokenPoolId(agent.modelId) : '';
    const skipGoogleKeep =
      currentPool === 'google_ai_studio' && (poolCountsMap.get('google_ai_studio') ?? 0) >= 1;
    const seedModel =
      (!skipGoogleKeep && agent.modelId) || prefs[0] || workspaceModelId;
    const candidateSet = new Set<string>();
    const orderedCandidates: string[] = [];

    for (const m of buildCandidatesForRole(agent.slug, seedModel)) {
      if (!candidateSet.has(m)) {
        candidateSet.add(m);
        orderedCandidates.push(m);
      }
    }
    for (const pref of prefs) {
      for (const m of buildCandidatesForRole(agent.slug, pref)) {
        if (!candidateSet.has(m)) {
          candidateSet.add(m);
          orderedCandidates.push(m);
        }
      }
    }
    if (skipGoogleKeep && agent.modelId && !candidateSet.has(agent.modelId)) {
      orderedCandidates.push(agent.modelId);
    }

    // 1) Distinct token pool AND <2 simultaneous agents on same model
    let chosen = orderedCandidates.find(
      (id) =>
        (counts.get(id) ?? 0) < MAX_SIMULTANEOUS_AGENTS_PER_MODEL &&
        (poolCountsMap.get(getTokenPoolId(id)) ?? 0) < 1,
    );
    // 2) Non-Google pools up to 2 per model while keeping Google AI Studio pool at max 1
    if (!chosen) {
      chosen = orderedCandidates.find(
        (id) =>
          (counts.get(id) ?? 0) < MAX_SIMULTANEOUS_AGENTS_PER_MODEL &&
          (getTokenPoolId(id) !== 'google_ai_studio' ||
            (poolCountsMap.get('google_ai_studio') ?? 0) < 1),
      );
    }
    // 3) Any healthy model with <2 agents if no other provider pools are available
    if (!chosen) {
      chosen = orderedCandidates.find((id) => (counts.get(id) ?? 0) < MAX_SIMULTANEOUS_AGENTS_PER_MODEL);
    }
    // 4) Final fallback only if distinct models cannot avoid >=3
    if (!chosen) {
      chosen = orderedCandidates[0] ?? seedModel;
    }

    const chosenPool = getTokenPoolId(chosen);
    counts.set(chosen, (counts.get(chosen) ?? 0) + 1);
    poolCountsMap.set(chosenPool, (poolCountsMap.get(chosenPool) ?? 0) + 1);

    if (agent.modelId && agent.modelId !== chosen) {
      rebalancedNotes.push(`${agent.name}: ${agent.modelId} -> ${chosen} (${chosenPool})`);
    } else if (!agent.modelId) {
      rebalancedNotes.push(`${agent.name}: assigned ${chosen} (${chosenPool})`);
    }

    return {
      ...agent,
      modelId: chosen,
      resolvedModelId: chosen,
    };
  });

  const modelCounts: Record<string, number> = {};
  for (const [k, v] of counts.entries()) {
    modelCounts[k] = v;
  }
  const poolCounts: Record<string, number> = {};
  for (const [k, v] of poolCountsMap.entries()) {
    poolCounts[k] = v;
  }

  return { agents: result, rebalancedNotes, modelCounts, poolCounts };
}
