import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronRight,
  ClipboardCopy,
  Download,
  ExternalLink,
  FolderGit2,
  Globe,
  Loader2,
  Plus,
  Trash2,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type {
  ProjectFile,
  VibecodeToolLink,
  WorkspaceConnector,
  WorkspaceSkill,
  WorkspaceSubAgent,
} from '../types';
import { apiFetch } from '../utils/apiFetch';
import { formatCount } from '../utils/workspace';

interface QuickCodingActionItem {
  id: string;
  label: string;
  disabled?: boolean;
  onRun: () => void;
}

interface VibecodeToolsPanelProps {
  files: ProjectFile[];
  activeFilePath?: string | null;
  quickActions?: QuickCodingActionItem[];
  skills: WorkspaceSkill[];
  subAgents: WorkspaceSubAgent[];
  connectors: WorkspaceConnector[];
  toolLinks: VibecodeToolLink[];
  onToggleConnector: (id: string) => void;
  onUpdateConnector: (id: string, patch: Partial<WorkspaceConnector>) => void;
  onAddConnector: (connector: WorkspaceConnector) => void;
  onDeleteConnector: (id: string) => void;
  onToggleSubAgent: (id: string) => void;
  onToggleSkill: (id: string) => void;
  onImportFiles: (files: ProjectFile[], repoName: string) => void;
  onAddToolLink: (link: VibecodeToolLink) => void;
  onDeleteToolLink: (id: string) => void;
  onShowToast: (kind: 'ok' | 'error', text: string) => void;
}

const DEVELOPER_API_PRESETS = [
  {
    name: 'npm Registry',
    description: 'Look up npm package versions, downloads, and descriptions.',
    endpointUrl: 'https://registry.npmjs.org/-/v1/search?text=typescript&size=3',
  },
  {
    name: 'GitHub Repo API',
    description: 'Inspect stars, license, and default branch from GitHub REST API.',
    endpointUrl: 'https://api.github.com/repos/vitejs/vite',
  },
  {
    name: 'PyPI JSON',
    description: 'Fetch Python package releases and metadata from PyPI.',
    endpointUrl: 'https://pypi.org/pypi/requests/json',
  },
  {
    name: 'Crates.io API',
    description: 'Check Rust crate versions and docs metadata.',
    endpointUrl: 'https://crates.io/api/v1/crates/serde',
  },
];

function validateHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function VibecodeToolsPanel({
  files,
  activeFilePath,
  quickActions,
  skills,
  subAgents,
  connectors,
  toolLinks,
  onToggleConnector,
  onUpdateConnector,
  onAddConnector,
  onDeleteConnector,
  onToggleSubAgent,
  onToggleSkill,
  onImportFiles,
  onAddToolLink,
  onDeleteToolLink,
  onShowToast,
}: VibecodeToolsPanelProps) {
  const [testingId, setTestingId] = useState<string | null>(null);
  const [ghRepo, setGhRepo] = useState('');
  const [ghSubdir, setGhSubdir] = useState('');
  const [ghLoading, setGhLoading] = useState(false);
  const [ghFeedback, setGhFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const [connName, setConnName] = useState('');
  const [connUrl, setConnUrl] = useState('');
  const [connDesc, setConnDesc] = useState('');
  const [connError, setConnError] = useState<string | null>(null);

  const [linkName, setLinkName] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkCategory, setLinkCategory] = useState('Editor');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [copiedContext, setCopiedContext] = useState(false);

  const codingBuiltins = connectors.filter(
    (c) =>
      c.kind === 'builtin' &&
      (c.builtInId === 'google_search' ||
        c.builtInId === 'url_context' ||
        c.builtInId === 'github'),
  );
  const customConnectors = connectors.filter((c) => c.kind === 'custom_http');
  const activeCount =
    codingBuiltins.filter((c) => c.enabled).length +
    customConnectors.filter((c) => c.enabled).length;

  const handleTestConnector = async (conn: WorkspaceConnector) => {
    setTestingId(conn.id);
    try {
      const targetUrl =
        conn.builtInId === 'github'
          ? 'https://api.github.com/zen'
          : conn.kind === 'custom_http'
            ? conn.endpointUrl
            : null;

      if (targetUrl) {
        const res = await apiFetch('/api/connectors/http-fetch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: targetUrl }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || `HTTP ${data.status}`);
        }
        onUpdateConnector(conn.id, {
          lastTestedAt: new Date().toISOString(),
          lastStatus: 'ok',
          lastMessage: `HTTP ${data.status} (${formatCount(Number(data.elapsedMs) || 0)}ms)`,
        });
      } else {
        onUpdateConnector(conn.id, {
          lastTestedAt: new Date().toISOString(),
          lastStatus: 'ok',
          lastMessage: 'Ready on server runtime.',
        });
      }
    } catch (err) {
      onUpdateConnector(conn.id, {
        lastTestedAt: new Date().toISOString(),
        lastStatus: 'error',
        lastMessage: err instanceof Error ? err.message : 'Test failed.',
      });
    } finally {
      setTestingId(null);
    }
  };

  const handleAddPreset = (preset: (typeof DEVELOPER_API_PRESETS)[number]) => {
    if (customConnectors.some((c) => c.endpointUrl === preset.endpointUrl)) {
      onShowToast('ok', `${preset.name} is already connected.`);
      return;
    }
    onAddConnector({
      id: `conn-custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: preset.name,
      description: preset.description,
      kind: 'custom_http',
      endpointUrl: preset.endpointUrl,
      enabled: true,
    });
    onShowToast('ok', `Connected ${preset.name}.`);
  };

  const handleAddCustomConnector = (e: FormEvent) => {
    e.preventDefault();
    setConnError(null);
    const name = connName.trim();
    const validUrl = validateHttpUrl(connUrl);
    if (!name || !validUrl) {
      setConnError('Enter a tool name and a valid http:// or https:// URL.');
      return;
    }
    onAddConnector({
      id: `conn-custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      description: connDesc.trim() || `Public HTTP JSON tool at ${validUrl}`,
      kind: 'custom_http',
      endpointUrl: validUrl,
      enabled: true,
    });
    setConnName('');
    setConnUrl('');
    setConnDesc('');
    onShowToast('ok', `Connected ${name}.`);
  };

  const handleImportGitHub = async (e: FormEvent) => {
    e.preventDefault();
    if (!ghRepo.trim()) return;
    setGhLoading(true);
    setGhFeedback(null);
    try {
      const res = await apiFetch('/api/connectors/github/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repo: ghRepo.trim(), subdir: ghSubdir.trim(), limit: 12 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const imported: ProjectFile[] = (Array.isArray(data.files) ? data.files : []).map(
        (f: { path: string; content: string; language: string }) => ({
          path: f.path,
          content: f.content,
          language: f.language,
          updatedAt: new Date().toISOString(),
          source: 'github' as const,
        }),
      );
      if (imported.length === 0) {
        setGhFeedback({ kind: 'error', text: 'No text source files found.' });
      } else {
        onImportFiles(imported, data.repo || ghRepo.trim());
        setGhFeedback({
          kind: 'ok',
          text: `Imported ${imported.length} files into workspace.`,
        });
        setGhRepo('');
        setGhSubdir('');
      }
    } catch (err) {
      setGhFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'GitHub import failed.',
      });
    } finally {
      setGhLoading(false);
    }
  };

  const handleAddToolLink = (e: FormEvent) => {
    e.preventDefault();
    setLinkError(null);
    const name = linkName.trim();
    const validUrl = validateHttpUrl(linkUrl);
    if (!name || !validUrl) {
      setLinkError('Enter a name and a valid http:// or https:// URL.');
      return;
    }
    onAddToolLink({
      id: `link-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      url: validUrl,
      category: linkCategory,
    });
    setLinkName('');
    setLinkUrl('');
  };

  const buildContextMarkdown = () => {
    const activeConnNames = connectors.filter((c) => c.enabled).map((c) => c.name);
    const activeSkillNames = skills.filter((s) => s.enabled).map((s) => s.name);
    const lines: string[] = [
      '# IKECodespace Vibecode Context',
      '',
      `Active tools: ${activeConnNames.join(', ') || 'None'}`,
      `Active skills: ${activeSkillNames.join(', ') || 'None'}`,
      '',
      '## Files',
      '',
    ];
    for (const file of files) {
      lines.push(`### ${file.path}`);
      lines.push(`\`\`\`${file.language || ''}`);
      lines.push(file.content);
      lines.push('```');
      lines.push('');
    }
    return lines.join('\n');
  };

  const handleCopyContext = async () => {
    try {
      await navigator.clipboard.writeText(buildContextMarkdown());
      setCopiedContext(true);
      onShowToast('ok', 'Copied project context for external AI tools.');
      window.setTimeout(() => setCopiedContext(false), 1600);
    } catch {
      onShowToast('error', 'Clipboard write failed.');
    }
  };

  const handleDownloadAgentsMd = () => {
    const activeConnNames = connectors.filter((c) => c.enabled).map((c) => c.name);
    const activeSkillNames = skills.filter((s) => s.enabled).map((s) => s.name);
    const content = [
      '# AGENTS.md',
      '',
      '## Project files',
      ...files.map((f) => `- \`${f.path}\` (${f.language})`),
      '',
      '## Active workspace tools',
      ...(activeConnNames.length > 0 ? activeConnNames.map((n) => `- ${n}`) : ['- None']),
      '',
      '## Active skills',
      ...(activeSkillNames.length > 0 ? activeSkillNames.map((n) => `- ${n}`) : ['- None']),
      '',
    ].join('\n');
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'AGENTS.md';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    onShowToast('ok', 'Downloaded AGENTS.md.');
  };

  const enabledAgentCount = subAgents.filter((a) => a.enabled).length;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-canvas divide-y divide-hairline">
      {quickActions && quickActions.length > 0 && (
        <details className="group">
          <summary className="px-4 py-3 flex items-center justify-between gap-2 cursor-pointer select-none list-none hover:bg-raised/40 transition-colors">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-text">
              <ChevronRight className="w-3.5 h-3.5 text-muted transition-transform group-open:rotate-90" />
              <span>Quick coding actions</span>
            </span>
            <span className="font-mono text-[11px] text-muted truncate max-w-[140px]">
              {activeFilePath ?? 'No file'}
            </span>
          </summary>
          <div className="px-4 pb-3 flex flex-wrap gap-1.5">
            {quickActions.map((action) => (
              <button
                key={action.id}
                type="button"
                disabled={action.disabled}
                onClick={action.onRun}
                className="flex-1 min-w-[96px] h-8 px-2.5 rounded-md border border-hairline bg-panel hover:bg-raised disabled:opacity-40 text-xs font-medium text-text transition-colors whitespace-nowrap cursor-pointer"
              >
                {action.label}
              </button>
            ))}
          </div>
        </details>
      )}
      <details open className="group">
        <summary className="px-4 py-3 flex items-center justify-between gap-2 cursor-pointer select-none list-none hover:bg-raised/40 transition-colors">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-text">
            <ChevronRight className="w-3.5 h-3.5 text-muted transition-transform group-open:rotate-90" />
            <span>Active coding tools</span>
          </span>
          <span className="font-mono text-[11px] text-muted tabular-nums">
            {formatCount(activeCount)} active
          </span>
        </summary>

        <ul className="px-4 pb-3 divide-y divide-hairline">
          {[...codingBuiltins, ...customConnectors].map((conn) => (
            <li key={conn.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    {conn.kind === 'custom_http' && (
                      <Globe className="w-3.5 h-3.5 text-muted shrink-0" />
                    )}
                    <span className="text-xs font-medium text-text truncate">{conn.name}</span>
                  </div>
                  <p className="text-[11px] text-muted mt-0.5 leading-snug">
                    {conn.description}
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={testingId === conn.id}
                    onClick={() => handleTestConnector(conn)}
                    className="h-7 px-2 rounded-md bg-panel border border-hairline text-[11px] text-muted hover:text-text hover:border-muted disabled:opacity-50 inline-flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    {testingId === conn.id && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>Test</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleConnector(conn.id)}
                    className={`h-7 px-2 rounded-md border text-[11px] font-medium transition-colors cursor-pointer ${
                      conn.enabled
                        ? 'bg-raised border-hairline text-success'
                        : 'bg-panel border-hairline text-muted hover:text-text'
                    }`}
                  >
                    {conn.enabled ? 'On' : 'Off'}
                  </button>
                  {conn.kind === 'custom_http' && (
                    <button
                      type="button"
                      onClick={() => onDeleteConnector(conn.id)}
                      title={`Remove ${conn.name}`}
                      className="w-7 h-7 rounded-md inline-flex items-center justify-center text-muted hover:text-error transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
              {conn.lastMessage && (
                <div
                  className={`flex items-center gap-1.5 font-mono text-[10px] ${
                    conn.lastStatus === 'error' ? 'text-error' : 'text-success'
                  }`}
                >
                  {conn.lastStatus === 'error' ? (
                    <AlertCircle className="w-3 h-3 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                  )}
                  <span className="truncate">{conn.lastMessage}</span>
                </div>
              )}
            </li>
          ))}
        </ul>
      </details>

      <details className="group">
        <summary className="px-4 py-3 flex items-center justify-between gap-2 cursor-pointer select-none list-none hover:bg-raised/40 transition-colors">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-text">
            <ChevronRight className="w-3.5 h-3.5 text-muted transition-transform group-open:rotate-90" />
            <span>Developer API presets</span>
          </span>
          <span className="font-mono text-[11px] text-muted tabular-nums">
            {formatCount(DEVELOPER_API_PRESETS.length)}
          </span>
        </summary>
        <div className="px-4 pb-3 grid grid-cols-2 gap-1.5">
          {DEVELOPER_API_PRESETS.map((preset) => {
            const added = customConnectors.some((c) => c.endpointUrl === preset.endpointUrl);
            return (
              <button
                key={preset.name}
                type="button"
                disabled={added}
                onClick={() => handleAddPreset(preset)}
                className="h-8 px-2.5 rounded-md border border-hairline bg-panel hover:bg-raised disabled:opacity-55 flex items-center justify-between gap-1.5 text-left transition-colors cursor-pointer"
              >
                <span className="text-[11px] font-medium text-text truncate">
                  {preset.name}
                </span>
                {added ? (
                  <Check className="w-3 h-3 text-success shrink-0" />
                ) : (
                  <Plus className="w-3 h-3 text-muted shrink-0" />
                )}
              </button>
            );
          })}
        </div>
      </details>

      <details className="group">
        <summary className="px-4 py-3 flex items-center justify-between gap-2 cursor-pointer select-none list-none hover:bg-raised/40 transition-colors">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-text">
            <ChevronRight className="w-3.5 h-3.5 text-muted transition-transform group-open:rotate-90" />
            <span>Custom HTTP tool</span>
          </span>
        </summary>
        <form onSubmit={handleAddCustomConnector} className="px-4 pb-3 space-y-2">
          <input
            type="text"
            value={connName}
            onChange={(e) => setConnName(e.target.value)}
            placeholder="Tool name (e.g. Docs JSON API)"
            className="w-full h-8 px-3 text-xs rounded-md border border-hairline bg-panel text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
          />
          <input
            type="text"
            value={connUrl}
            onChange={(e) => setConnUrl(e.target.value)}
            placeholder="https://api.example.com/v1/..."
            className="w-full h-8 px-3 text-xs font-mono rounded-md border border-hairline bg-panel text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
          />
          <input
            type="text"
            value={connDesc}
            onChange={(e) => setConnDesc(e.target.value)}
            placeholder="Description (optional)"
            className="w-full h-8 px-3 text-xs rounded-md border border-hairline bg-panel text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
          />
          {connError && <p className="text-[11px] text-error">{connError}</p>}
          <button
            type="submit"
            className="w-full h-8 rounded-md bg-primary text-on-primary text-xs font-medium inline-flex items-center justify-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Connect HTTP tool</span>
          </button>
        </form>
      </details>

      <details className="group">
        <summary className="px-4 py-3 flex items-center justify-between gap-2 cursor-pointer select-none list-none hover:bg-raised/40 transition-colors">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-text">
            <ChevronRight className="w-3.5 h-3.5 text-muted transition-transform group-open:rotate-90" />
            <FolderGit2 className="w-3.5 h-3.5 text-muted shrink-0" />
            <span>Import GitHub repo</span>
          </span>
        </summary>
        <form onSubmit={handleImportGitHub} className="px-4 pb-3 space-y-2">
          <div className="grid grid-cols-5 gap-1.5">
            <input
              type="text"
              value={ghRepo}
              onChange={(e) => setGhRepo(e.target.value)}
              placeholder="owner/repo"
              className="col-span-3 h-8 px-3 text-xs font-mono rounded-md border border-hairline bg-panel text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
            />
            <input
              type="text"
              value={ghSubdir}
              onChange={(e) => setGhSubdir(e.target.value)}
              placeholder="subdir"
              className="col-span-2 h-8 px-3 text-xs font-mono rounded-md border border-hairline bg-panel text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
            />
          </div>
          <button
            type="submit"
            disabled={ghLoading || !ghRepo.trim()}
            className="w-full h-8 rounded-md bg-raised border border-hairline text-xs font-medium text-text hover:border-muted disabled:opacity-40 inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            {ghLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>Import files</span>
          </button>
          {ghFeedback && (
            <p className={`text-[11px] ${ghFeedback.kind === 'ok' ? 'text-success' : 'text-error'}`}>
              {ghFeedback.text}
            </p>
          )}
        </form>
      </details>

      <details className="group">
        <summary className="px-4 py-3 flex items-center justify-between gap-2 cursor-pointer select-none list-none hover:bg-raised/40 transition-colors">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-text">
            <ChevronRight className="w-3.5 h-3.5 text-muted transition-transform group-open:rotate-90" />
            <span>Sub-agents & skills</span>
          </span>
          <span className="font-mono text-[11px] text-muted tabular-nums">
            {formatCount(enabledAgentCount)}/{formatCount(subAgents.length)}
          </span>
        </summary>
        <div className="px-4 pb-3 space-y-2.5">
          <div className="space-y-1.5">
            <span className="text-[11px] text-muted">Sub-agents</span>
            <div className="flex flex-wrap gap-1.5">
              {subAgents.map((agent) => (
                <button
                  key={agent.id}
                  type="button"
                  onClick={() => onToggleSubAgent(agent.id)}
                  className={`h-7 px-2.5 rounded-md border text-[11px] font-medium cursor-pointer transition-colors ${
                    agent.enabled
                      ? 'bg-raised border-hairline text-success'
                      : 'bg-panel border-hairline text-muted hover:text-text'
                  }`}
                >
                  {agent.name}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <span className="text-[11px] text-muted">Skills</span>
            <div className="flex flex-wrap gap-1.5">
              {skills.map((skill) => (
                <button
                  key={skill.id}
                  type="button"
                  onClick={() => onToggleSkill(skill.id)}
                  className={`h-7 px-2.5 rounded-md border text-[11px] font-medium cursor-pointer transition-colors ${
                    skill.enabled
                      ? 'bg-raised border-hairline text-text'
                      : 'bg-panel border-hairline text-muted hover:text-text'
                  }`}
                >
                  {skill.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      </details>

      <details className="group">
        <summary className="px-4 py-3 flex items-center justify-between gap-2 cursor-pointer select-none list-none hover:bg-raised/40 transition-colors">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-text">
            <ChevronRight className="w-3.5 h-3.5 text-muted transition-transform group-open:rotate-90" />
            <span>External AI context</span>
          </span>
        </summary>
        <div className="px-4 pb-3 space-y-2.5">
          <p className="text-[11px] text-muted leading-snug">
            Export context for external editors or CLI agents.
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={handleCopyContext}
              className="h-8 px-3 rounded-md bg-panel border border-hairline text-xs font-medium text-text hover:bg-raised inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              {copiedContext ? (
                <Check className="w-3.5 h-3.5 text-success" />
              ) : (
                <ClipboardCopy className="w-3.5 h-3.5" />
              )}
              <span>{copiedContext ? 'Copied' : 'Copy context'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadAgentsMd}
              className="h-8 px-3 rounded-md bg-panel border border-hairline text-xs font-medium text-text hover:bg-raised inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>AGENTS.md</span>
            </button>
          </div>
        </div>
      </details>

      <details className="group">
        <summary className="px-4 py-3 flex items-center justify-between gap-2 cursor-pointer select-none list-none hover:bg-raised/40 transition-colors">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-text">
            <ChevronRight className="w-3.5 h-3.5 text-muted transition-transform group-open:rotate-90" />
            <span>Saved tool links</span>
          </span>
          <span className="font-mono text-[11px] text-muted tabular-nums">
            {formatCount(toolLinks.length)}
          </span>
        </summary>
        <div className="px-4 pb-3 space-y-2.5">
          {toolLinks.length > 0 && (
            <ul className="divide-y divide-hairline">
              {toolLinks.map((link) => (
                <li key={link.id} className="py-1.5 first:pt-0 flex items-center justify-between gap-2">
                  <a
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-w-0 flex-1 flex items-center gap-2 text-xs text-text hover:text-agent-active transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-muted shrink-0" />
                    <span className="truncate">{link.name}</span>
                    <span className="text-[11px] text-muted shrink-0">{link.category}</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => onDeleteToolLink(link.id)}
                    title={`Remove ${link.name}`}
                    className="p-1 text-muted hover:text-error cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={handleAddToolLink} className="space-y-2">
            <div className="grid grid-cols-3 gap-1.5">
              <input
                type="text"
                value={linkName}
                onChange={(e) => setLinkName(e.target.value)}
                placeholder="Tool name"
                className="col-span-2 h-8 px-2.5 text-xs rounded-md border border-hairline bg-panel text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
              />
              <select
                aria-label="Tool category"
                value={linkCategory}
                onChange={(e) => setLinkCategory(e.target.value)}
                className="h-8 px-2 text-xs rounded-md border border-hairline bg-panel text-text focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
              >
                <option value="Editor">Editor</option>
                <option value="Docs">Docs</option>
                <option value="Repo">Repo</option>
                <option value="Deploy">Deploy</option>
                <option value="Local">Local</option>
              </select>
            </div>
            <input
              type="text"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              placeholder="https://... or http://localhost:..."
              className="w-full h-8 px-2.5 text-xs font-mono rounded-md border border-hairline bg-panel text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
            />
            {linkError && <p className="text-[11px] text-error">{linkError}</p>}
            <button
              type="submit"
              className="w-full h-8 rounded-md bg-raised border border-hairline text-xs font-medium text-text hover:border-muted inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Save tool link</span>
            </button>
          </form>
        </div>
      </details>
    </div>
  );
}
