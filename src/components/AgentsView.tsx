import {
  ArrowLeft,
  Check,
  Play,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type {
  PersonaPreset,
  SubAgentToolPermission,
  ThinkingLevel,
  WorkspaceSubAgent,
} from '../types';
import {
  formatCount,
  formatRelativeTime,
  getTokenPoolId,
  getTokenPoolLabel,
  MAX_SIMULTANEOUS_AGENTS_PER_MODEL,
  MODEL_PRESETS,
  rebalanceAgentModels,
  SUB_AGENT_PERMISSIONS,
} from '../utils/workspace';
import { PersonasPanel } from './PersonasPanel';

interface AgentsViewProps {
  subAgents: WorkspaceSubAgent[];
  personas?: PersonaPreset[];
  workspaceModelId: string;
  onCreateSubAgent: (agent: WorkspaceSubAgent) => void;
  onUpdateSubAgent: (id: string, patch: Partial<WorkspaceSubAgent>) => void;
  onDeleteSubAgent: (id: string) => void;
  onResetDefaults: () => void;
  onRunWithSubAgent: (agent: WorkspaceSubAgent) => void;
  onCreatePersona?: (persona: PersonaPreset) => void;
  onUpdatePersona?: (id: string, patch: Partial<PersonaPreset>) => void;
  onDeletePersona?: (id: string) => void;
  onResetPersonas?: () => void;
}

const MODEL_SELECTABLE_PRESETS = MODEL_PRESETS.filter((p) => p.mode === 'model');

function sanitizeSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
}

export function AgentsView({
  subAgents,
  personas = [],
  workspaceModelId,
  onCreateSubAgent,
  onUpdateSubAgent,
  onDeleteSubAgent,
  onResetDefaults,
  onRunWithSubAgent,
  onCreatePersona,
  onUpdatePersona,
  onDeletePersona,
  onResetPersonas,
}: AgentsViewProps) {
  const [section, setSection] = useState<'agents' | 'personas'>('agents');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(subAgents[0]?.id ?? null);
  const [mobileShowEditor, setMobileShowEditor] = useState(false);

  const [draftName, setDraftName] = useState('');
  const [draftSlug, setDraftSlug] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftInstructions, setDraftInstructions] = useState('');
  const [draftModelSelect, setDraftModelSelect] = useState('default');
  const [draftCustomModel, setDraftCustomModel] = useState('');
  const [draftThinking, setDraftThinking] = useState<ThinkingLevel>('medium');
  const [draftPerms, setDraftPerms] = useState<SubAgentToolPermission[]>([]);
  const [savedNotice, setSavedNotice] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return subAgents;
    return subAgents.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.slug.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q),
    );
  }, [subAgents, query]);

  const activeAgent = useMemo(() => {
    if (!selectedId) return filtered[0] ?? null;
    return subAgents.find((a) => a.id === selectedId) ?? filtered[0] ?? null;
  }, [subAgents, filtered, selectedId]);

  useEffect(() => {
    if (!activeAgent) return;
    setDraftName(activeAgent.name);
    setDraftSlug(activeAgent.slug);
    setDraftDesc(activeAgent.description);
    setDraftInstructions(activeAgent.instructions);
    setDraftThinking(activeAgent.thinkingLevel ?? 'medium');
    setDraftPerms(activeAgent.toolPermissions);

    const modelVal = activeAgent.modelId?.trim() ?? '';
    if (!modelVal) {
      setDraftModelSelect('default');
      setDraftCustomModel('');
    } else if (MODEL_SELECTABLE_PRESETS.some((p) => p.id === modelVal)) {
      setDraftModelSelect(modelVal);
      setDraftCustomModel('');
    } else {
      setDraftModelSelect('custom');
      setDraftCustomModel(modelVal);
    }
    setSavedNotice(false);
  }, [activeAgent?.id]);

  const handleNewAgent = () => {
    const ts = Date.now();
    const id = `subagent-${ts}`;
    const agent: WorkspaceSubAgent = {
      id,
      slug: `specialist-${String(ts).slice(-4)}`,
      name: 'New Sub-Agent',
      description: 'Focused specialist delegated subtasks by the coordinator.',
      instructions:
        'Describe this sub-agent role, inputs, and output expectations:\n- Use only the tools assigned to you.\n- Report concrete, verified findings back to the coordinator.',
      toolPermissions: ['project_read'],
      enabled: true,
      builtIn: false,
      updatedAt: new Date().toISOString(),
    };
    onCreateSubAgent(agent);
    setSelectedId(id);
    setMobileShowEditor(true);
  };

  const togglePermission = (perm: SubAgentToolPermission) => {
    setDraftPerms((prev) =>
      prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm],
    );
  };

  const handleSave = () => {
    if (!activeAgent) return;
    const slugClean = sanitizeSlug(draftSlug || draftName) || activeAgent.slug;
    const resolvedModelId =
      draftModelSelect === 'default'
        ? undefined
        : draftModelSelect === 'custom'
          ? draftCustomModel.trim() || undefined
          : draftModelSelect;

    onUpdateSubAgent(activeAgent.id, {
      name: draftName.trim() || 'Untitled Sub-Agent',
      slug: slugClean,
      description: draftDesc.trim(),
      instructions: draftInstructions,
      modelId: resolvedModelId,
      thinkingLevel: draftThinking,
      toolPermissions: draftPerms,
      updatedAt: new Date().toISOString(),
    });
    setDraftSlug(slugClean);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 1800);
  };

  const enabledCount = subAgents.filter((a) => a.enabled).length;

  const { modelLoadMap, poolLoadMap } = useMemo(() => {
    const counts = new Map<string, number>();
    const pools = new Map<string, number>();
    for (const a of subAgents) {
      if (!a.enabled) continue;
      const m = a.modelId || workspaceModelId;
      counts.set(m, (counts.get(m) ?? 0) + 1);
      const p = getTokenPoolId(m);
      pools.set(p, (pools.get(p) ?? 0) + 1);
    }
    return { modelLoadMap: counts, poolLoadMap: pools };
  }, [subAgents, workspaceModelId]);

  const overloadedModels = useMemo(() => {
    const issues: string[] = [];
    for (const [id, count] of modelLoadMap.entries()) {
      if (count > MAX_SIMULTANEOUS_AGENTS_PER_MODEL) {
        issues.push(`${id} (${count})`);
      }
    }
    const googleCount = poolLoadMap.get('google_ai_studio') ?? 0;
    if (googleCount > 1) {
      issues.push(`Google AI Studio pool (${googleCount} agents)`);
    }
    return issues;
  }, [modelLoadMap, poolLoadMap]);

  const selectedModelForDraft =
    draftModelSelect === 'default'
      ? workspaceModelId
      : draftModelSelect === 'custom'
        ? draftCustomModel.trim() || workspaceModelId
        : draftModelSelect;

  const { draftProjectedCount, draftProjectedPoolCount } = useMemo(() => {
    if (!activeAgent || !activeAgent.enabled) {
      return { draftProjectedCount: 0, draftProjectedPoolCount: 0 };
    }
    let others = 0;
    let poolOthers = 0;
    const draftPool = getTokenPoolId(selectedModelForDraft);
    for (const a of subAgents) {
      if (a.id === activeAgent.id || !a.enabled) continue;
      const m = a.modelId || workspaceModelId;
      if (m === selectedModelForDraft) others += 1;
      if (getTokenPoolId(m) === draftPool) poolOthers += 1;
    }
    return {
      draftProjectedCount: others + 1,
      draftProjectedPoolCount: poolOthers + 1,
    };
  }, [activeAgent, subAgents, workspaceModelId, selectedModelForDraft]);

  const handleBalanceModels = () => {
    const balanced = rebalanceAgentModels(subAgents);
    for (const next of balanced) {
      const prev = subAgents.find((a) => a.id === next.id);
      if (prev && prev.modelId !== next.modelId) {
        onUpdateSubAgent(next.id, {
          modelId: next.modelId,
          updatedAt: new Date().toISOString(),
        });
      }
    }
  };

  return (
    <main className="flex flex-1 min-h-0 flex-col overflow-hidden bg-canvas">
      <div className="h-11 px-4 border-b border-hairline bg-panel flex items-center gap-4 shrink-0">
        <button
          type="button"
          onClick={() => setSection('agents')}
          className={`h-full text-xs font-medium border-b-2 transition-colors cursor-pointer ${
            section === 'agents' ? 'border-primary text-text' : 'border-transparent text-muted hover:text-text'
          }`}
        >
          The Shadow 5 ({enabledCount}/{subAgents.length})
        </button>
        <button
          type="button"
          onClick={() => setSection('personas')}
          className={`h-full text-xs font-medium border-b-2 transition-colors cursor-pointer ${
            section === 'personas' ? 'border-primary text-text' : 'border-transparent text-muted hover:text-text'
          }`}
        >
          Personas ({personas.length})
        </button>
      </div>

      {section === 'personas' && onCreatePersona && onUpdatePersona && onDeletePersona && onResetPersonas ? (
        <PersonasPanel
          personas={personas}
          onCreatePersona={onCreatePersona}
          onUpdatePersona={onUpdatePersona}
          onDeletePersona={onDeletePersona}
          onResetDefaults={onResetPersonas}
        />
      ) : (
      <div className="flex flex-1 min-h-0 overflow-hidden bg-canvas">
      <aside
        className={`${
          mobileShowEditor ? 'hidden' : 'flex'
        } md:flex w-full md:w-[300px] shrink-0 flex-col bg-panel md:border-r border-hairline`}
      >
        <div className="p-4 border-b border-hairline space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h1 className="text-[15px] font-medium text-text">The Shadow 5</h1>
              <p className="font-mono text-[11px] tabular-nums text-muted mt-0.5">
                Pool-segregated | max {MAX_SIMULTANEOUS_AGENTS_PER_MODEL}/model
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {overloadedModels.length > 0 && (
                <button
                  type="button"
                  onClick={handleBalanceModels}
                  title={`Rebalance: ${overloadedModels.join(', ')}`}
                  className="h-8 px-2.5 inline-flex items-center text-[11px] font-medium text-warning bg-raised border border-hairline rounded hover:border-muted cursor-pointer"
                >
                  Balance
                </button>
              )}
              <button
                type="button"
                onClick={onResetDefaults}
                title="Reset built-in sub-agents"
                className="w-8 h-8 inline-flex items-center justify-center text-muted hover:text-text bg-raised border border-hairline rounded transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleNewAgent}
                className="h-8 px-3 inline-flex items-center gap-1 text-xs font-medium bg-primary text-on-primary rounded hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New agent</span>
              </button>
            </div>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search agents..."
              className="w-full h-9 pl-8 pr-3 text-xs rounded border border-hairline bg-canvas text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
            />
          </div>
        </div>

        <ul className="flex-1 overflow-y-auto p-2 flex flex-col gap-1">
          {filtered.length === 0 ? (
            <li className="p-6 text-center text-xs text-muted">
              No agents match your search.
            </li>
          ) : (
            filtered.map((agent) => {
              const isSelected = activeAgent?.id === agent.id;
              return (
                <li
                  key={agent.id}
                  onClick={() => {
                    setSelectedId(agent.id);
                    setMobileShowEditor(true);
                  }}
                  className={`px-3 py-2.5 rounded flex items-start justify-between gap-2.5 cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-raised text-text'
                      : 'text-muted hover:text-text hover:bg-raised/60'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-1.5 min-w-0">
                      <span className="text-xs font-medium text-text truncate">
                        {agent.name}
                      </span>
                      <span className="font-mono text-[11px] text-muted truncate">
                        {agent.slug}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] tabular-nums text-muted mt-0.5 truncate">
                      {agent.modelId || workspaceModelId} | think: {agent.thinkingLevel ?? 'auto'} | {formatCount(agent.toolPermissions.length)} tools
                    </div>
                    <div className="text-[10px] text-muted/80 mt-0.5 truncate">
                      {getTokenPoolLabel(agent.modelId || workspaceModelId)}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={agent.enabled}
                    aria-label={`Toggle ${agent.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateSubAgent(agent.id, {
                        enabled: !agent.enabled,
                        updatedAt: new Date().toISOString(),
                      });
                    }}
                    className={`mt-0.5 relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                      agent.enabled ? 'bg-agent-active' : 'bg-hairline'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                        agent.enabled ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </aside>

      <section
        className={`${
          mobileShowEditor ? 'flex' : 'hidden'
        } md:flex flex-1 min-w-0 flex-col bg-canvas overflow-y-auto`}
      >
        {!activeAgent ? (
          <div className="flex-1 flex items-center justify-center p-10 text-xs text-muted">
            Select or create an agent to configure its role and tool access.
          </div>
        ) : (
          <div className="p-6 max-w-2xl w-full mx-auto flex flex-col gap-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-hairline pb-4">
              <div className="space-y-1 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileShowEditor(false)}
                  className="md:hidden inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-text mb-1 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>All agents</span>
                </button>
                <h2 className="text-[22px] leading-7 font-semibold tracking-tight text-text truncate">
                  {activeAgent.name}
                </h2>
                <p className="text-sm text-muted">
                  Configure role, model override, and tool access. Updated{' '}
                  {formatRelativeTime(activeAgent.updatedAt)}.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onRunWithSubAgent(activeAgent)}
                  className="h-9 px-3 rounded bg-raised border border-hairline text-text text-xs font-medium inline-flex items-center gap-1.5 hover:border-muted transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Use in chat</span>
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  className="h-9 px-4 rounded bg-primary text-on-primary text-sm font-medium inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity whitespace-nowrap cursor-pointer"
                >
                  {savedNotice ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Saved</span>
                    </>
                  ) : (
                    <span>Save agent</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDeleteSubAgent(activeAgent.id);
                    setMobileShowEditor(false);
                  }}
                  title="Delete agent"
                  className="w-9 h-9 rounded inline-flex items-center justify-center text-muted hover:text-error hover:bg-raised transition-colors cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="agent-name-input" className="text-xs font-medium text-text">
                  Name
                </label>
                <input
                  id="agent-name-input"
                  type="text"
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  className="h-9 px-3 rounded bg-panel border border-hairline text-sm text-text focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="agent-slug-input" className="text-xs font-medium text-text">
                  Delegation ID (slug)
                </label>
                <input
                  id="agent-slug-input"
                  type="text"
                  value={draftSlug}
                  onChange={(e) => setDraftSlug(e.target.value)}
                  placeholder="researcher"
                  className="h-9 px-3 rounded bg-panel border border-hairline font-mono text-xs text-text focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="agent-desc-input" className="text-xs font-medium text-text">
                Short description
              </label>
              <input
                id="agent-desc-input"
                type="text"
                value={draftDesc}
                onChange={(e) => setDraftDesc(e.target.value)}
                className="h-9 px-3 rounded bg-panel border border-hairline text-sm text-text focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="agent-model-select" className="text-xs font-medium text-text">
                  Model
                </label>
                <select
                  id="agent-model-select"
                  value={draftModelSelect}
                  onChange={(e) => setDraftModelSelect(e.target.value)}
                  className="h-9 px-3 rounded bg-panel border border-hairline font-mono text-xs text-text focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                >
                  <option value="default">
                    Workspace default ({workspaceModelId})
                  </option>
                  {MODEL_SELECTABLE_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.id} ({preset.tier})
                    </option>
                  ))}
                  <option value="custom">Custom model ID...</option>
                </select>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="agent-thinking-select" className="text-xs font-medium text-text">
                  Thinking level
                </label>
                <select
                  id="agent-thinking-select"
                  value={draftThinking}
                  onChange={(e) => setDraftThinking(e.target.value as ThinkingLevel)}
                  className="h-9 px-3 rounded bg-panel border border-hairline font-mono text-xs text-text focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                >
                  <option value="minimal">minimal</option>
                  <option value="low">low</option>
                  <option value="medium">medium</option>
                  <option value="high">high</option>
                  <option value="xhigh">xhigh</option>
                  <option value="auto">auto</option>
                </select>
              </div>

              {draftModelSelect === 'custom' && (
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <label htmlFor="agent-custom-model" className="text-xs font-medium text-text">
                    Custom model ID
                  </label>
                  <input
                    id="agent-custom-model"
                    type="text"
                    value={draftCustomModel}
                    onChange={(e) => setDraftCustomModel(e.target.value)}
                    placeholder="gemini-4-hydrogen"
                    className="h-9 px-3 rounded bg-panel border border-hairline font-mono text-xs text-text focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                  />
                </div>
              )}
              {draftProjectedCount > MAX_SIMULTANEOUS_AGENTS_PER_MODEL && (
                <p className="sm:col-span-2 text-xs text-warning">
                  {selectedModelForDraft} is already assigned to {draftProjectedCount} enabled agents. Runtime balancer caps simultaneous roles at {MAX_SIMULTANEOUS_AGENTS_PER_MODEL} per model unless distinct models are unavailable.
                </p>
              )}
              {getTokenPoolId(selectedModelForDraft) === 'google_ai_studio' &&
                draftProjectedPoolCount > 1 && (
                  <p className="sm:col-span-2 text-xs text-warning">
                    {draftProjectedPoolCount} enabled agents share the Google AI Studio token pool. Segregate specialist agents to non-Gemini pools to preserve quota.
                  </p>
                )}
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-text">Tool permissions</span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {SUB_AGENT_PERMISSIONS.map((perm) => {
                  const checked = draftPerms.includes(perm.id);
                  return (
                    <label
                      key={perm.id}
                      className={`flex items-start gap-2.5 p-3 rounded border transition-colors cursor-pointer ${
                        checked
                          ? 'border-agent-active/60 bg-raised'
                          : 'border-hairline bg-panel hover:bg-raised/50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePermission(perm.id)}
                        className="mt-0.5 accent-agent-active"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-text">{perm.label}</div>
                        <div className="text-xs text-muted leading-snug">
                          {perm.description}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="agent-prompt-input" className="text-xs font-medium text-text">
                System instructions
              </label>
              <textarea
                id="agent-prompt-input"
                rows={8}
                value={draftInstructions}
                onChange={(e) => setDraftInstructions(e.target.value)}
                className="p-3.5 rounded bg-panel border border-hairline font-mono text-[13px] leading-relaxed text-text focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring resize-y"
              />
            </div>
          </div>
        )}
      </section>
      </div>
      )}
    </main>
  );
}
