import {
  Bot,
  ChevronRight,
  FolderTree,
  ImagePlus,
  Layers,
  Paperclip,
  Plug,
  Plus,
  Sparkles,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type {
  ChatAttachment,
  PersonaPreset,
  ProjectFile,
  WorkspaceConnector,
  WorkspaceSkill,
  WorkspaceSubAgent,
} from '../types';
import { blobToBase64 } from '../utils/workspace';

interface ChatComposerPlusMenuProps {
  subAgents: WorkspaceSubAgent[];
  skills: WorkspaceSkill[];
  connectors: WorkspaceConnector[];
  personas: PersonaPreset[];
  selectedAgentSlug: string;
  selectedPersonaId: string | null;
  dynamicMcpRouting: boolean;
  bundledCount: number;
  onSelectAgent: (slug: string) => void;
  onSelectPersona: (id: string | null) => void;
  onToggleSkill: (id: string) => void;
  onToggleConnector: (id: string) => void;
  onAddConnector?: (connector: WorkspaceConnector) => void;
  onDeleteConnector?: (id: string) => void;
  onToggleDynamicMcpRouting: () => void;
  onAddAttachments: (attachments: ChatAttachment[]) => void;
  onAddProjectFile?: (file: ProjectFile) => void;
  onOpenFilePicker: () => void;
  onError?: (msg: string) => void;
}

type MenuSection = 'main' | 'agent' | 'persona' | 'skills' | 'mcps';

export function ChatComposerPlusMenu({
  subAgents,
  skills,
  connectors,
  personas,
  selectedAgentSlug,
  selectedPersonaId,
  dynamicMcpRouting,
  bundledCount,
  onSelectAgent,
  onSelectPersona,
  onToggleSkill,
  onToggleConnector,
  onAddConnector,
  onDeleteConnector,
  onToggleDynamicMcpRouting,
  onAddAttachments,
  onAddProjectFile,
  onOpenFilePicker,
  onError,
}: ChatComposerPlusMenuProps) {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<MenuSection>('main');
  const [mcpName, setMcpName] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpError, setMcpError] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setSection('main');
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setSection('main');
      }
    };
    window.addEventListener('mousedown', handleClick);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handleClick);
      window.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const handlePhotoChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    e.target.value = '';
    if (!list || list.length === 0) return;
    const added: ChatAttachment[] = [];
    for (const file of Array.from(list).slice(0, 4)) {
      if (!/^image\/(png|jpeg|webp|gif)$/i.test(file.type)) {
        onError?.('Only PNG, JPEG, WebP, or GIF images are supported.');
        continue;
      }
      if (file.size > 6 * 1024 * 1024) {
        onError?.(`${file.name} exceeds 6 MB image limit.`);
        continue;
      }
      const base64Data = await blobToBase64(file);
      added.push({
        id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'image',
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        base64Data,
        dataUrl: `data:${file.type};base64,${base64Data}`,
      });
    }
    if (added.length > 0) onAddAttachments(added);
    setOpen(false);
    setSection('main');
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    e.target.value = '';
    if (!list || list.length === 0) return;
    const added: ChatAttachment[] = [];
    for (const file of Array.from(list).slice(0, 4)) {
      if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
        if (file.size > 10 * 1024 * 1024) {
          onError?.(`${file.name} exceeds 10 MB PDF limit.`);
          continue;
        }
        const base64Data = await blobToBase64(file);
        added.push({
          id: `pdf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: 'document',
          name: file.name,
          mimeType: 'application/pdf',
          sizeBytes: file.size,
          base64Data,
        });
      } else {
        if (file.size > 2 * 1024 * 1024) {
          onError?.(`${file.name} exceeds 2 MB text file limit.`);
          continue;
        }
        const textContent = await file.text();
        added.push({
          id: `file-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: 'file',
          name: file.name,
          mimeType: file.type || 'text/plain',
          sizeBytes: file.size,
          textContent,
        });
        if (onAddProjectFile) {
          const ext = file.name.split('.').pop()?.toLowerCase() ?? 'txt';
          onAddProjectFile({
            path: file.name,
            content: textContent,
            language: ext,
            updatedAt: new Date().toISOString(),
            source: 'user',
          });
        }
      }
    }
    if (added.length > 0) onAddAttachments(added);
    setOpen(false);
    setSection('main');
  };

  const enabledSkillsCount = skills.filter((s) => s.enabled).length;
  const enabledMcpsCount = connectors.filter((c) => c.enabled).length;
  const activeAgentLabel =
    selectedAgentSlug === 'auto'
      ? 'Shadow Swarm'
      : subAgents.find((a) => a.slug === selectedAgentSlug)?.name ?? 'Shadow Swarm';
  const activePersonaLabel = selectedPersonaId
    ? personas.find((p) => p.id === selectedPersonaId)?.name ?? 'None'
    : 'Default';

  return (
    <div ref={rootRef} className="relative shrink-0">
      <input
        ref={photoInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        onChange={handlePhotoChange}
        className="hidden"
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        onChange={handleFileChange}
        className="hidden"
      />

      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setSection('main');
        }}
        aria-label="Add context, agent, skills, MCPs, or uploads"
        title="Add uploads, files, agent, persona, skills, or MCPs"
        className={`w-8 h-8 rounded-md inline-flex items-center justify-center border transition-all cursor-pointer ${
          open
            ? 'bg-raised border-primary/60 text-text'
            : 'bg-panel border-hairline text-muted hover:text-text hover:bg-raised hover:border-muted/60'
        }`}
      >
        <Plus className={`w-4 h-4 transition-transform duration-150 ${open ? 'rotate-45' : ''}`} />
      </button>

      {open && (
        <div
          style={{ boxShadow: 'var(--modal-shadow)' }}
          className="absolute bottom-10 left-0 z-40 w-[288px] sm:w-[308px] max-w-[calc(100vw-2rem)] max-h-[min(420px,calc(100vh-120px))] flex flex-col rounded-md border border-hairline/90 bg-panel overflow-hidden"
        >
          {section !== 'main' && (
            <button
              type="button"
              onClick={() => {
                setSection('main');
                setMcpError('');
              }}
              className="px-3 py-2 border-b border-hairline/80 flex items-center justify-between gap-2 text-[11px] font-medium text-muted/85 hover:text-text/90 hover:bg-raised/70 transition-colors cursor-pointer shrink-0"
            >
              <span className="truncate">Back to menu</span>
              <span className="uppercase tracking-wider text-[10px] text-muted/70 shrink-0">{section}</span>
            </button>
          )}

          {section === 'main' && (
            <div className="py-1 overflow-y-auto divide-y divide-hairline/70">
              <div className="py-1">
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  className="w-full px-3 py-2 flex items-center gap-2.5 text-xs text-text/80 hover:text-text hover:bg-raised/70 transition-colors cursor-pointer text-left"
                >
                  <ImagePlus className="w-3.5 h-3.5 text-muted/75 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">Upload photo</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full px-3 py-2 flex items-center gap-2.5 text-xs text-text/80 hover:text-text hover:bg-raised/70 transition-colors cursor-pointer text-left"
                >
                  <Paperclip className="w-3.5 h-3.5 text-muted/75 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">Upload file or PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenFilePicker();
                  }}
                  className="w-full px-3 py-2 flex items-center justify-between gap-2 text-xs text-text/80 hover:text-text hover:bg-raised/70 transition-colors cursor-pointer text-left"
                >
                  <span className="flex items-center gap-2.5 min-w-0 flex-1">
                    <FolderTree className="w-3.5 h-3.5 text-muted/75 shrink-0" />
                    <span className="truncate">Bundle project files (AST)</span>
                  </span>
                  <span className="font-mono text-[11px] text-muted/75 tabular-nums shrink-0">
                    {bundledCount}
                  </span>
                </button>
              </div>

              <div className="py-1">
                <button
                  type="button"
                  onClick={() => setSection('agent')}
                  className="w-full px-3 py-2 flex items-center justify-between gap-3 text-xs text-text/80 hover:text-text hover:bg-raised/70 transition-colors cursor-pointer text-left"
                >
                  <span className="flex items-center gap-2.5 min-w-0 shrink-0">
                    <Bot className="w-3.5 h-3.5 text-muted/75 shrink-0" />
                    <span>Agent</span>
                  </span>
                  <span className="flex items-center gap-1 text-[11px] text-muted/75 min-w-0 max-w-[140px]">
                    <span className="truncate">{activeAgentLabel}</span>
                    <ChevronRight className="w-3 h-3 text-muted/60 shrink-0" />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setSection('persona')}
                  className="w-full px-3 py-2 flex items-center justify-between gap-3 text-xs text-text/80 hover:text-text hover:bg-raised/70 transition-colors cursor-pointer text-left"
                >
                  <span className="flex items-center gap-2.5 min-w-0 shrink-0">
                    <UserCheck className="w-3.5 h-3.5 text-muted/75 shrink-0" />
                    <span>Persona</span>
                  </span>
                  <span className="flex items-center gap-1 text-[11px] text-muted/75 min-w-0 max-w-[140px]">
                    <span className="truncate">{activePersonaLabel}</span>
                    <ChevronRight className="w-3 h-3 text-muted/60 shrink-0" />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setSection('skills')}
                  className="w-full px-3 py-2 flex items-center justify-between gap-3 text-xs text-text/80 hover:text-text hover:bg-raised/70 transition-colors cursor-pointer text-left"
                >
                  <span className="flex items-center gap-2.5 min-w-0 shrink-0">
                    <Sparkles className="w-3.5 h-3.5 text-muted/75 shrink-0" />
                    <span>Skills</span>
                  </span>
                  <span className="flex items-center gap-1 font-mono text-[11px] text-muted/75 tabular-nums shrink-0">
                    <span>{enabledSkillsCount}/{skills.length}</span>
                    <ChevronRight className="w-3 h-3 text-muted/60 shrink-0" />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setSection('mcps')}
                  className="w-full px-3 py-2 flex items-center justify-between gap-3 text-xs text-text/80 hover:text-text hover:bg-raised/70 transition-colors cursor-pointer text-left"
                >
                  <span className="flex items-center gap-2.5 min-w-0 shrink-0">
                    <Plug className="w-3.5 h-3.5 text-muted/75 shrink-0" />
                    <span>MCPs</span>
                  </span>
                  <span className="flex items-center gap-1 font-mono text-[11px] text-muted/75 tabular-nums shrink-0">
                    <span>{enabledMcpsCount}/{connectors.length}</span>
                    <ChevronRight className="w-3 h-3 text-muted/60 shrink-0" />
                  </span>
                </button>
              </div>
            </div>
          )}

          {section === 'agent' && (
            <div className="overflow-y-auto py-1">
              <button
                type="button"
                onClick={() => {
                  onSelectAgent('auto');
                  setOpen(false);
                  setSection('main');
                }}
                className={`w-full px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                  selectedAgentSlug === 'auto' ? 'bg-raised/90 text-text/90' : 'text-text/75 hover:bg-raised/60 hover:text-text/90'
                }`}
              >
                <div className="font-medium truncate">Shadow Swarm (auto)</div>
                <div className="text-[11px] text-muted/75 truncate">Orchestrates The Shadow 5</div>
              </button>
              {subAgents
                .filter((a) => a.enabled && a.slug !== 'shadow-swarm')
                .map((agent) => (
                  <button
                    key={agent.id}
                    type="button"
                    onClick={() => {
                      onSelectAgent(agent.slug);
                      setOpen(false);
                      setSection('main');
                    }}
                    className={`w-full px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                      selectedAgentSlug === agent.slug
                        ? 'bg-raised/90 text-text/90'
                        : 'text-text/75 hover:bg-raised/60 hover:text-text/90'
                    }`}
                  >
                    <div className="font-medium truncate">{agent.name}</div>
                    <div className="text-[11px] text-muted/75 truncate">{agent.description}</div>
                  </button>
                ))}
            </div>
          )}

          {section === 'persona' && (
            <div className="overflow-y-auto py-1">
              <button
                type="button"
                onClick={() => {
                  onSelectPersona(null);
                  setOpen(false);
                  setSection('main');
                }}
                className={`w-full px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                  !selectedPersonaId ? 'bg-raised/90 text-text/90' : 'text-text/75 hover:bg-raised/60 hover:text-text/90'
                }`}
              >
                <div className="font-medium truncate">Default</div>
                <div className="text-[11px] text-muted/75 truncate">Model defaults, no override</div>
              </button>
              {personas.map((persona) => (
                <button
                  key={persona.id}
                  type="button"
                  onClick={() => {
                    onSelectPersona(persona.id);
                    setOpen(false);
                    setSection('main');
                  }}
                  className={`w-full px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                    selectedPersonaId === persona.id ? 'bg-raised/90 text-text/90' : 'text-text/75 hover:bg-raised/60 hover:text-text/90'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <span className="font-medium truncate min-w-0">{persona.name}</span>
                    <span className="font-mono text-[10px] text-muted/75 tabular-nums shrink-0">
                      T {persona.temperature.toFixed(2)} | {Math.round(persona.maxOutputTokens / 1024)}k
                    </span>
                  </div>
                  <div className="text-[11px] text-muted/75 truncate">{persona.description}</div>
                </button>
              ))}
            </div>
          )}

          {section === 'skills' && (
            <div className="overflow-y-auto py-1 divide-y divide-hairline/70">
              <div className="px-3 py-1.5 text-[11px] text-muted/75">
                Progressive disclosure: metadata only until loaded
              </div>
              {skills.map((skill) => (
                <label
                  key={skill.id}
                  className="px-3 py-2 flex items-start gap-2.5 text-xs hover:bg-raised/60 transition-colors cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={skill.enabled}
                    onChange={() => onToggleSkill(skill.id)}
                    className="mt-0.5 w-3.5 h-3.5 accent-agent-active shrink-0"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-text/80 truncate">{skill.name}</span>
                    <span className="block text-[11px] text-muted/75 line-clamp-1">
                      {skill.description}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )}

          {section === 'mcps' && (
            <div className="overflow-y-auto py-1 divide-y divide-hairline/70">
              <label className="px-3 py-2 flex items-center justify-between gap-2 text-xs bg-canvas/70 cursor-pointer">
                <span className="flex items-center gap-2 text-text/80 font-medium min-w-0">
                  <Layers className="w-3.5 h-3.5 text-agent-active/80 shrink-0" />
                  <span className="truncate">Dynamic routing</span>
                </span>
                <input
                  type="checkbox"
                  checked={dynamicMcpRouting}
                  onChange={onToggleDynamicMcpRouting}
                  className="w-3.5 h-3.5 accent-agent-active shrink-0"
                />
              </label>
              {connectors.map((conn) => (
                <div
                  key={conn.id}
                  className="px-3 py-2 flex items-start justify-between gap-2 text-xs hover:bg-raised/60 transition-colors"
                >
                  <label className="flex items-start gap-2.5 min-w-0 flex-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={conn.enabled}
                      onChange={() => onToggleConnector(conn.id)}
                      className="mt-0.5 w-3.5 h-3.5 accent-agent-active shrink-0"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-text/80 truncate">{conn.name}</span>
                      <span className="block text-[11px] text-muted/75 line-clamp-1">
                        {conn.description}
                      </span>
                    </span>
                  </label>
                  {conn.kind === 'custom_http' && onDeleteConnector && (
                    <button
                      type="button"
                      onClick={() => onDeleteConnector(conn.id)}
                      title={`Remove ${conn.name}`}
                      className="p-1 rounded text-muted hover:text-error cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
              {onAddConnector && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const name = mcpName.trim();
                    const url = mcpUrl.trim();
                    if (!name || !url) {
                      setMcpError('Enter a name and URL.');
                      return;
                    }
                    try {
                      const parsed = new URL(url);
                      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
                        throw new Error('Use http or https.');
                      }
                    } catch {
                      setMcpError('Enter a valid http(s) URL.');
                      return;
                    }
                    onAddConnector({
                      id: `mcp-${Date.now()}`,
                      name,
                      description: `Custom MCP endpoint (${url})`,
                      kind: 'custom_http',
                      endpointUrl: url,
                      enabled: true,
                    });
                    setMcpName('');
                    setMcpUrl('');
                    setMcpError('');
                  }}
                  className="p-2.5 bg-canvas space-y-1.5"
                >
                  <div className="text-[11px] font-medium text-muted">Add custom MCP</div>
                  <input
                    type="text"
                    value={mcpName}
                    onChange={(e) => setMcpName(e.target.value)}
                    placeholder="MCP name"
                    className="w-full h-7 px-2 rounded-md border border-hairline bg-panel text-[11px] text-text placeholder:text-muted focus:outline-none focus:border-focus-ring"
                  />
                  <div className="flex gap-1.5">
                    <input
                      type="url"
                      value={mcpUrl}
                      onChange={(e) => setMcpUrl(e.target.value)}
                      placeholder="https://api.example.com/v1"
                      className="min-w-0 flex-1 h-7 px-2 rounded-md border border-hairline bg-panel font-mono text-[11px] text-text placeholder:text-muted focus:outline-none focus:border-focus-ring"
                    />
                    <button
                      type="submit"
                      className="h-7 px-2.5 rounded-md bg-primary text-on-primary text-[11px] font-medium hover:opacity-90 shrink-0 cursor-pointer"
                    >
                      Add
                    </button>
                  </div>
                  {mcpError && <p className="text-[10px] text-error">{mcpError}</p>}
                </form>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
