import { Download, Moon, Sun, Upload, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { EngineMode, ModelConfig, ThinkingLevel } from '../types';
import { DEFAULT_MODEL_CONFIG, MODEL_PRESETS } from '../utils/workspace';
import { PWAInstallButton } from './PWAInstallButton';

interface ModelSettingsModalProps {
  config: ModelConfig;
  theme: 'light' | 'dark';
  onThemeChange: (next: 'light' | 'dark') => void;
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
  onThemeChange,
  onExportBundle,
  onImportBundleClick,
  onSave,
  onClose,
}: ModelSettingsModalProps) {
  const [selectedId, setSelectedId] = useState(config.id);
  const [selectedMode, setSelectedMode] = useState<EngineMode>(config.mode);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>(config.thinkingLevel);
  const [customId, setCustomId] = useState(
    MODEL_PRESETS.some((p) => p.id === config.id) ? '' : config.id,
  );
  const [customMode, setCustomMode] = useState<EngineMode>(config.mode);
  const [error, setError] = useState<string | null>(null);

  const freePresets = MODEL_PRESETS.filter((p) => p.tier === 'free');
  const paidPresets = MODEL_PRESETS.filter((p) => p.tier === 'paid');

  const handleApply = (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedCustom = customId.trim();
    if (trimmedCustom) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,78}$/.test(trimmedCustom)) {
        setError('Use a valid model or agent ID (letters, numbers, hyphens, dots).');
        return;
      }
      onSave({
        id: trimmedCustom,
        label: trimmedCustom,
        mode: customMode,
        thinkingLevel,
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
    });
    onClose();
  };

  const handleReset = () => {
    setSelectedId(DEFAULT_MODEL_CONFIG.id);
    setSelectedMode(DEFAULT_MODEL_CONFIG.mode);
    setThinkingLevel(DEFAULT_MODEL_CONFIG.thinkingLevel);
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
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted">Free</span>
            <div className="border border-hairline rounded divide-y divide-hairline bg-canvas overflow-hidden">
              {freePresets.map((preset) => {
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
                    <span className="text-xs font-medium text-muted shrink-0">
                      {preset.id === 'gemini-helium' ? 'Default' : 'Fast'}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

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

          <div className="pt-4 border-t border-hairline flex items-center justify-between gap-4">
            <div className="flex flex-col">
              <span className="text-sm text-text">Workspace backup</span>
              <span className="text-xs text-muted">
                Export or restore files, agents, skills, and runs as JSON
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
