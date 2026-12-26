import { ChevronRight, Download, Moon, RefreshCw, Sun, Upload, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type {
  BackendAvailability,
  DiscoveredModel,
  EngineMode,
  ModelCapabilityEntry,
  ModelConfig,
  ModelDiscoveryResponse,
  ModelRoutingStatusResponse,
  ThinkingLevel,
  UsageQuotaConfig,
  UsageRecord,
} from '../types';
import {
  classifyModelIdentity,
  computeUsageSummary,
  DEFAULT_MODEL_CONFIG,
  DEFAULT_QUOTA_CONFIG,
  formatCount,
  formatTokenCount,
  MODEL_PRESETS,
  ORCHESTRATION_MODEL_ORDER,
} from '../utils/workspace';
import { apiFetch } from '../utils/apiFetch';
import { PWAInstallButton } from './PWAInstallButton';

interface ModelSettingsModalProps {
  config: ModelConfig;
  theme: 'light' | 'dark';
  usageRecords?: UsageRecord[];
  quotaConfig?: UsageQuotaConfig;
  onThemeChange: (next: 'light' | 'dark') => void;
  onQuotaConfigChange?: (next: UsageQuotaConfig) => void;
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
  onThemeChange,
  onQuotaConfigChange,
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
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch('/api/models/routing-status')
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
      const resp = await apiFetch('/api/models/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!resp.ok) throw new Error(`Verification failed (HTTP ${resp.status}).`);
      const statusResp = await apiFetch('/api/models/routing-status');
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
      const resp = await apiFetch(`/api/models/discover${refresh ? '?refresh=1' : ''}`);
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

  const activeId = customId.trim() || selectedId;
  const activeIdentity = classifyModelIdentity(activeId);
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
          <div className="min-w-0">
            <h2 className="text-[16px] font-semibold text-text">Model & workspace settings</h2>
            <p className="text-[11px] font-mono text-muted truncate">
              Active: {activeId} ({activeIdentity.label})
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded inline-flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto divide-y divide-hairline">
          {/* Submenu 1: Primary Orchestrator & Model Selection (Open by default) */}
          <details open className="group">
            <summary className="px-6 py-3.5 flex items-center justify-between gap-3 cursor-pointer select-none list-none hover:bg-raised/40 transition-colors">
              <div className="flex items-center gap-2 min-w-0">
                <ChevronRight className="w-4 h-4 text-muted transition-transform group-open:rotate-90 shrink-0" />
                <span className="text-sm font-medium text-text">Orchestrator & models</span>
              </div>
              <div className="flex items-center gap-2.5 text-[11px] font-mono shrink-0">
                <span className={isPresetConnected('google') ? 'text-success' : 'text-muted'}>
                  Gemini {isPresetConnected('google') ? 'Ready' : 'Unset'}
                </span>
                <span className={isPresetConnected('openrouter') ? 'text-success' : 'text-muted'}>
                  OR {isPresetConnected('openrouter') ? 'Ready' : 'Unset'}
                </span>
                <span className={isPresetConnected('openai_compat') ? 'text-success' : 'text-muted'}>
                  Local {isPresetConnected('openai_compat') ? 'Ready' : 'Unset'}
                </span>
              </div>
            </summary>

            <div className="px-6 pb-5 pt-1 space-y-4">
              {activeIdentity.isBlockedHere && (
                <p className="text-xs text-warning">{activeIdentity.note}</p>
              )}

              <div className="border border-hairline rounded divide-y divide-hairline bg-canvas overflow-hidden max-h-60 overflow-y-auto">
                {freePresets.map((preset) => {
                  const checked = !customId.trim() && selectedId === preset.id;
                  const connected = isPresetConnected(preset.provider);
                  const providerBadge =
                    preset.provider === 'google'
                      ? preset.id === DEFAULT_MODEL_CONFIG.id
                        ? 'Default | Ready'
                        : 'Gemini | Ready'
                      : preset.provider === 'openrouter'
                        ? connected
                          ? 'OpenRouter | Ready'
                          : `Set ${preset.requiresEnv}`
                        : connected
                          ? `Local${availability?.openaiCompatModel ? ` (${availability.openaiCompatModel})` : ''}`
                          : `Set ${preset.requiresEnv}`;
                  return (
                    <label
                      key={preset.id}
                      className={`px-3.5 py-2 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                        checked ? 'bg-raised' : 'hover:bg-raised/70'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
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
                          className="w-3.5 h-3.5 accent-agent-active shrink-0"
                        />
                        <span className="min-w-0">
                          <span className="block font-mono text-xs text-text truncate">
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                      placeholder="e.g. gemini-4-hydrogen"
                      className="min-w-0 flex-1 h-8 px-2.5 rounded bg-canvas border border-hairline font-mono text-xs text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                    />
                    {customId.trim() && (
                      <select
                        value={customMode}
                        onChange={(e) => setCustomMode(e.target.value === 'agent' ? 'agent' : 'model')}
                        aria-label="Custom engine mode"
                        className="h-8 px-2 rounded bg-canvas border border-hairline text-xs text-text focus:outline-none focus:border-focus-ring"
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
                    <span className="text-xs font-medium text-text">Reasoning budget</span>
                    <div
                      role="radiogroup"
                      aria-label="Reasoning level"
                      className="grid grid-cols-6 p-0.5 bg-canvas border border-hairline rounded h-8"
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

              <details className="rounded border border-hairline bg-canvas">
                <summary className="px-3 py-2 text-xs font-medium text-text cursor-pointer select-none flex items-center justify-between">
                  <span>Routing hierarchy & tier filters</span>
                  <span className="text-[11px] font-mono text-muted">
                    {autoRouteEnabled ? 'Auto' : 'Manual'} | {freeOnlyRouting ? 'Free tier' : 'All tiers'}
                  </span>
                </summary>
                <div className="px-3 pb-3 pt-2 border-t border-hairline space-y-2.5 text-xs">
                  <div className="text-[11px] text-muted leading-relaxed">
                    Default: <span className="font-mono text-text">gemini-4-hydrogen</span> handles matching tasks; complex tasks escalate to <span className="font-mono text-text">gemini-helium</span> then ordered fallbacks ({ORCHESTRATION_MODEL_ORDER.slice(2, 5).join(', ')}).
                  </div>
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <span className="text-text">Auto-routing & complexity escalation</span>
                    <input
                      type="checkbox"
                      checked={autoRouteEnabled}
                      onChange={(e) => setAutoRouteEnabled(e.target.checked)}
                      aria-label="Enable auto-routing"
                      className="w-4 h-4 accent-agent-active cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <span className="text-text">Free & default orchestrator models only</span>
                    <input
                      type="checkbox"
                      checked={freeOnlyRouting}
                      onChange={(e) => setFreeOnlyRouting(e.target.checked)}
                      aria-label="Free and open-source models only"
                      className="w-4 h-4 accent-agent-active cursor-pointer"
                    />
                  </label>
                  {!freeOnlyRouting && (
                    <div className="pt-2 border-t border-hairline space-y-1">
                      <span className="text-[11px] text-muted">Paid escalation models</span>
                      <div className="border border-hairline rounded divide-y divide-hairline bg-panel">
                        {paidPresets.map((preset) => {
                          const checked = !customId.trim() && selectedId === preset.id;
                          return (
                            <label
                              key={preset.id}
                              className="px-3 py-1.5 flex items-center justify-between gap-2 cursor-pointer hover:bg-raised/70"
                            >
                              <span className="flex items-center gap-2 min-w-0">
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
                                  className="w-3.5 h-3.5 accent-agent-active"
                                />
                                <span className="font-mono text-xs text-text truncate">{preset.id}</span>
                              </span>
                              <span className="text-[11px] text-muted shrink-0">
                                {preset.mode === 'agent' ? 'Agent' : 'Paid'}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </details>
            </div>
          </details>

          {/* Submenu 2: Token Usage Bank (AI Studio + Antigravity + Gemini App) */}
          <details className="group">
            <summary className="px-6 py-3.5 flex items-center justify-between gap-3 cursor-pointer select-none list-none hover:bg-raised/40 transition-colors">
              <div className="flex items-center gap-2 min-w-0">
                <ChevronRight className="w-4 h-4 text-muted transition-transform group-open:rotate-90 shrink-0" />
                <span className="text-sm font-medium text-text">Token usage bank</span>
              </div>
              <span className="text-[11px] font-mono tabular-nums text-muted shrink-0">
                {formatCount(usageSummary.mergedRequests)}/{formatCount(usageSummary.mergedRequestLimit)} req | {formatTokenCount(usageSummary.mergedTokens)} tok
              </span>
            </summary>

            <div className="px-6 pb-5 pt-1 space-y-3">
              <p className="text-xs text-muted">
                Tracks AI Studio daily, Antigravity weekly, and Gemini App daily token quotas together.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs font-mono tabular-nums">
                <div className="p-2.5 rounded bg-canvas border border-hairline space-y-1.5">
                  <div className="flex justify-between gap-1">
                    <span className="text-text font-sans font-medium truncate">AI Studio</span>
                    <span className="text-muted">
                      {formatCount(usageSummary.aiStudioRequests)}/{formatCount(quotaConfig.aiStudioDailyRequests)}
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
                    {formatTokenCount(usageSummary.aiStudioTokens)} / {formatTokenCount(quotaConfig.aiStudioDailyTokens)}
                  </div>
                </div>

                <div className="p-2.5 rounded bg-canvas border border-hairline space-y-1.5">
                  <div className="flex justify-between gap-1">
                    <span className="text-text font-sans font-medium truncate">Antigravity</span>
                    <span className="text-muted">
                      {formatCount(usageSummary.antigravityRequests)}/{formatCount(quotaConfig.antigravityWeeklyRequests)}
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
                    {formatTokenCount(usageSummary.antigravityTokens)} / {formatTokenCount(quotaConfig.antigravityWeeklyTokens)}
                  </div>
                </div>

                <div className="p-2.5 rounded bg-canvas border border-hairline space-y-1.5">
                  <div className="flex justify-between gap-1">
                    <span className="text-text font-sans font-medium truncate">Gemini App</span>
                    <span className="text-muted">
                      {formatCount(usageSummary.geminiAppRequests)}/{formatCount(quotaConfig.geminiAppDailyRequests)}
                    </span>
                  </div>
                  <div className="h-1.5 rounded bg-panel overflow-hidden">
                    <div
                      className="h-full bg-success"
                      style={{
                        width: `${Math.min(100, (usageSummary.geminiAppRequests / Math.max(1, quotaConfig.geminiAppDailyRequests)) * 100)}%`,
                      }}
                    />
                  </div>
                  <div className="text-[11px] text-muted">
                    {formatTokenCount(usageSummary.geminiAppTokens)} / {formatTokenCount(quotaConfig.geminiAppDailyTokens)}
                  </div>
                </div>
              </div>

              {onQuotaConfigChange && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                  <label className="flex flex-col gap-1">
                    <span className="text-muted">AI Studio cap</span>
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
                      className="h-8 px-2 rounded bg-canvas border border-hairline font-mono text-text"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-muted">Antigravity cap</span>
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
                      className="h-8 px-2 rounded bg-canvas border border-hairline font-mono text-text"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-muted">Gemini App cap</span>
                    <input
                      type="number"
                      min={10}
                      value={quotaConfig.geminiAppDailyRequests}
                      onChange={(e) =>
                        onQuotaConfigChange({
                          ...quotaConfig,
                          geminiAppDailyRequests: Math.max(10, Number(e.target.value) || 500),
                        })
                      }
                      className="h-8 px-2 rounded bg-canvas border border-hairline font-mono text-text"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-muted">Gemini App ext tok</span>
                    <input
                      type="number"
                      min={0}
                      step={1000}
                      value={quotaConfig.geminiAppExternalTokens}
                      onChange={(e) =>
                        onQuotaConfigChange({
                          ...quotaConfig,
                          geminiAppExternalTokens: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="h-8 px-2 rounded bg-canvas border border-hairline font-mono text-text"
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
                      className="h-8 px-2 rounded bg-canvas border border-hairline font-mono text-text"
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
                      className="h-8 px-2 rounded bg-canvas border border-hairline font-mono text-text"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-muted">Gemini App ext req</span>
                    <input
                      type="number"
                      min={0}
                      value={quotaConfig.geminiAppExternalRequests}
                      onChange={(e) =>
                        onQuotaConfigChange({
                          ...quotaConfig,
                          geminiAppExternalRequests: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="h-8 px-2 rounded bg-canvas border border-hairline font-mono text-text"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-muted">Gemini App tok cap</span>
                    <input
                      type="number"
                      min={1000}
                      step={50000}
                      value={quotaConfig.geminiAppDailyTokens}
                      onChange={(e) =>
                        onQuotaConfigChange({
                          ...quotaConfig,
                          geminiAppDailyTokens: Math.max(1000, Number(e.target.value) || 1_500_000),
                        })
                      }
                      className="h-8 px-2 rounded bg-canvas border border-hairline font-mono text-text"
                    />
                  </label>
                </div>
              )}
            </div>
          </details>

          {/* Submenu 3: Discovery & Verification */}
          <details className="group">
            <summary className="px-6 py-3.5 flex items-center justify-between gap-3 cursor-pointer select-none list-none hover:bg-raised/40 transition-colors">
              <div className="flex items-center gap-2 min-w-0">
                <ChevronRight className="w-4 h-4 text-muted transition-transform group-open:rotate-90 shrink-0" />
                <span className="text-sm font-medium text-text">Discovery & verification</span>
              </div>
              <span className="text-[11px] font-mono tabular-nums text-muted shrink-0">
                {formatCount(routingModels.filter((m) => m.available).length)} ready
              </span>
            </summary>

            <div className="px-6 pb-5 pt-1 space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={discoverBusy}
                  onClick={() => handleDiscoverModels(Boolean(discoveredAt))}
                  className="h-8 px-3 rounded bg-raised border border-hairline text-xs font-medium text-text hover:border-muted disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${discoverBusy ? 'animate-spin' : ''}`} />
                  <span>{discoverBusy ? 'Scanning...' : discoveredAt ? 'Refresh live catalog' : 'Discover free models'}</span>
                </button>
                <button
                  type="button"
                  disabled={verifyBusy}
                  onClick={handleVerifyModels}
                  className="h-8 px-3 rounded bg-raised border border-hairline text-xs font-medium text-text hover:border-muted disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${verifyBusy ? 'animate-spin' : ''}`} />
                  <span>{verifyBusy ? 'Verifying...' : 'Verify active models'}</span>
                </button>
              </div>

              {discoverError && <p className="text-xs text-error">{discoverError}</p>}
              {verifyError && <p className="text-xs text-error">{verifyError}</p>}
              {discoverWarnings.map((w, idx) => (
                <p key={idx} className="text-[11px] text-warning">{w}</p>
              ))}

              {discoveredAt && (discoveredOpenRouter.length > 0 || discoveredCompat.length > 0) && (
                <div className="border border-hairline rounded divide-y divide-hairline max-h-40 overflow-y-auto bg-canvas">
                  {discoveredCompat.map((m) => (
                    <button
                      key={`compat-${m.id}`}
                      type="button"
                      onClick={() => {
                        setCustomId('');
                        setSelectedId('local-openai-compat');
                        setSelectedMode('model');
                      }}
                      className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left text-xs hover:bg-raised/70 cursor-pointer"
                    >
                      <span className="font-mono text-text truncate">{m.id}</span>
                      <span className="text-[11px] text-success shrink-0">Local</span>
                    </button>
                  ))}
                  {discoveredOpenRouter.map((m) => (
                    <button
                      key={`or-${m.id}`}
                      type="button"
                      onClick={() => {
                        setCustomId(m.id);
                        setCustomMode('model');
                      }}
                      className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left text-xs hover:bg-raised/70 cursor-pointer"
                    >
                      <span className="font-mono text-text truncate">{m.id}</span>
                      <span className="text-[11px] text-muted font-mono tabular-nums shrink-0">
                        {m.contextLength > 0 ? formatTokenCount(m.contextLength) : 'OpenRouter'}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {routingModels.length > 0 && (
                <div className="border border-hairline rounded divide-y divide-hairline max-h-44 overflow-y-auto bg-canvas">
                  {routingModels
                    .filter((m) => m.available || m.verification)
                    .map((m) => {
                      const v = m.verification;
                      const h = m.health;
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
                          : 'Untested';
                      return (
                        <div
                          key={`rt-${m.id}`}
                          className="px-3 py-2 flex items-center justify-between gap-2 text-[11px] tabular-nums"
                        >
                          <div className="min-w-0">
                            <div className="font-mono text-text truncate">{m.id}</div>
                            <div className="text-muted flex flex-wrap items-center gap-2">
                              <span>{m.capabilitySource}</span>
                              {v?.latencyBreakdown?.inferenceMs && (
                                <span className="font-mono">{formatCount(v.latencyBreakdown.inferenceMs)}ms</span>
                              )}
                              {h && (
                                <span className="font-mono">
                                  {formatCount(h.successCount)}/{formatCount(h.successCount + h.failureCount)} ok
                                </span>
                              )}
                              {m.retired && <span className="text-error">retired</span>}
                            </div>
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
          </details>

          {/* Submenu 4: Appearance, Backup & PWA */}
          <details className="group">
            <summary className="px-6 py-3.5 flex items-center justify-between gap-3 cursor-pointer select-none list-none hover:bg-raised/40 transition-colors">
              <div className="flex items-center gap-2 min-w-0">
                <ChevronRight className="w-4 h-4 text-muted transition-transform group-open:rotate-90 shrink-0" />
                <span className="text-sm font-medium text-text">Appearance & backup</span>
              </div>
              <span className="text-[11px] text-muted shrink-0 capitalize">{theme}</span>
            </summary>

            <div className="px-6 pb-5 pt-1 space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div className="flex flex-col">
                  <span className="text-xs font-medium text-text">Appearance</span>
                  <span className="text-[11px] text-muted">
                    Code editor stays dark in both themes
                  </span>
                </div>
                <div
                  role="radiogroup"
                  aria-label="Appearance theme"
                  className="inline-flex items-center p-0.5 bg-canvas border border-hairline rounded h-8 shrink-0"
                >
                  <button
                    type="button"
                    onClick={() => onThemeChange('dark')}
                    className={`h-full px-2.5 rounded-[4px] text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                      theme === 'dark' ? 'bg-raised text-text' : 'text-muted hover:text-text'
                    }`}
                  >
                    <Moon className="w-3.5 h-3.5" />
                    <span>Dark</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onThemeChange('light')}
                    className={`h-full px-2.5 rounded-[4px] text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                      theme === 'light' ? 'bg-raised text-text' : 'text-muted hover:text-text'
                    }`}
                  >
                    <Sun className="w-3.5 h-3.5" />
                    <span>Light</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 pt-3 border-t border-hairline">
                <div className="flex flex-col">
                  <span className="text-xs font-medium text-text">Workspace backup (JSON)</span>
                  <span className="text-[11px] text-muted">
                    Export or restore files, agents, personas, skills, diffs, and usage
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={onExportBundle}
                    className="h-8 px-2.5 rounded bg-raised border border-hairline text-text text-xs font-medium inline-flex items-center gap-1.5 hover:border-muted transition-colors cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export</span>
                  </button>
                  <button
                    type="button"
                    onClick={onImportBundleClick}
                    className="h-8 px-2.5 rounded bg-raised border border-hairline text-text text-xs font-medium inline-flex items-center gap-1.5 hover:border-muted transition-colors cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Import</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 pt-3 border-t border-hairline">
                <div className="flex flex-col">
                  <span className="text-xs font-medium text-text">Installable web app</span>
                  <span className="text-[11px] text-muted">Run IKECodespace as a standalone window</span>
                </div>
                <PWAInstallButton />
              </div>
            </div>
          </details>
        </div>

        <footer className="px-6 py-3.5 bg-canvas border-t border-hairline flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={handleReset}
            className="h-9 px-3 rounded text-xs font-medium text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
          >
            Reset to Hydrogen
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
