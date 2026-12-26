import { Check, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PersonaPreset, ThinkingLevel } from '../types';
import { formatCount } from '../utils/workspace';

interface PersonasPanelProps {
  personas: PersonaPreset[];
  onCreatePersona: (persona: PersonaPreset) => void;
  onUpdatePersona: (id: string, patch: Partial<PersonaPreset>) => void;
  onDeletePersona: (id: string) => void;
  onResetDefaults: () => void;
}

const THINKING_OPTIONS: ThinkingLevel[] = ['auto', 'minimal', 'low', 'medium', 'high', 'xhigh'];

export function PersonasPanel({
  personas,
  onCreatePersona,
  onUpdatePersona,
  onDeletePersona,
  onResetDefaults,
}: PersonasPanelProps) {
  const [selectedId, setSelectedId] = useState<string | null>(personas[0]?.id ?? null);
  const active = personas.find((p) => p.id === selectedId) ?? personas[0] ?? null;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [temperature, setTemperature] = useState(0.2);
  const [maxOutputTokens, setMaxOutputTokens] = useState(4096);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>('medium');
  const [savedFlash, setSavedFlash] = useState(false);

  useEffect(() => {
    if (!active) return;
    setName(active.name);
    setDescription(active.description);
    setInstructions(active.instructions);
    setTemperature(active.temperature);
    setMaxOutputTokens(active.maxOutputTokens);
    setThinkingLevel(active.thinkingLevel);
    setSavedFlash(false);
  }, [active?.id]);

  const handleNew = () => {
    const id = `persona-${Date.now()}`;
    onCreatePersona({
      id,
      name: 'New Persona',
      description: 'Focused coding persona with balanced token budget.',
      instructions: 'Be direct, concise, and technically precise.',
      temperature: 0.2,
      maxOutputTokens: 4096,
      thinkingLevel: 'medium',
      updatedAt: new Date().toISOString(),
    });
    setSelectedId(id);
  };

  const handleSave = () => {
    if (!active) return;
    onUpdatePersona(active.id, {
      name: name.trim() || 'Untitled Persona',
      description: description.trim(),
      instructions: instructions.trim(),
      temperature: Math.max(0, Math.min(2, Number(temperature) || 0)),
      maxOutputTokens: Math.max(256, Math.min(65_536, Math.round(Number(maxOutputTokens) || 8192))),
      thinkingLevel,
      updatedAt: new Date().toISOString(),
    });
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 1400);
  };

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden bg-canvas">
      <aside className="w-full md:w-[280px] shrink-0 flex flex-col bg-panel md:border-r border-hairline">
        <div className="p-4 border-b border-hairline flex items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-medium text-text">Personas</h2>
            <p className="font-mono text-[11px] text-muted mt-0.5 tabular-nums">
              {personas.length} saved
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onResetDefaults}
              title="Reset default personas"
              className="w-8 h-8 rounded-md bg-raised border border-hairline text-muted hover:text-text inline-flex items-center justify-center cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleNew}
              className="h-8 px-2.5 rounded-md bg-primary text-on-primary text-xs font-medium inline-flex items-center gap-1 hover:opacity-90 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New</span>
            </button>
          </div>
        </div>
        <ul className="flex-1 overflow-y-auto p-2 space-y-1">
          {personas.map((persona) => {
            const selected = active?.id === persona.id;
            return (
              <li key={persona.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(persona.id)}
                  className={`w-full text-left px-3 py-2.5 rounded-md transition-colors cursor-pointer ${
                    selected ? 'bg-raised text-text' : 'text-muted hover:text-text hover:bg-raised/60'
                  }`}
                >
                  <div className="text-xs font-medium text-text truncate">{persona.name}</div>
                  <div className="font-mono text-[11px] text-muted mt-0.5 tabular-nums">
                    T {persona.temperature.toFixed(2)} | {formatCount(persona.maxOutputTokens)} tok | {persona.thinkingLevel}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      <section className="flex-1 min-w-0 overflow-y-auto p-6">
        {!active ? (
          <p className="text-xs text-muted">Select or create a persona preset.</p>
        ) : (
          <div className="max-w-2xl space-y-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-text">{active.name}</h2>
                <p className="text-xs text-muted mt-0.5">
                  On Gemini Helium and Gemini 4, temperature is mapped into style guidance while token and reasoning limits are applied directly.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!active.builtIn && (
                  <button
                    type="button"
                    onClick={() => {
                      onDeletePersona(active.id);
                      setSelectedId(personas.find((p) => p.id !== active.id)?.id ?? null);
                    }}
                    className="h-8 px-2.5 rounded-md bg-raised border border-hairline text-xs text-error hover:border-error/60 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSave}
                  className="h-8 px-3 rounded-md bg-primary text-on-primary text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer"
                >
                  {savedFlash && <Check className="w-3.5 h-3.5" />}
                  <span>{savedFlash ? 'Saved' : 'Save persona'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="font-medium text-text">Name</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="h-9 px-3 rounded-md bg-panel border border-hairline text-text focus:outline-none focus:border-focus-ring"
                />
              </label>
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="font-medium text-text">Description</span>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="h-9 px-3 rounded-md bg-panel border border-hairline text-text focus:outline-none focus:border-focus-ring"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="font-medium text-text">Temperature ({temperature})</span>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={temperature}
                  onChange={(e) => setTemperature(Number(e.target.value))}
                  className="accent-agent-active mt-2"
                />
              </label>
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="font-medium text-text">Max output tokens</span>
                <input
                  type="number"
                  min={256}
                  max={65536}
                  step={256}
                  value={maxOutputTokens}
                  onChange={(e) => setMaxOutputTokens(Number(e.target.value))}
                  className="h-9 px-3 rounded-md bg-panel border border-hairline font-mono text-text focus:outline-none focus:border-focus-ring"
                />
              </label>
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="font-medium text-text">Reasoning level</span>
                <select
                  value={thinkingLevel}
                  onChange={(e) => setThinkingLevel(e.target.value as ThinkingLevel)}
                  className="h-9 px-3 rounded-md bg-panel border border-hairline text-text focus:outline-none focus:border-focus-ring"
                >
                  {THINKING_OPTIONS.map((level) => (
                    <option key={level} value={level}>
                      {level}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-text">System instructions</span>
              <textarea
                rows={8}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                className="p-3 rounded-md bg-panel border border-hairline font-mono text-xs text-text leading-relaxed focus:outline-none focus:border-focus-ring"
              />
            </label>
          </div>
        )}
      </section>
    </div>
  );
}
