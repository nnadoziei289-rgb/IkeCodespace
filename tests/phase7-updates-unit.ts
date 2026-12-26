import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assessTaskComplexity,
  buildOrchestrationPriorityList,
  rebalanceActiveSubAgents,
} from '../src/utils/orchestration.ts';
import {
  getModelIdleTimeoutMs,
  getModelTimeoutMs,
} from '../src/utils/runtimeConfig.ts';
import {
  AGENT_ROLE_MODEL_PREFERENCES,
  computeUsageSummary,
  createDefaultPersonas,
  createDefaultSubAgents,
  DEFAULT_MODEL_CONFIG,
  DEFAULT_QUOTA_CONFIG,
  formatCount,
  getDateKey,
  getTokenPoolId,
  getWeekKey,
  MAX_SIMULTANEOUS_AGENTS_PER_MODEL,
  MODEL_PRESETS,
  ORCHESTRATION_MODEL_ORDER,
  rebalanceAgentModels,
  sanitizeStoredRuns,
} from '../src/utils/workspace.ts';

function testHydrogenOrchestratorDefaultsAndTimeouts(): void {
  assert.equal(DEFAULT_MODEL_CONFIG.id, 'gemini-4-hydrogen');
  const hydrogen = MODEL_PRESETS.find((m) => m.id === 'gemini-4-hydrogen');
  assert.ok(hydrogen, 'gemini-4-hydrogen preset must exist');
  assert.equal(hydrogen.tier, 'free');
  assert.ok(hydrogen.strengths?.includes('orchestrator'));

  assert.equal(getModelTimeoutMs('gemini-4-hydrogen'), 120_000);
  assert.equal(getModelIdleTimeoutMs('gemini-4-hydrogen'), 45_000);
  assert.equal(getModelTimeoutMs('gemini-helium'), 180_000);
  assert.equal(getModelIdleTimeoutMs('gemini-helium'), 90_000);
  assert.equal(getModelTimeoutMs('gemini-3.5-flash-lite'), 60_000);
  assert.equal(getModelIdleTimeoutMs('gemini-3.5-flash-lite'), 30_000);
}

function testComplexityDelegationAndEscalation(): void {
  const simple = assessTaskComplexity({
    prompt: 'Fix the typo in the header button label.',
    fileCount: 2,
    subAgentCount: 2,
  });
  assert.equal(simple.level, 'standard');

  const complex = assessTaskComplexity({
    prompt:
      'Perform a deep architecture audit and multi-file refactor across the database migration pipeline:\n1. Eliminate race conditions\n2. Add end-to-end regression suite\n3. Optimize concurrency and state machine transitions',
    fileCount: 9,
    subAgentCount: 5,
    bundledBytes: 50_000,
  });
  assert.equal(complex.level, 'complex');

  const standardOrder = buildOrchestrationPriorityList({
    requestedId: 'gemini-4-hydrogen',
    complexity: simple,
    autoRouteEnabled: true,
    freeOnlyRouting: true,
    isHealthyFn: () => true,
    rankedFallbackIds: [],
  });
  assert.equal(standardOrder[0], 'gemini-4-hydrogen', 'Standard tasks start on Hydrogen');

  const complexOrder = buildOrchestrationPriorityList({
    requestedId: 'gemini-4-hydrogen',
    complexity: complex,
    autoRouteEnabled: true,
    freeOnlyRouting: true,
    isHealthyFn: () => true,
    rankedFallbackIds: [],
  });
  assert.equal(complexOrder[0], 'gemini-helium', 'Complex tasks escalate to Helium first');
  assert.equal(complexOrder[1], 'z-ai/glm-5.3:free', 'Follows ORCHESTRATION_MODEL_ORDER');
  assert.ok(ORCHESTRATION_MODEL_ORDER[0] === 'gemini-4-hydrogen');
  assert.ok(ORCHESTRATION_MODEL_ORDER[1] === 'gemini-helium');
}

function testTokenPoolSegregationAndPersonas(): void {
  const defaults = createDefaultSubAgents();
  assert.equal(defaults.length, 5);
  const shadowSwarm = defaults.find((a) => a.slug === 'shadow-swarm');
  assert.equal(shadowSwarm?.modelId, 'gemini-4-hydrogen');

  // Verify default lineup does NOT put multiple agents onto the Google AI Studio token pool
  // and does NOT reuse any token pool or exceed max 2 per model.
  const modelCounts = new Map<string, number>();
  const poolCounts = new Map<string, number>();
  for (const agent of defaults) {
    const m = agent.modelId ?? 'unassigned';
    const pool = getTokenPoolId(m);
    modelCounts.set(m, (modelCounts.get(m) ?? 0) + 1);
    poolCounts.set(pool, (poolCounts.get(pool) ?? 0) + 1);
  }
  assert.equal(poolCounts.get('google_ai_studio'), 1, 'At most 1 default agent on Google AI Studio token pool');
  for (const [pool, count] of poolCounts.entries()) {
    assert.equal(count, 1, `Expected distinct pool per default agent, pool ${pool} had ${count}`);
  }
  for (const [modelId, count] of modelCounts.entries()) {
    assert.ok(
      count <= MAX_SIMULTANEOUS_AGENTS_PER_MODEL,
      `Default lineup exceeded max ${MAX_SIMULTANEOUS_AGENTS_PER_MODEL} roles for ${modelId}: got ${count}`,
    );
  }

  // Specialist preferences must NOT favor Gemini models first
  for (const slug of ['coder', 'reviewer', 'researcher', 'writer']) {
    const prefs = AGENT_ROLE_MODEL_PREFERENCES[slug];
    assert.ok(prefs && prefs.length > 0);
    assert.notEqual(
      getTokenPoolId(prefs[0]),
      'google_ai_studio',
      `Specialist ${slug} must not default-favor google_ai_studio pool`,
    );
  }

  // Legacy Gemini-heavy assignment (Hydrogen + Helium + Flash Lite all drawing from Google AI Studio pool)
  // must be segregated onto distinct non-Google pools by both rebalanceAgentModels and rebalanceActiveSubAgents.
  const geminiHeavy = defaults.map((a) => {
    if (a.slug === 'coder') return { ...a, modelId: 'gemini-helium' };
    if (a.slug === 'researcher') return { ...a, modelId: 'gemini-3.5-flash-lite' };
    if (a.slug === 'reviewer') return { ...a, modelId: 'gemini-helium' };
    return a;
  });

  const rebalancedUi = rebalanceAgentModels(geminiHeavy);
  const uiPools = new Map<string, number>();
  const uiModels = new Map<string, number>();
  for (const agent of rebalancedUi) {
    const m = agent.modelId ?? 'unassigned';
    uiModels.set(m, (uiModels.get(m) ?? 0) + 1);
    const p = getTokenPoolId(m);
    uiPools.set(p, (uiPools.get(p) ?? 0) + 1);
  }
  assert.equal(uiPools.get('google_ai_studio'), 1, 'rebalanceAgentModels must stop Google AI Studio pool stacking');
  for (const [modelId, count] of uiModels.entries()) {
    assert.ok(count <= 2, `rebalanceAgentModels exceeded cap 2 on ${modelId}: ${count}`);
  }

  const rebalancedRuntime = rebalanceActiveSubAgents({
    agents: geminiHeavy,
    workspaceModelId: 'gemini-4-hydrogen',
    buildCandidatesForRole: (_slug, preferred) => [
      preferred,
      'gemini-4-hydrogen',
      'z-ai/glm-5.3:free',
      'prime-intellect/intellect-4:free',
      'nvidia/nemotron-3.5-lightning:free',
      'google/gemma-4-31b-it:free',
      'local-openai-compat',
    ],
  });
  assert.equal(
    rebalancedRuntime.poolCounts.google_ai_studio,
    1,
    'rebalanceActiveSubAgents must cap google_ai_studio pool at 1 when non-Google pools exist',
  );
  for (const [modelId, count] of Object.entries(rebalancedRuntime.modelCounts)) {
    assert.ok(count <= 2, `rebalanceActiveSubAgents exceeded cap 2 on ${modelId}: ${count}`);
  }

  // Personas: Systems Architect pruned, token/thinking tuned
  const personas = createDefaultPersonas();
  assert.equal(personas.some((p) => p.id === 'persona-architect'), false);
  for (const p of personas) {
    assert.ok(p.maxOutputTokens <= 4096, `Persona ${p.name} maxOutputTokens too high: ${p.maxOutputTokens}`);
    assert.notEqual(p.thinkingLevel, 'xhigh');
    assert.notEqual(p.thinkingLevel, 'high');
  }
}

function testGeminiAppUsageBankAndFormatting(): void {
  const today = getDateKey();
  const thisWeek = getWeekKey();
  const nowIso = new Date().toISOString();
  const summary = computeUsageSummary(
    [
      {
        id: 'u1',
        updatedAt: nowIso,
        date: today,
        weekKey: thisWeek,
        source: 'ai_studio',
        modelId: 'gemini-4-hydrogen',
        requests: 3,
        inputTokens: 600,
        outputTokens: 400,
        totalTokens: 1000,
      },
      {
        id: 'u2',
        updatedAt: nowIso,
        date: today,
        weekKey: thisWeek,
        source: 'gemini_app',
        modelId: 'gemini-app-web',
        requests: 4,
        inputTokens: 1500,
        outputTokens: 500,
        totalTokens: 2000,
      },
      {
        id: 'u3',
        updatedAt: nowIso,
        date: today,
        weekKey: thisWeek,
        source: 'antigravity',
        modelId: 'antigravity-preview-09-2026',
        requests: 2,
        inputTokens: 2000,
        outputTokens: 1000,
        totalTokens: 3000,
      },
    ],
    {
      ...DEFAULT_QUOTA_CONFIG,
      geminiAppExternalRequests: 5,
      geminiAppExternalTokens: 2500,
    },
  );

  assert.equal(summary.aiStudioRequests, 3);
  assert.equal(summary.aiStudioTokens, 1000);
  assert.equal(summary.antigravityRequests, 2);
  assert.equal(summary.antigravityTokens, 3000);
  assert.equal(summary.geminiAppRequests, 9);
  assert.equal(summary.geminiAppTokens, 4500);
  assert.equal(summary.mergedRequests, 14);
  assert.equal(summary.mergedTokens, 8500);
  assert.equal(
    summary.mergedTokenLimit,
    DEFAULT_QUOTA_CONFIG.aiStudioDailyTokens +
      DEFAULT_QUOTA_CONFIG.antigravityWeeklyTokens +
      DEFAULT_QUOTA_CONFIG.geminiAppDailyTokens,
  );

  assert.equal(formatCount(1234567), '1,234,567');
}

function testSanitizeStoppedRuns(): void {
  const now = new Date().toISOString();
  const cleaned = sanitizeStoredRuns([
    {
      id: 'crun-stopped',
      title: 'Explain main.js clearly.',
      createdAt: now,
      updatedAt: now,
      messages: [
        {
          id: 'u-1',
          role: 'user',
          text: 'Explain main.js clearly. Walk through its control flow, key functions, edge cases, and time complexity.',
          timestamp: now,
        },
        {
          id: 'a-1',
          role: 'assistant',
          text: 'Run stopped.',
          timestamp: now,
        },
      ],
    },
    {
      id: 'crun-partial',
      title: 'Keep partial output',
      createdAt: now,
      updatedAt: now,
      messages: [
        { id: 'u-2', role: 'user', text: 'Analyze app.js', timestamp: now },
        { id: 'a-2', role: 'assistant', text: 'Here is the analysis.\n\n*(Stopped)*', timestamp: now },
      ],
    },
  ]);

  assert.equal(cleaned.length, 1, 'Completely stopped run must be removed');
  assert.equal(cleaned[0].id, 'crun-partial');
  assert.equal(cleaned[0].messages[1].text, 'Here is the analysis.');
}

function testUiCopyDirectChatAndAntigravityServer(): void {
  const root = process.cwd();
  const appTsx = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const codingTsx = fs.readFileSync(path.join(root, 'src/components/CodingSpaceView.tsx'), 'utf8');
  const modelModalTsx = fs.readFileSync(path.join(root, 'src/components/ModelSettingsModal.tsx'), 'utf8');
  const toolsPanelTsx = fs.readFileSync(path.join(root, 'src/components/VibecodeToolsPanel.tsx'), 'utf8');
  const serverTs = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');

  assert.ok(appTsx.includes('Prompt the Shadow 5 or use voice prompting.'));
  assert.ok(codingTsx.includes('Prompt the Shadow 5 or use voice prompting.'));

  assert.equal(codingTsx.includes('Vibecode with '), false);
  assert.equal(codingTsx.includes('Manage connected tools'), false);
  assert.equal(codingTsx.includes('Run stopped.'), false);
  assert.equal(appTsx.includes('Run stopped.'), false);
  assert.equal(appTsx.includes('STARTER_PROMPTS'), false);
  assert.equal(codingTsx.includes('Ready for your next coding task.'), false);

  assert.ok(modelModalTsx.includes('<details'), 'ModelSettingsModal should use collapsible submenus');
  assert.ok(toolsPanelTsx.includes('<details'), 'VibecodeToolsPanel should use collapsible submenus');
  assert.ok(toolsPanelTsx.includes('Quick coding actions'), 'Quick coding actions live in Tools panel');
  assert.ok(serverTs.includes('verify_project_code'), 'Server provides Antigravity verification tool');
  assert.ok(serverTs.includes('Autonomous Antigravity Workflow'));

  for (const content of [appTsx, codingTsx, modelModalTsx, toolsPanelTsx, serverTs]) {
    assert.equal(content.includes('explain.mjs'), false);
    assert.equal(content.includes('include.mjs'), false);
  }
}

function main(): void {
  testHydrogenOrchestratorDefaultsAndTimeouts();
  testComplexityDelegationAndEscalation();
  testTokenPoolSegregationAndPersonas();
  testGeminiAppUsageBankAndFormatting();
  testSanitizeStoppedRuns();
  testUiCopyDirectChatAndAntigravityServer();
  console.log('ALL PHASE 7 UPDATES UNIT TESTS PASSED');
}

main();
