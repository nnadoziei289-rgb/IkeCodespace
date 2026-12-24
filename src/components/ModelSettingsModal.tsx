import { Download, Moon, RefreshCw, Sun, Upload, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type {
  BackendAvailability,
  DiscoveredModel,
  EngineMode,
  ModelCapabilityEntry,
  ModelConfig,
  ModelDiscoveryResponse,
  ModelRoutingStatusResponse,
  SyncState,
  ThinkingLevel,
  UsageQuotaConfig,
  UsageRecord,
} from '../types';
import {
  classifyModelIdentity,
  computeUsageSummary,
  DEFAULT_MODEL_CONFIG,
  DEFAULT_QUOTA_CONFIG,
  formatRelativeTime,
  formatTokenCount,
  MODEL_PRESETS,
} from '../utils/workspace';
import { PWAInstallButton } from './PWAInstallButton';

interface ModelSettingsModalProps {
  config: ModelConfig;
  theme: 'light' | 'dark';
  usageRecords?: UsageRecord[];
  quotaConfig?: UsageQuotaConfig;
  syncState?: SyncState;
  onThemeChange: (next: 'light' | 'dark') => void;
  onQuotaConfigChange?: (next: UsageQuotaConfig) => void;
  onSyncCreate?: () => Promise<void>;
  onSyncPush?: (code: string) => Promise<void>;
  onSyncPull?: (code: string) => Promise<void>;
  onExportBundle: () => void;
  onImportBundleClick: () => void;
  onSave: (next: ModelConfig) => void;
  onClose: () => void;
}

const THINKING_OPTIONS: Array<{ value: ThinkingLevel; label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: 'minimal', label: 'Min' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Med' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Max' },
];

export function ModelSettingsModal({
  config,
  theme,
  usageRecords = [],
  quotaConfig = DEFAULT_QUOTA_CONFIG,
  syncState = { code: '', autoSync: false },
  onThemeChange,
  onQuotaConfigChange,
  onSyncCreate,
  onSyncPush,
  onSyncPull,
  onExportBundle,
  onImportBundleClick,
  onSave,
  onClose,
}: ModelSettingsModalProps) {
  const [selectedId, setSelectedId] = useState(config.id);
  const [selectedMode, setSelectedMode] = useState<EngineMode>(config.mode);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>(config.thinkingLevel);
  const [autoRouteEnabled, setAutoRouteEnabled] = useState<boolean>(
    config.autoRouteEnabled ?? true,
  );
  const [freeOnlyRouting, setFreeOnlyRouting] = useState<boolean>(
    config.freeOnlyRouting ?? true,
  );
  const [availability, setAvailability] = useState<BackendAvailability | null>(null);
  const [discoverBusy, setDiscoverBusy] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [discoveredOpenRouter, setDiscoveredOpenRouter] = useState<DiscoveredModel[]>([]);
  const [discoveredCompat, setDiscoveredCompat] = useState<DiscoveredModel[]>([]);
  const [discoveredAt, setDiscoveredAt] = useState<string | null>(null);
  const [discoverWarnings, setDiscoverWarnings] = useState<string[]>([]);
  const [routingModels, setRoutingModels] = useState<ModelCapabilityEntry[]>([]);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [customId, setCustomId] = useState(
    MODEL_PRESETS.some((p) => p.id === config.id) ? '' : config.id,
  );
  const [customMode, setCustomMode] = useState<EngineMode>(config.mode);
  const [syncCodeInput, setSyncCodeInput] = useState(syncState.code);
  const [syncBusy, setSyncBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (syncState.code) setSyncCodeInput(syncState.code);
  }, [syncState.code]);

  useEffect(() => {
    let active = true;
    fetch('/api/models/routing-status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: ModelRoutingStatusResponse | null) => {
        if (!active || !data) return;
        if (data.availability) setAvailability(data.availability);
        if (Array.isArray(data.models)) setRoutingModels(data.models);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleVerifyModels = async () => {
    setVerifyBusy(true);
    setVerifyError(null);
    try {
      const resp = await fetch('/api/models/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!resp.ok) throw new Error(`Verification failed (HTTP ${resp.status}).`);
      const statusResp = await fetch('/api/models/routing-status');
      if (statusResp.ok) {
        const statusData = (await statusResp.json()) as ModelRoutingStatusResponse;
        setRoutingModels(Array.isArray(statusData.models) ? statusData.models : []);
      }
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : 'Model verification failed.');
    } finally {
      setVerifyBusy(false);
    }
  };

  const usageSummary = computeUsageSummary(usageRecords, quotaConfig);

  const freePresets = MODEL_PRESETS.filter((p) => p.tier === 'free');
  const paidPresets = MODEL_PRESETS.filter((p) => p.tier === 'paid');

  const isPresetConnected = (provider: 'google' | 'openrouter' | 'openai_compat') => {
    if (!availability) return provider === 'google';
    if (provider === 'google') return availability.google;
    if (provider === 'openrouter') return availability.openrouter;
    return availability.openaiCompat;
  };

  const handleDiscoverModels = async (refresh = false) => {
    setDiscoverBusy(true);
    setDiscoverError(null);
    try {
      const resp = await fetch(`/api/models/discover${refresh ? '?refresh=1' : ''}`);
      if (!resp.ok) {
        throw new Error(`Discovery failed (HTTP ${resp.status}).`);
      }
      const data = (await resp.json()) as ModelDiscoveryResponse;
      if (data.availability) setAvailability(data.availability);
      setDiscoveredOpenRouter(Array.isArray(data.openrouterFree) ? data.openrouterFree : []);
      setDiscoveredCompat(Array.isArray(data.openaiCompat) ? data.openaiCompat : []);
      setDiscoveredAt(data.fetchedAt ?? null);
      setDiscoverWarnings(Array.isArray(data.warnings) ? data.warnings : []);
    } catch (err) {
      setDiscoverError(err instanceof Error ? err.message : 'Could not discover live models.');
    } finally {
      setDiscoverBusy(false);
    }
  };

  const handleApply = (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedCustom = customId.trim();
    if (trimmedCustom) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{1,100}$/.test(trimmedCustom)) {
        setError('Use a valid model or agent ID (letters, numbers, hyphens, dots, slashes, colons).');
        return;
      }
      onSave({
        id: trimmedCustom,
        label: trimmedCustom,
        mode: customMode,
        thinkingLevel,
        autoRouteEnabled,
        freeOnlyRouting,
      });
      onClose();
      return;
    }

    const preset = MODEL_PRESETS.find((p) => p.id === selectedId) ?? MODEL_PRESETS[0];
    onSave({
      id: preset.id,
      label: preset.label,
      mode: preset.mode,
      thinkingLevel,
      autoRouteEnabled,
      freeOnlyRouting,
    });
    onClose();
  };

  const handleReset = () => {
    setSelectedId(DEFAULT_MODEL_CONFIG.id);
    setSelectedMode(DEFAULT_MODEL_CONFIG.mode);
    setThinkingLevel(DEFAULT_MODEL_CONFIG.thinkingLevel);
    setAutoRouteEnabled(true);
    setFreeOnlyRouting(true);
    setCustomId('');
    onSave(DEFAULT_MODEL_CONFIG);
    onClose();
  };

  const activeMode = customId.trim() ? customMode : selectedMode;

  return (
    <div
      className="fixed inset-0 z-50 bg-canvas/75 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <form
        onSubmit={handleApply}
        onClick={(e) => e.stopPropagation()}
        style={{ boxShadow: 'var(--modal-shadow)' }}
        className="w-full max-w-xl max-h-[90vh] flex flex-col rounded bg-panel border border-hairline overflow-hidden"
      >
        <header className="h-14 px-6 border-b border-hairline flex items-center justify-between gap-4 shrink-0">
          <h2 className="text-[17px] font-semibold text-text">Model settings</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded inline-flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-5">
          {(() => {
            const activeId = customId.trim() || selectedId;
            const identity = classifyModelIdentity(activeId);
            return (
              <div className="p-3 rounded-md bg-canvas border border-hairline space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-mono text-text/90 truncate">{activeId}</span>
                  <span className={`text-[11px] font-medium shrink-0 ${identity.isBlockedHere ? 'text-warning' : 'text-muted'}`}>
                    {identity.label}
                  </span>
                </div>
                <div className="text-[11px] text-muted">{identity.note}</div>
              </div>
            );
          })()}

          <div className="p-3 rounded-md bg-canvas border border-hairline space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-medium text-text">
                  Strength-based auto-routing & fallback
                </div>
                <div className="text-[11px] text-muted">
                  Routes each agent by strength and falls back with exponential backoff on 429 or token limits.
                </div>
              </div>
              <input
                type="checkbox"
                checked={autoRouteEnabled}
                onChange={(e) => setAutoRouteEnabled(e.target.checked)}
                aria-label="Enable auto-routing"
                className="w-4 h-4 accent-agent-active shrink-0 cursor-pointer"
              />
            </div>
            <div className="flex items-center justify-between gap-3 pt-2 border-t border-hairline">
              <div className="min-w-0">
                <div className="text-xs font-medium text-text">Free & open-source models only</div>
                <div className="text-[11px] text-muted">
                  Blocks paid models from selection and automatic fallback.
                </div>
              </div>
              <input
                type="checkbox"
                checked={freeOnlyRouting}
                onChange={(e) => setFreeOnlyRouting(e.target.checked)}
                aria-label="Free and open-source models only"
                className="w-4 h-4 accent-agent-active shrink-0 cursor-pointer"
              />
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted">Free & open-source models</span>
              <div className="flex items-center gap-3 text-[11px]">
                <span className={isPresetConnected('google') ? 'text-success' : 'text-muted'}>
                  Gemini: {isPresetConnected('google') ? 'Ready' : 'No key'}
                </span>
                <span className={isPresetConnected('openrouter') ? 'text-success' : 'text-muted'}>
                  OpenRouter: {isPresetConnected('openrouter') ? 'Ready' : 'No key'}
                </span>
                <span className={isPresetConnected('openai_compat') ? 'text-success' : 'text-muted'}>
                  Local: {isPresetConnected('openai_compat') ? 'Connected' : 'Unset'}
                </span>
              </div>
            </div>
            <div className="border border-hairline rounded divide-y divide-hairline bg-canvas overflow-hidden">
              {freePresets.map((preset) => {
                const checked = !customId.trim() && selectedId === preset.id;
                const connected = isPresetConnected(preset.provider);
                const providerBadge =
                  preset.provider === 'google'
                    ? preset.id === 'gemini-helium'
                      ? 'Default · Ready'
                      : 'Gemini · Ready'
                    : preset.provider === 'openrouter'
                      ? connected
                        ? 'OpenRouter · Ready'
                        : `Set ${preset.requiresEnv}`
                      : connected
                        ? `Local${availability?.openaiCompatModel ? ` (${availability.openaiCompatModel})` : ''}`
                        : `Set ${preset.requiresEnv}`;
                return (
                  <label
                    key={preset.id}
                    className={`px-4 py-2.5 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                      checked ? 'bg-raised' : 'hover:bg-raised/70'
                    }`}
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <input
                        type="radio"
                        name="model"
                        value={preset.id}
                        checked={checked}
                        onChange={() => {
                          setCustomId('');
                          setSelectedId(preset.id);
                          setSelectedMode(preset.mode);
                        }}
                        className="w-4 h-4 accent-agent-active shrink-0"
                      />
                      <span className="min-w-0">
                        <span className="block font-mono text-[13px] text-text truncate">
                          {preset.id}
                        </span>
                        <span className="block text-[11px] text-muted truncate">
                          {preset.strengths.join(', ')}
                        </span>
                      </span>
                    </span>
                    <span
                      className={`text-[11px] font-medium shrink-0 ${
                        connected ? 'text-success' : 'text-muted'
                      }`}
                    >
                      {providerBadge}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="p-3 rounded-md bg-canvas border border-hairline space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-medium text-text">Live free model discovery</div>
                <div className="text-[11px] text-muted">
                  Queries OpenRouter public catalog and optional OPENAI_COMPAT_BASE_URL/models.
                </div>
              </div>
              <button
                type="button"
                disabled={discoverBusy}
                onClick={() => handleDiscoverModels(Boolean(discoveredAt))}
                className="h-8 px-2.5 rounded-md bg-raised border border-hairline text-xs font-medium text-text hover:border-muted disabled:opacity-50 inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${discoverBusy ? 'animate-spin' : ''}`} />
                <span>{discoverBusy ? 'Scanning...' : discoveredAt ? 'Refresh live list' : 'Discover live free models'}</span>
              </button>
            </div>
            {discoverError && <p className="text-[11px] text-error">{discoverError}</p>}
            {discoverWarnings.length > 0 && (
              <div className="space-y-0.5 text-[11px] text-warning">
                {discoverWarnings.map((w, idx) => (
                  <p key={idx}>{w}</p>
                ))}
              </div>
            )}
            {discoveredAt && (
              <div className="space-y-2">
                <div className="text-[11px] text-muted">
                  Found {discoveredOpenRouter.length} free OpenRouter model{discoveredOpenRouter.length === 1 ? '' : 's'}
                  {discoveredCompat.length > 0
                    ? ` and ${discoveredCompat.length} local model${discoveredCompat.length === 1 ? '' : 's'}`
                    : ''}
                  . Click one to select it.
                </div>
                {discoveredCompat.length > 0 && (
                  <div className="border border-hairline rounded divide-y divide-hairline max-h-28 overflow-y-auto bg-panel/40">
                    {discoveredCompat.map((m) => {
                      const active = !customId.trim() && selectedId === 'local-openai-compat';
                      return (
                        <button
                          key={`compat-${m.id}`}
                          type="button"
                          onClick={() => {
                            setCustomId('');
                            setSelectedId('local-openai-compat');
                            setSelectedMode('model');
                            setError(null);
                          }}
                          className={`w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left text-xs transition-colors cursor-pointer ${
                            active ? 'bg-raised text-text' : 'hover:bg-raised/70 text-text'
                          }`}
                        >
                          <span className="font-mono truncate">{m.id}</span>
                          <span className="text-[11px] text-success shrink-0">Local</span>
                        </button>
                      );
                    })}
                  </div>
                )}
                {discoveredOpenRouter.length > 0 && (
                  <div className="border border-hairline rounded divide-y divide-hairline max-h-40 overflow-y-auto bg-panel/40">
                    {discoveredOpenRouter.map((m) => {
                      const active = customId.trim() === m.id;
                      return (
                        <button
                          key={`or-${m.id}`}
                          type="button"
                          onClick={() => {
                            setCustomId(m.id);
                            setCustomMode('model');
                            setError(null);
                          }}
                          className={`w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left text-xs transition-colors cursor-pointer ${
                            active ? 'bg-raised text-text' : 'hover:bg-raised/70 text-text'
                          }`}
                        >
                          <span className="font-mono truncate">{m.id}</span>
                          <span className="flex items-center gap-2 text-[11px] text-muted shrink-0 font-mono tabular-nums">
                            {m.openWeight && <span className="font-sans text-text/80">Open-weight</span>}
                            {m.contextLength > 0 && <span>{formatTokenCount(m.contextLength)}</span>}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="p-3 rounded-md bg-canvas border border-hairline space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-medium text-text">Verification & capability routing</div>
                <div className="text-[11px] text-muted">
                  Tests live inference and structured tool calling. Distinguishes tested vs estimated capabilities.
                </div>
              </div>
              <button
                type="button"
                disabled={verifyBusy}
                onClick={handleVerifyModels}
                className="h-8 px-2.5 rounded-md bg-raised border border-hairline text-xs font-medium text-text hover:border-muted disabled:opacity-50 inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${verifyBusy ? 'animate-spin' : ''}`} />
                <span>{verifyBusy ? 'Verifying...' : 'Verify active models'}</span>
              </button>
            </div>
            {verifyError && <p className="text-[11px] text-error">{verifyError}</p>}
            {routingModels.length > 0 && (
              <div className="border border-hairline rounded divide-y divide-hairline max-h-40 overflow-y-auto bg-panel/40">
                {routingModels
                  .filter((m) => m.available || m.verification)
                  .map((m) => {
                    const v = m.verification;
                    const c = v?.checks;
                    const h = m.health;
                    const tag = (s?: string) => (s === 'passed' ? 'ok' : s === 'failed' ? 'fail' : s === 'expired' ? 'exp' : '-');
                    const statusText = m.quotaExhausted
                      ? 'Quota exhausted'
                      : v
                        ? v.stale
                          ? 'Expired'
                          : v.inferenceOk && v.toolCallOk
                            ? 'Verified'
                            : v.inferenceOk
                              ? 'Partial'
                              : 'Failed'
                        : 'Not tested';
                    const cooldownLabel =
                      m.cooldownRemainingSec >= 3600
                        ? `${Math.round(m.cooldownRemainingSec / 3600)}h`
                        : m.cooldownRemainingSec >= 60
                          ? `${Math.round(m.cooldownRemainingSec / 60)}m`
                          : `${m.cooldownRemainingSec}s`;
                    return (
                      <div
                        key={`rt-${m.id}`}
                        className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="min-w-0">
                          <div className="font-mono text-text/85 truncate">{m.id}</div>
                          <div className="text-muted/75 truncate">
                            {m.capabilitySource}
                            {c ? ` · inf:${tag(c.inference)} str:${tag(c.streaming)} tool:${tag(c.structuredToolCall)} ex:${tag(c.toolExecution)} mr:${tag(c.multiRoundToolCall)} arg:${tag(c.invalidArgRecovery)} ctx:${tag(c.contextRetention)} err:${tag(c.errorRecovery)}` : ''}
                            {v?.latencyBreakdown?.inferenceMs ? ` · ${v.latencyBreakdown.inferenceMs}ms` : ''}
                            {h ? ` · ${h.successCount}/${h.successCount + h.failureCount} ok` : ''}
                            {m.retired
                              ? ' · retired'
                              : m.quotaExhausted
                                ? ` · daily quota (${cooldownLabel})`
                                : m.cooldownRemainingSec > 0
                                  ? ` · cooldown ${cooldownLabel}`
                                  : ''}
                          </div>
                          {h?.quotaReason && (
                            <div className="text-[10px] text-warning/90 truncate">{h.quotaReason}</div>
                          )}
                        </div>
                        <span
                          className={`font-medium shrink-0 ${
                            m.quotaExhausted
                              ? 'text-warning'
                              : v && !v.stale && v.inferenceOk && v.toolCallOk
                                ? 'text-success'
                                : v && !v.inferenceOk
                                  ? 'text-error'
                                  : 'text-muted'
                          }`}
                        >
                          {statusText}
                        </span>
                      </div>
                    );
                  })}
              </div>
            )}
          </div>

          {!freeOnlyRouting && (
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-muted">Paid key required</span>
              <div className="border border-hairline rounded divide-y divide-hairline bg-canvas overflow-hidden">
                {paidPresets.map((preset) => {
                  const checked = !customId.trim() && selectedId === preset.id;
                  return (
                    <label
                      key={preset.id}
                      className={`px-4 py-2.5 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                        checked ? 'bg-raised' : 'hover:bg-raised/70'
                      }`}
                    >
                      <span className="flex items-center gap-3 min-w-0">
                        <input
                          type="radio"
                          name="model"
                          value={preset.id}
                          checked={checked}
                          onChange={() => {
                            setCustomId('');
                            setSelectedId(preset.id);
                            setSelectedMode(preset.mode);
                          }}
                          className="w-4 h-4 accent-agent-active shrink-0"
                        />
                        <span className="font-mono text-[13px] text-text truncate">
                          {preset.id}
                        </span>
                      </span>
                      {preset.mode === 'agent' && (
                        <span className="text-xs font-medium text-warning shrink-0">
                          Disables custom sub-agents
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="custom-model-id" className="text-xs font-medium text-text">
                Custom model ID
              </label>
              <div className="flex gap-1.5">
                <input
                  id="custom-model-id"
                  type="text"
                  value={customId}
                  onChange={(e) => setCustomId(e.target.value)}
                  placeholder="e.g. gemini-helium-exp"
                  className="min-w-0 flex-1 h-9 px-3 rounded bg-canvas border border-hairline font-mono text-xs text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                />
                {customId.trim() && (
                  <select
                    value={customMode}
                    onChange={(e) => setCustomMode(e.target.value === 'agent' ? 'agent' : 'model')}
                    aria-label="Custom engine mode"
                    className="h-9 px-2 rounded bg-canvas border border-hairline text-xs text-text focus:outline-none focus:border-focus-ring"
                  >
                    <option value="model">Model</option>
                    <option value="agent">Agent</option>
                  </select>
                )}
              </div>
              {error && <p className="text-xs text-error">{error}</p>}
            </div>

            {activeMode === 'model' && (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-text">Reasoning</span>
                <div
                  role="radiogroup"
                  aria-label="Reasoning level"
                  className="grid grid-cols-6 p-0.5 bg-canvas border border-hairline rounded h-9"
                >
                  {THINKING_OPTIONS.map((opt) => {
                    const active = thinkingLevel === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setThinkingLevel(opt.value)}
                        className={`rounded-[4px] text-[11px] font-medium transition-colors cursor-pointer ${
                          active ? 'bg-raised text-text' : 'text-muted hover:text-text'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-hairline flex items-center justify-between gap-4">
            <div className="flex flex-col">
              <span className="text-sm text-text">Appearance</span>
              <span className="text-xs text-muted">
                Code editor stays black in both themes
              </span>
            </div>
            <div
              role="radiogroup"
              aria-label="Appearance theme"
              className="inline-flex items-center p-0.5 bg-canvas border border-hairline rounded h-9 shrink-0"
            >
              <button
                type="button"
                onClick={() => onThemeChange('dark')}
                className={`h-full px-3 rounded-[4px] text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  theme === 'dark' ? 'bg-raised text-text' : 'text-muted hover:text-text'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                <span>Dark</span>
              </button>
              <button
                type="button"
                onClick={() => onThemeChange('light')}
                className={`h-full px-3 rounded-[4px] text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  theme === 'light' ? 'bg-raised text-text' : 'text-muted hover:text-text'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
                <span>Light</span>
              </button>
            </div>
          </div>

          <div className="pt-4 border-t border-hairline space-y-3">
            <div className="flex flex-col">
              <span className="text-sm text-text">Usage limits (AI Studio daily + Antigravity weekly)</span>
              <span className="text-xs text-muted">
                Tracks real API calls stored in IndexedDB. Enter your external Antigravity weekly usage offset to merge totals.
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono tabular-nums">
              <div className="p-3 rounded-md bg-canvas border border-hairline space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-text font-sans font-medium">AI Studio daily</span>
                  <span className="text-muted">
                    {usageSummary.aiStudioRequests}/{quotaConfig.aiStudioDailyRequests}
                  </span>
                </div>
                <div className="h-1.5 rounded bg-panel overflow-hidden">
                  <div
                    className="h-full bg-agent-active"
                    style={{
                      width: `${Math.min(100, (usageSummary.aiStudioRequests / Math.max(1, quotaConfig.aiStudioDailyRequests)) * 100)}%`,
                    }}
                  />
                </div>
                <div className="text-[11px] text-muted">
                  {formatTokenCount(usageSummary.aiStudioTokens)} / {formatTokenCount(quotaConfig.aiStudioDailyTokens)} tok
                </div>
              </div>
              <div className="p-3 rounded-md bg-canvas border border-hairline space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-text font-sans font-medium">Antigravity weekly</span>
                  <span className="text-muted">
                    {usageSummary.antigravityRequests}/{quotaConfig.antigravityWeeklyRequests}
                  </span>
                </div>
                <div className="h-1.5 rounded bg-panel overflow-hidden">
                  <div
                    className="h-full bg-warning"
                    style={{
                      width: `${Math.min(100, (usageSummary.antigravityRequests / Math.max(1, quotaConfig.antigravityWeeklyRequests)) * 100)}%`,
                    }}
                  />
                </div>
                <div className="text-[11px] text-muted">
                  {formatTokenCount(usageSummary.antigravityTokens)} / {formatTokenCount(quotaConfig.antigravityWeeklyTokens)} tok
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between text-xs font-mono tabular-nums px-1">
              <span className="text-muted">Merged total</span>
              <span className="text-text">
                {usageSummary.mergedRequests}/{usageSummary.mergedRequestLimit} req · {formatTokenCount(usageSummary.mergedTokens)} tok
              </span>
            </div>
            {onQuotaConfigChange && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                <label className="flex flex-col gap-1">
                  <span className="text-muted">Daily req cap</span>
                  <input
                    type="number"
                    min={10}
                    value={quotaConfig.aiStudioDailyRequests}
                    onChange={(e) =>
                      onQuotaConfigChange({
                        ...quotaConfig,
                        aiStudioDailyRequests: Math.max(10, Number(e.target.value) || 1000),
                      })
                    }
                    className="h-8 px-2 rounded-md bg-canvas border border-hairline font-mono text-text"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-muted">Weekly req cap</span>
                  <input
                    type="number"
                    min={10}
                    value={quotaConfig.antigravityWeeklyRequests}
                    onChange={(e) =>
                      onQuotaConfigChange({
                        ...quotaConfig,
                        antigravityWeeklyRequests: Math.max(10, Number(e.target.value) || 250),
                      })
                    }
                    className="h-8 px-2 rounded-md bg-canvas border border-hairline font-mono text-text"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-muted">AG ext req</span>
                  <input
                    type="number"
                    min={0}
                    value={quotaConfig.antigravityExternalRequests}
                    onChange={(e) =>
                      onQuotaConfigChange({
                        ...quotaConfig,
                        antigravityExternalRequests: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="h-8 px-2 rounded-md bg-canvas border border-hairline font-mono text-text"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-muted">AG ext tok</span>
                  <input
                    type="number"
                    min={0}
                    step={1000}
                    value={quotaConfig.antigravityExternalTokens}
                    onChange={(e) =>
                      onQuotaConfigChange({
                        ...quotaConfig,
                        antigravityExternalTokens: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="h-8 px-2 rounded-md bg-canvas border border-hairline font-mono text-text"
                  />
                </label>
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-hairline space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-col">
                <span className="text-sm text-text">Remote & PC sync</span>
                <span className="text-xs text-muted">
                  Share a pairing code to push or pull your workspace snapshot across devices
                </span>
              </div>
              {syncState.lastSyncedAt && (
                <span className="text-[11px] font-mono text-muted shrink-0">
                  {formatRelativeTime(syncState.lastSyncedAt)}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={syncCodeInput}
                onChange={(e) => setSyncCodeInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12))}
                placeholder="Sync code (e.g. A1B2C3D4)"
                className="flex-1 min-w-[150px] h-8 px-2.5 rounded-md bg-canvas border border-hairline font-mono text-xs text-text placeholder:text-muted focus:outline-none focus:border-focus-ring"
              />
              {onSyncCreate && (
                <button
                  type="button"
                  disabled={syncBusy}
                  onClick={async () => {
                    setSyncBusy(true);
                    try {
                      await onSyncCreate();
                    } finally {
                      setSyncBusy(false);
                    }
                  }}
                  className="h-8 px-2.5 rounded-md bg-raised border border-hairline text-xs font-medium text-text hover:border-muted disabled:opacity-50 cursor-pointer"
                >
                  New code
                </button>
              )}
              {onSyncPush && (
                <button
                  type="button"
                  disabled={syncBusy || syncCodeInput.length < 6}
                  onClick={async () => {
                    setSyncBusy(true);
                    try {
                      await onSyncPush(syncCodeInput);
                    } finally {
                      setSyncBusy(false);
                    }
                  }}
                  className="h-8 px-2.5 rounded-md bg-raised border border-hairline text-xs font-medium text-text hover:border-muted disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Upload className="w-3 h-3" />
                  <span>Push</span>
                </button>
              )}
              {onSyncPull && (
                <button
                  type="button"
                  disabled={syncBusy || syncCodeInput.length < 6}
                  onClick={async () => {
                    setSyncBusy(true);
                    try {
                      await onSyncPull(syncCodeInput);
                    } finally {
                      setSyncBusy(false);
                    }
                  }}
                  className="h-8 px-2.5 rounded-md bg-primary text-on-primary text-xs font-medium hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Pull</span>
                </button>
              )}
            </div>
          </div>

          <div className="pt-4 border-t border-hairline flex items-center justify-between gap-4">
            <div className="flex flex-col">
              <span className="text-sm text-text">Workspace backup</span>
              <span className="text-xs text-muted">
                Export or restore files, Shadow 5, personas, skills, diffs, and usage as JSON
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onExportBundle}
                className="h-8 px-2.5 rounded-md bg-raised border border-hairline text-text text-xs font-medium inline-flex items-center gap-1.5 hover:border-muted transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export</span>
              </button>
              <button
                type="button"
                onClick={onImportBundleClick}
                className="h-8 px-2.5 rounded-md bg-raised border border-hairline text-text text-xs font-medium inline-flex items-center gap-1.5 hover:border-muted transition-colors cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Import</span>
              </button>
            </div>
          </div>

          <div className="pt-4 border-t border-hairline flex items-center justify-between gap-4">
            <div className="flex flex-col">
              <span className="text-sm text-text">Installable web app</span>
              <span className="text-xs text-muted">
                Run IKECodespace as a standalone window
              </span>
            </div>
            <PWAInstallButton />
          </div>
        </div>

        <footer className="px-6 py-3.5 bg-canvas border-t border-hairline flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={handleReset}
            className="h-9 px-3 rounded text-xs font-medium text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
          >
            Reset to Helium
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded bg-raised border border-hairline text-text text-xs font-medium hover:bg-panel transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="h-9 px-4 rounded bg-primary text-on-primary text-sm font-medium hover:opacity-90 transition-opacity cursor-pointer"
            >
              Save model
            </button>
          </div>
        </footer>
      </form>
    </div>
  );
}
