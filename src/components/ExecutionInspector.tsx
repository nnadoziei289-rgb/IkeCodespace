import {
  AlertCircle,
  Bot,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  FileText,
  Globe,
  Layers,
  Loader2,
  Search,
  ShieldAlert,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ExecutionStep, UsageStats, WorkspaceArtifact } from '../types';
import { downloadArtifact, formatBytes, formatClockTime } from '../utils/workspace';

interface ExecutionInspectorProps {
  steps: ExecutionStep[];
  artifacts: WorkspaceArtifact[];
  usage?: UsageStats;
  isStreaming: boolean;
  streamingPhase: string;
  onOpenArtifact: (artifactId: string) => void;
}

type TraceEntry =
  | { kind: 'step'; step: ExecutionStep }
  | {
      kind: 'group';
      subAgentId: string;
      subAgentName: string;
      subAgentModel?: string;
      steps: ExecutionStep[];
      startStep?: ExecutionStep;
      doneStep?: ExecutionStep;
      errorStep?: ExecutionStep;
    };

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function StepIcon({ type }: { type: ExecutionStep['type'] }) {
  switch (type) {
    case 'thought':
      return <Brain className="w-3.5 h-3.5 text-muted shrink-0" />;
    case 'skill_load':
      return <Sparkles className="w-3.5 h-3.5 text-agent-active shrink-0" />;
    case 'mcp_route':
      return <Layers className="w-3.5 h-3.5 text-agent-active shrink-0" />;
    case 'escalation':
      return <ShieldAlert className="w-3.5 h-3.5 text-error shrink-0" />;
    case 'google_search_call':
    case 'google_search_result':
      return <Search className="w-3.5 h-3.5 text-agent-active shrink-0" />;
    case 'url_context_call':
    case 'url_context_result':
      return <Globe className="w-3.5 h-3.5 text-agent-active shrink-0" />;
    case 'function_call':
      return <Wrench className="w-3.5 h-3.5 text-warning shrink-0" />;
    case 'function_result':
      return <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0" />;
    case 'subagent_start':
      return <Bot className="w-3.5 h-3.5 text-agent-active shrink-0" />;
    case 'subagent_done':
      return <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0" />;
    case 'error':
      return <AlertCircle className="w-3.5 h-3.5 text-error shrink-0" />;
    default:
      return <FileCode2 className="w-3.5 h-3.5 text-muted shrink-0" />;
  }
}

function StepRow({
  step,
  isOpen,
  onToggle,
  compact = false,
}: {
  step: ExecutionStep;
  isOpen: boolean;
  onToggle: () => void;
  compact?: boolean;
}) {
  const hasPayload = Boolean(
    step.detail ||
      step.resultPreview ||
      (step.args && Object.keys(step.args).length > 0),
  );

  return (
    <div
      className={`rounded border border-hairline overflow-hidden ${
        compact ? 'bg-panel' : 'bg-raised'
      }`}
    >
      <button
        type="button"
        disabled={!hasPayload}
        onClick={() => hasPayload && onToggle()}
        className={`w-full text-left px-3 py-2 flex items-start gap-2.5 transition-colors ${
          hasPayload ? 'hover:bg-canvas/50 cursor-pointer' : 'cursor-default'
        }`}
      >
        <div className="mt-0.5">
          <StepIcon type={step.type} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-xs text-text truncate">
              {step.title}
            </span>
            <span className="font-mono text-[10.5px] tabular-nums text-muted shrink-0">
              {formatClockTime(step.timestamp)}
            </span>
          </div>
          {step.summary && (
            <p className="text-xs text-muted mt-0.5 line-clamp-2 leading-snug">
              {step.summary}
            </p>
          )}
        </div>
        {hasPayload && (
          <span className="mt-0.5 text-muted shrink-0">
            {isOpen ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </span>
        )}
      </button>

      {isOpen && hasPayload && (
        <div className="px-3 pb-3 pt-2 border-t border-hairline space-y-2 bg-canvas">
          {step.detail && (
            <p className="text-xs leading-relaxed text-muted whitespace-pre-wrap">
              {step.detail}
            </p>
          )}
          {step.args && Object.keys(step.args).length > 0 && (
            <div>
              <div className="text-[11px] font-medium text-muted mb-1">
                Arguments
              </div>
              <pre className="p-2.5 rounded bg-code-bg border border-code-hairline text-[11px] font-mono text-code-text overflow-x-auto max-h-48">
                {JSON.stringify(step.args, null, 2)}
              </pre>
            </div>
          )}
          {step.resultPreview && (
            <div>
              <div className="text-[11px] font-medium text-muted mb-1">
                Result preview
              </div>
              <pre className="p-2.5 rounded bg-code-bg border border-code-hairline text-[11px] font-mono text-code-text overflow-x-auto max-h-48 whitespace-pre-wrap break-all">
                {step.resultPreview}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ExecutionInspector({
  steps,
  artifacts,
  usage,
  isStreaming,
  streamingPhase,
  onOpenArtifact,
}: ExecutionInspectorProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  const toggleStep = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleGroup = (id: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const entries = useMemo<TraceEntry[]>(() => {
    const out: TraceEntry[] = [];
    const groupMap = new Map<string, Extract<TraceEntry, { kind: 'group' }>>();

    for (const step of steps) {
      if (!step.subAgentId) {
        out.push({ kind: 'step', step });
        continue;
      }

      let group = groupMap.get(step.subAgentId);
      if (!group) {
        group = {
          kind: 'group',
          subAgentId: step.subAgentId,
          subAgentName: step.subAgentName || 'Sub-Agent',
          subAgentModel: step.subAgentModel,
          steps: [],
        };
        groupMap.set(step.subAgentId, group);
        out.push(group);
      }

      if (step.type === 'subagent_start') {
        group.startStep = step;
      } else if (step.type === 'subagent_done') {
        group.doneStep = step;
      } else if (step.type === 'error' && !group.doneStep) {
        group.errorStep = step;
        group.steps.push(step);
      } else {
        group.steps.push(step);
      }
    }

    return out;
  }, [steps]);

  const groupIds = useMemo(
    () =>
      entries
        .filter((e): e is Extract<TraceEntry, { kind: 'group' }> => e.kind === 'group')
        .map((e) => e.subAgentId),
    [entries],
  );

  const anyExpanded = groupIds.some((id) => !collapsedGroups[id]);

  const handleToggleAllGroups = () => {
    const next: Record<string, boolean> = {};
    for (const id of groupIds) next[id] = anyExpanded;
    setCollapsedGroups(next);
  };

  return (
    <aside className="flex flex-col h-full bg-panel">
      <div className="px-4 py-2.5 border-b border-hairline flex items-center justify-between gap-2">
        <span className="font-mono text-xs tabular-nums text-muted whitespace-nowrap">
          {groupIds.length > 0 ? `${groupIds.length.toLocaleString('en-US')} sub-agents | ` : ''}
          {steps.length.toLocaleString('en-US')} {steps.length === 1 ? 'step' : 'steps'}
        </span>
        {groupIds.length > 0 && (
          <button
            type="button"
            onClick={handleToggleAllGroups}
            className="text-xs font-medium text-muted hover:text-text cursor-pointer whitespace-nowrap"
          >
            {anyExpanded ? 'Collapse all' : 'Expand all'}
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {isStreaming && (
          <div className="flex items-center gap-2.5 text-xs text-on-agent-container bg-agent-container border border-agent-active/40 rounded px-3 py-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-agent-active" />
            <span className="truncate font-medium">
              {streamingPhase || 'Running agent...'}
            </span>
          </div>
        )}

        {steps.length === 0 && !isStreaming ? (
          <div className="py-10 text-center space-y-1.5">
            <p className="text-sm font-medium text-text">No steps recorded</p>
            <p className="text-xs text-muted leading-relaxed max-w-[240px] mx-auto">
              Run a prompt to inspect coordinator steps, nested sub-agent runs, tool arguments, and outputs.
            </p>
          </div>
        ) : (
          <ol className="space-y-2.5">
            {entries.map((entry) => {
              if (entry.kind === 'step') {
                return (
                  <li key={entry.step.id}>
                    <StepRow
                      step={entry.step}
                      isOpen={Boolean(expandedIds[entry.step.id])}
                      onToggle={() => toggleStep(entry.step.id)}
                    />
                  </li>
                );
              }

              const isExpanded = !collapsedGroups[entry.subAgentId];
              const isRunning = !entry.doneStep && !entry.errorStep && isStreaming;
              const statusLabel = entry.errorStep
                ? 'Error'
                : entry.doneStep
                  ? 'Done'
                  : isRunning
                    ? 'Running'
                    : 'Stopped';
              const statusClass = entry.errorStep
                ? 'text-error'
                : entry.doneStep
                  ? 'text-success'
                  : isRunning
                    ? 'text-agent-active'
                    : 'text-muted';
              const duration = formatDuration(
                entry.doneStep?.durationMs ?? entry.errorStep?.durationMs,
              );
              const tokens = entry.doneStep?.tokens;

              return (
                <li
                  key={entry.subAgentId}
                  className="rounded border border-agent-active/35 bg-canvas overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => toggleGroup(entry.subAgentId)}
                    className="w-full text-left px-3 py-2.5 flex items-start gap-2.5 hover:bg-raised transition-colors cursor-pointer"
                  >
                    <div className="mt-0.5">
                      {isRunning ? (
                        <Loader2 className="w-3.5 h-3.5 text-agent-active animate-spin shrink-0" />
                      ) : entry.errorStep ? (
                        <AlertCircle className="w-3.5 h-3.5 text-error shrink-0" />
                      ) : (
                        <Bot className="w-3.5 h-3.5 text-agent-active shrink-0" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-text truncate">
                          {entry.subAgentName}
                        </span>
                        <span className={`font-mono text-[11px] tabular-nums shrink-0 ${statusClass}`}>
                          {statusLabel}
                          {duration ? ` | ${duration}` : ''}
                        </span>
                      </div>
                      {entry.startStep?.summary && (
                        <p className="text-xs text-muted mt-0.5 line-clamp-1">
                          {entry.startStep.summary}
                        </p>
                      )}
                      <div className="mt-1 font-mono text-[11px] tabular-nums text-muted truncate">
                        {entry.subAgentModel || 'default'} | {entry.steps.length.toLocaleString('en-US')}{' '}
                        {entry.steps.length === 1 ? 'step' : 'steps'}
                        {tokens ? ` | ${tokens.toLocaleString('en-US')} tok` : ''}
                      </div>
                    </div>
                    <span className="mt-0.5 text-muted shrink-0">
                      {isExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </span>
                  </button>

                  {isExpanded && (
                    <div className="px-3 pb-3 pt-2 border-t border-hairline bg-canvas space-y-1.5">
                      {entry.steps.length === 0 ? (
                        <p className="text-xs text-muted py-1 px-1">
                          {isRunning ? 'Executing subtask...' : 'No inner tool steps recorded.'}
                        </p>
                      ) : (
                        entry.steps.map((inner) => (
                          <StepRow
                            key={inner.id}
                            step={inner}
                            isOpen={Boolean(expandedIds[inner.id])}
                            onToggle={() => toggleStep(inner.id)}
                            compact
                          />
                        ))
                      )}
                      {entry.doneStep && (
                        <StepRow
                          step={entry.doneStep}
                          isOpen={Boolean(expandedIds[entry.doneStep.id])}
                          onToggle={() => toggleStep(entry.doneStep!.id)}
                          compact
                        />
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        )}

        {artifacts.length > 0 && (
          <div className="pt-4 border-t border-hairline space-y-2">
            <h3 className="text-xs font-medium text-text">Generated reports</h3>
            <div className="space-y-2">
              {artifacts.map((art) => (
                <div
                  key={art.id}
                  className="flex items-center justify-between gap-2 p-2.5 rounded border border-hairline bg-raised"
                >
                  <button
                    type="button"
                    onClick={() => onOpenArtifact(art.id)}
                    className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer group"
                  >
                    <FileText className="w-4 h-4 text-muted shrink-0" />
                    <div className="min-w-0">
                      <div className="font-mono text-xs text-text truncate group-hover:text-agent-active">
                        {art.filename}
                      </div>
                      <div className="font-mono text-[11px] tabular-nums text-muted">
                        {art.kind.toUpperCase()} | {formatBytes(art.sizeBytes)}
                        {art.subAgentName ? ` | via ${art.subAgentName}` : ''}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadArtifact(art)}
                    title={`Download ${art.filename}`}
                    className="w-8 h-8 rounded inline-flex items-center justify-center text-muted hover:text-text hover:bg-canvas transition-colors shrink-0 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {usage && (usage.totalTokens ?? 0) > 0 && (
          <div className="pt-4 border-t border-hairline">
            <h3 className="text-xs font-medium text-text mb-2">Token usage</h3>
            <dl className="grid grid-cols-3 gap-2 text-xs">
              <div>
                <dt className="text-muted">Input</dt>
                <dd className="font-mono tabular-nums text-text">
                  {(usage.inputTokens ?? 0).toLocaleString('en-US')}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Output</dt>
                <dd className="font-mono tabular-nums text-text">
                  {(usage.outputTokens ?? 0).toLocaleString('en-US')}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Total</dt>
                <dd className="font-mono tabular-nums text-text">
                  {(usage.totalTokens ?? 0).toLocaleString('en-US')}
                </dd>
              </div>
            </dl>
          </div>
        )}
      </div>
    </aside>
  );
}
