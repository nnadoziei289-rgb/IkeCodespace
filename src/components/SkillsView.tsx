import {
  ArrowLeft,
  Check,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type { WorkspaceSkill } from '../types';
import { estimateTokens, formatRelativeTime } from '../utils/workspace';

interface SkillsViewProps {
  skills: WorkspaceSkill[];
  onCreateSkill: (skill: WorkspaceSkill) => void;
  onUpdateSkill: (id: string, patch: Partial<WorkspaceSkill>) => void;
  onDeleteSkill: (id: string) => void;
}

export function SkillsView({
  skills,
  onCreateSkill,
  onUpdateSkill,
  onDeleteSkill,
}: SkillsViewProps) {
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(skills[0]?.id ?? null);
  const [mobileShowEditor, setMobileShowEditor] = useState(false);

  const [draftName, setDraftName] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftTriggers, setDraftTriggers] = useState('');
  const [draftInstructions, setDraftInstructions] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.instructions.toLowerCase().includes(q),
    );
  }, [skills, query]);

  const activeSkill = useMemo(() => {
    if (!selectedId) return filtered[0] ?? null;
    return skills.find((s) => s.id === selectedId) ?? filtered[0] ?? null;
  }, [skills, filtered, selectedId]);

  useEffect(() => {
    if (!activeSkill) return;
    setDraftName(activeSkill.name);
    setDraftDesc(activeSkill.description);
    setDraftTriggers(activeSkill.triggers.join(', '));
    setDraftInstructions(activeSkill.instructions);
    setSavedNotice(false);
  }, [activeSkill?.id]);

  const handleNewSkill = () => {
    const id = `skill-${Date.now()}`;
    const skill: WorkspaceSkill = {
      id,
      name: 'New Custom Skill',
      description: 'Reusable instructions injected into agents when enabled.',
      triggers: [],
      instructions:
        'Describe how agents should approach tasks when this skill is enabled:\n- Be concise and verify files before editing.\n- Follow the project conventions.',
      enabled: true,
      builtIn: false,
      updatedAt: new Date().toISOString(),
    };
    onCreateSkill(skill);
    setSelectedId(id);
    setMobileShowEditor(true);
  };

  const handleSave = () => {
    if (!activeSkill) return;
    const triggers = draftTriggers
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    onUpdateSkill(activeSkill.id, {
      name: draftName.trim() || 'Untitled Skill',
      description: draftDesc.trim(),
      triggers,
      instructions: draftInstructions,
      updatedAt: new Date().toISOString(),
    });
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 1800);
  };

  const handleImportMd = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    const titleMatch = text.match(/^#\s+(.+)$/m);
    const id = `skill-${Date.now()}`;
    const name = titleMatch ? titleMatch[1].trim() : file.name.replace(/\.md$/i, '');
    const skill: WorkspaceSkill = {
      id,
      name: name.slice(0, 80),
      description: `Imported from ${file.name}`,
      triggers: [],
      instructions: text.trim(),
      enabled: true,
      builtIn: false,
      updatedAt: new Date().toISOString(),
    };
    onCreateSkill(skill);
    setSelectedId(id);
    setMobileShowEditor(true);
  };

  const enabledCount = skills.filter((s) => s.enabled).length;

  return (
    <main className="flex flex-1 min-h-0 overflow-hidden bg-canvas">
      <aside
        className={`${
          mobileShowEditor ? 'hidden' : 'flex'
        } md:flex w-full md:w-[300px] shrink-0 flex-col bg-panel md:border-r border-hairline`}
      >
        <div className="p-4 border-b border-hairline space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h1 className="text-[15px] font-medium text-text">Skills</h1>
              <p className="font-mono text-[11px] tabular-nums text-muted mt-0.5">
                {enabledCount}/{skills.length} active | SKILL.md on demand
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <input
                ref={importInputRef}
                type="file"
                accept=".md,.txt"
                onChange={handleImportMd}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                title="Import Markdown skill"
                className="w-8 h-8 inline-flex items-center justify-center text-muted hover:text-text bg-raised border border-hairline rounded transition-colors cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleNewSkill}
                className="h-8 px-3 inline-flex items-center gap-1 text-xs font-medium bg-primary text-on-primary rounded hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New skill</span>
              </button>
            </div>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search skills..."
              className="w-full h-9 pl-8 pr-3 text-xs rounded border border-hairline bg-canvas text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
            />
          </div>
        </div>

        <ul className="flex-1 overflow-y-auto p-2 flex flex-col gap-1">
          {filtered.length === 0 ? (
            <li className="p-6 text-center text-xs text-muted">
              No skills match your search.
            </li>
          ) : (
            filtered.map((skill) => {
              const isSelected = activeSkill?.id === skill.id;
              return (
                <li
                  key={skill.id}
                  onClick={() => {
                    setSelectedId(skill.id);
                    setMobileShowEditor(true);
                  }}
                  className={`px-3 py-2.5 rounded flex items-start justify-between gap-2.5 cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-raised text-text'
                      : 'text-muted hover:text-text hover:bg-raised/60'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-text truncate">
                      {skill.name}
                    </div>
                    <div className="font-mono text-[11px] text-muted mt-0.5 truncate tabular-nums">
                      {skill.enabled ? 'Catalog' : 'Off'} | ~{estimateTokens(skill.instructions)} tok | {formatRelativeTime(skill.updatedAt)}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={skill.enabled}
                    aria-label={`Toggle ${skill.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateSkill(skill.id, {
                        enabled: !skill.enabled,
                        updatedAt: new Date().toISOString(),
                      });
                    }}
                    className={`mt-0.5 relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                      skill.enabled ? 'bg-agent-active' : 'bg-hairline'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                        skill.enabled ? 'translate-x-4' : 'translate-x-0'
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
        {!activeSkill ? (
          <div className="flex-1 flex items-center justify-center p-10 text-xs text-muted">
            Select or create a skill to edit its workflow instructions.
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
                  <span>All skills</span>
                </button>
                <h2 className="text-[22px] leading-7 font-semibold tracking-tight text-text truncate">
                  {activeSkill.name}
                </h2>
                <p className="text-sm text-muted">
                  Reusable workflow instructions injected into agents when enabled.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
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
                    <span>Save skill</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDeleteSkill(activeSkill.id);
                    setMobileShowEditor(false);
                  }}
                  title="Delete skill"
                  className="w-9 h-9 rounded inline-flex items-center justify-center text-muted hover:text-error hover:bg-raised transition-colors cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="skill-name-input" className="text-xs font-medium text-text">
                  Skill name
                </label>
                <input
                  id="skill-name-input"
                  type="text"
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  className="h-9 px-3 rounded bg-panel border border-hairline text-sm text-text focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="skill-triggers-input" className="text-xs font-medium text-text">
                  Keywords (comma separated)
                </label>
                <input
                  id="skill-triggers-input"
                  type="text"
                  value={draftTriggers}
                  onChange={(e) => setDraftTriggers(e.target.value)}
                  placeholder="react, css, layout"
                  className="h-9 px-3 rounded bg-panel border border-hairline font-mono text-xs text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="skill-desc-input" className="text-xs font-medium text-text">
                Short description
              </label>
              <input
                id="skill-desc-input"
                type="text"
                value={draftDesc}
                onChange={(e) => setDraftDesc(e.target.value)}
                className="h-9 px-3 rounded bg-panel border border-hairline text-sm text-text focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="skill-body-input" className="text-xs font-medium text-text">
                Workflow instructions (Markdown)
              </label>
              <textarea
                id="skill-body-input"
                rows={12}
                value={draftInstructions}
                onChange={(e) => setDraftInstructions(e.target.value)}
                className="p-3.5 rounded bg-panel border border-hairline font-mono text-[13px] leading-relaxed text-text focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring resize-y"
              />
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
