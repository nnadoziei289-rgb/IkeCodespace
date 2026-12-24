import { X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { WorkspaceSkill, WorkspaceSubAgent } from '../types';

export type LaunchSpace = 'coding' | 'workspace';

interface NewRunModalProps {
  defaultSpace: LaunchSpace;
  subAgents: WorkspaceSubAgent[];
  skills: WorkspaceSkill[];
  modelId: string;
  onStartBlank: (space: LaunchSpace) => void;
  onStartRun: (space: LaunchSpace, prompt: string) => void;
  onClose: () => void;
}

export function NewRunModal({
  defaultSpace,
  subAgents,
  skills,
  modelId,
  onStartBlank,
  onStartRun,
  onClose,
}: NewRunModalProps) {
  const enabledAgents = subAgents.filter((a) => a.enabled);
  const enabledSkills = skills.filter((s) => s.enabled);

  const [space, setSpace] = useState<LaunchSpace>(defaultSpace);
  const [prompt, setPrompt] = useState('');
  const [targetAgentSlug, setTargetAgentSlug] = useState('auto');
  const [skillFocus, setSkillFocus] = useState('none');

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed) {
      onStartBlank(space);
      onClose();
      return;
    }

    const parts: string[] = [];
    if (targetAgentSlug !== 'auto') {
      const target = enabledAgents.find((a) => a.slug === targetAgentSlug);
      if (target) {
        parts.push(`Delegate to ${target.name} (${target.slug}).`);
      }
    }
    if (skillFocus !== 'none') {
      const skill = enabledSkills.find((s) => s.id === skillFocus);
      if (skill) {
        parts.push(`Apply skill "${skill.name}".`);
      }
    }
    parts.push(trimmed);
    onStartRun(space, parts.join('\n\n'));
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-canvas/80 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-run-title"
        style={{ boxShadow: 'var(--modal-shadow)' }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl bg-panel border border-hairline rounded-md flex flex-col overflow-hidden"
      >
        <header className="h-14 px-6 border-b border-hairline flex items-center justify-between gap-4">
          <h2 id="new-run-title" className="text-[17px] font-semibold text-text">
            New session
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-md inline-flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <form onSubmit={handleSubmit} className="p-6 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-4">
            <span className="text-xs font-medium text-text">Target space</span>
            <div
              role="radiogroup"
              aria-label="Target space"
              className="inline-flex items-center p-0.5 bg-canvas border border-hairline rounded-md h-9"
            >
              {([
                { id: 'coding', label: 'Vibecode' },
                { id: 'workspace', label: 'Workspace' },
              ] as const).map((opt) => {
                const active = space === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setSpace(opt.id)}
                    className={`h-full px-3 rounded-[4px] text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      active ? 'bg-raised text-text' : 'text-muted hover:text-text'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="new-run-prompt" className="text-xs font-medium text-text">
              Prompt
            </label>
            <textarea
              id="new-run-prompt"
              autoFocus
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                space === 'coding'
                  ? 'Describe the app, script, refactor, or bug fix...'
                  : 'Describe what to build, research, or compile into a report...'
              }
              className="p-3 rounded-md bg-canvas border border-hairline text-sm text-text placeholder:text-muted resize-y focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="new-run-agent" className="text-xs font-medium text-text">
                Agent
              </label>
              <select
                id="new-run-agent"
                value={targetAgentSlug}
                onChange={(e) => setTargetAgentSlug(e.target.value)}
                className="h-9 px-3 rounded-md bg-canvas border border-hairline text-sm text-text focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
              >
                <option value="auto">Coordinator (auto-delegate)</option>
                {enabledAgents.map((agent) => (
                  <option key={agent.id} value={agent.slug}>
                    {agent.name} ({agent.slug})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="new-run-skill" className="text-xs font-medium text-text">
                Skill focus
              </label>
              <select
                id="new-run-skill"
                value={skillFocus}
                onChange={(e) => setSkillFocus(e.target.value)}
                className="h-9 px-3 rounded-md bg-canvas border border-hairline text-sm text-text focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
              >
                <option value="none">All active skills ({enabledSkills.length})</option>
                {enabledSkills.map((skill) => (
                  <option key={skill.id} value={skill.id}>
                    {skill.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="text-xs font-mono text-muted">
            Model: {modelId}
          </div>

          <footer className="pt-4 border-t border-hairline flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                onStartBlank(space);
                onClose();
              }}
              className="h-9 px-3 rounded-md text-xs font-medium text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer whitespace-nowrap"
            >
              Blank {space === 'coding' ? 'Vibecode' : 'Workspace'} session
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-9 px-4 rounded-md bg-raised border border-hairline text-text text-xs font-medium hover:bg-canvas transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-9 px-4 rounded-md bg-primary text-on-primary text-sm font-medium hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap"
              >
                {prompt.trim() ? 'Start session' : 'Open chat'}
              </button>
            </div>
          </footer>
        </form>
      </section>
    </div>
  );
}
