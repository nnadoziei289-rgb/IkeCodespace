import {
  AlertCircle,
  CheckCircle2,
  FolderGit2,
  Globe,
  Loader2,
  Plus,
  Trash2,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { ProjectFile, WorkspaceConnector } from '../types';
import { apiFetch } from '../utils/apiFetch';

interface ConnectorsViewProps {
  connectors: WorkspaceConnector[];
  onToggleConnector: (id: string) => void;
  onUpdateConnector: (id: string, patch: Partial<WorkspaceConnector>) => void;
  onAddConnector: (connector: WorkspaceConnector) => void;
  onDeleteConnector: (id: string) => void;
  onImportProjectFiles: (files: ProjectFile[], repoName: string) => void;
  dynamicRouting?: boolean;
  onToggleDynamicRouting?: () => void;
}

export function ConnectorsView({
  connectors,
  onToggleConnector,
  onUpdateConnector,
  onAddConnector,
  onDeleteConnector,
  onImportProjectFiles,
  dynamicRouting = true,
  onToggleDynamicRouting,
}: ConnectorsViewProps) {
  const [testingId, setTestingId] = useState<string | null>(null);
  const [ghRepo, setGhRepo] = useState('');
  const [ghSubdir, setGhSubdir] = useState('');
  const [ghLoading, setGhLoading] = useState(false);
  const [ghFeedback, setGhFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const builtinConnectors = connectors.filter((c) => c.kind === 'builtin');
  const customConnectors = connectors.filter((c) => c.kind === 'custom_http');

  const handleTestConnector = async (conn: WorkspaceConnector) => {
    setTestingId(conn.id);
    try {
      if (conn.builtInId === 'hacker_news') {
        const res = await apiFetch('/api/hacker-news?category=top&limit=1');
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        onUpdateConnector(conn.id, {
          lastTestedAt: new Date().toISOString(),
          lastStatus: 'ok',
          lastMessage: `Loaded "${data.stories?.[0]?.title ?? 'story'}"`,
        });
      } else if (conn.builtInId === 'github') {
        const res = await apiFetch('/api/connectors/http-fetch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: 'https://api.github.com/zen' }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${data.status}`);
        onUpdateConnector(conn.id, {
          lastTestedAt: new Date().toISOString(),
          lastStatus: 'ok',
          lastMessage: `HTTP ${data.status} (${data.elapsedMs}ms) · ${String(data.preview).slice(0, 70)}`,
        });
      } else if (conn.kind === 'custom_http' && conn.endpointUrl) {
        const res = await apiFetch('/api/connectors/http-fetch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: conn.endpointUrl }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${data.status}`);
        onUpdateConnector(conn.id, {
          lastTestedAt: new Date().toISOString(),
          lastStatus: 'ok',
          lastMessage: `HTTP ${data.status} (${data.elapsedMs}ms) · ${String(data.preview).slice(0, 80)}`,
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
        lastMessage: err instanceof Error ? err.message : 'Connection failed.',
      });
    } finally {
      setTestingId(null);
    }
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
        setGhFeedback({
          kind: 'error',
          text: 'No text source files found in that directory.',
        });
      } else {
        onImportProjectFiles(imported, data.repo || ghRepo.trim());
        setGhFeedback({
          kind: 'ok',
          text: `Imported ${imported.length} files from ${data.repo}.`,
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

  const handleAddCustom = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const name = newName.trim();
    const url = newUrl.trim();
    if (!name || !url) {
      setFormError('Name and endpoint URL are required.');
      return;
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Use an http:// or https:// URL.');
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Invalid URL.');
      return;
    }
    const id = `conn-http-${Date.now()}`;
    onAddConnector({
      id,
      name,
      description: newDesc.trim() || 'Custom public GET JSON endpoint.',
      kind: 'custom_http',
      endpointUrl: url,
      enabled: true,
    });
    setNewName('');
    setNewUrl('');
    setNewDesc('');
  };

  return (
    <main className="flex-1 overflow-y-auto p-6 md:p-8 bg-canvas">
      <div className="max-w-4xl mx-auto flex flex-col gap-6">
        <div className="flex flex-wrap items-center justify-between border-b border-hairline pb-5 gap-4">
          <div>
            <h1 className="text-[22px] leading-7 font-semibold tracking-tight text-text">
              MCPs
            </h1>
            <p className="text-xs text-muted mt-1">
              Manage Model Context Protocol tools routed dynamically into Shadow Swarm prompts.
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {onToggleDynamicRouting && (
              <label className="inline-flex items-center gap-2 text-xs text-text cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={dynamicRouting}
                  onChange={onToggleDynamicRouting}
                  className="w-3.5 h-3.5 accent-agent-active"
                />
                <span>Dynamic routing</span>
              </label>
            )}
            <span className="font-mono text-xs text-muted tabular-nums">
              {connectors.length} configured
            </span>
          </div>
        </div>

        <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {builtinConnectors.map((conn) => (
            <div
              key={conn.id}
              className="p-4 rounded bg-panel border border-hairline flex flex-col justify-between gap-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <span className="text-[15px] font-medium text-text block truncate">
                    {conn.name}
                  </span>
                  <p className="text-xs text-muted leading-relaxed">
                    {conn.description}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={testingId === conn.id}
                    onClick={() => handleTestConnector(conn)}
                    className="h-8 px-2.5 rounded bg-canvas border border-hairline text-xs font-medium text-muted hover:text-text hover:border-muted disabled:opacity-50 inline-flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    {testingId === conn.id && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>Test</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Toggle ${conn.name}`}
                    onClick={() => onToggleConnector(conn.id)}
                    className={`h-8 px-3 rounded border text-xs font-medium transition-colors shrink-0 cursor-pointer ${
                      conn.enabled
                        ? 'bg-raised border-hairline text-success'
                        : 'bg-primary border-primary text-on-primary hover:opacity-90'
                    }`}
                  >
                    {conn.enabled ? 'Connected' : 'Connect'}
                  </button>
                </div>
              </div>

              {conn.lastMessage && (
                <div
                  className={`flex items-center gap-1.5 font-mono text-[11px] pt-2 border-t border-hairline ${
                    conn.lastStatus === 'error' ? 'text-error' : 'text-success'
                  }`}
                >
                  {conn.lastStatus === 'error' ? (
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="truncate">{conn.lastMessage}</span>
                </div>
              )}
            </div>
          ))}
        </section>

        <section className="rounded border border-hairline bg-panel p-5 space-y-4">
          <div className="flex items-start gap-3">
            <FolderGit2 className="w-5 h-5 text-muted mt-0.5 shrink-0" />
            <div>
              <h2 className="text-[15px] font-medium text-text">
                Import public GitHub repository
              </h2>
              <p className="text-xs text-muted mt-0.5">
                Pull up to 12 text or source files directly from a public repo into your workspace editor.
              </p>
            </div>
          </div>

          <form onSubmit={handleImportGitHub} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
            <input
              type="text"
              value={ghRepo}
              onChange={(e) => setGhRepo(e.target.value)}
              placeholder="owner/repo (e.g. sveltejs/template)"
              className="sm:col-span-6 h-9 px-3 text-xs font-mono rounded border border-hairline bg-canvas text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
            />
            <input
              type="text"
              value={ghSubdir}
              onChange={(e) => setGhSubdir(e.target.value)}
              placeholder="Subdirectory (optional)"
              className="sm:col-span-4 h-9 px-3 text-xs font-mono rounded border border-hairline bg-canvas text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
            />
            <button
              type="submit"
              disabled={ghLoading || !ghRepo.trim()}
              className="sm:col-span-2 h-9 px-3 rounded bg-primary text-on-primary text-xs font-medium inline-flex items-center justify-center gap-1.5 hover:opacity-90 disabled:opacity-40 transition-opacity whitespace-nowrap cursor-pointer"
            >
              {ghLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Import</span>
            </button>
          </form>

          {ghFeedback && (
            <div
              className={`px-3 py-2 rounded text-xs border ${
                ghFeedback.kind === 'ok'
                  ? 'border-success/40 bg-canvas text-success'
                  : 'border-error/40 bg-canvas text-error'
              }`}
            >
              {ghFeedback.text}
            </div>
          )}
        </section>

        <section className="space-y-3">
          <div>
            <h2 className="text-[15px] font-medium text-text">
              Custom public API MCPs
            </h2>
            <p className="text-xs text-muted mt-0.5">
              Connect read-only public JSON endpoints for live queries during coding and research runs.
            </p>
          </div>

          {customConnectors.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {customConnectors.map((conn) => (
                <div
                  key={conn.id}
                  className="p-4 rounded bg-panel border border-hairline flex flex-col gap-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <Globe className="w-3.5 h-3.5 text-muted shrink-0" />
                        <span className="text-[15px] font-medium text-text truncate">
                          {conn.name}
                        </span>
                      </div>
                      <div className="font-mono text-xs text-muted truncate">
                        {conn.endpointUrl}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={testingId === conn.id}
                        onClick={() => handleTestConnector(conn)}
                        className="h-8 px-2.5 rounded bg-canvas border border-hairline text-xs font-medium text-muted hover:text-text disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
                      >
                        {testingId === conn.id && <Loader2 className="w-3 h-3 animate-spin" />}
                        <span>Test</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleConnector(conn.id)}
                        className={`h-8 px-2.5 rounded border text-xs font-medium shrink-0 cursor-pointer ${
                          conn.enabled
                            ? 'bg-raised border-hairline text-success'
                            : 'bg-primary border-primary text-on-primary'
                        }`}
                      >
                        {conn.enabled ? 'Connected' : 'Connect'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteConnector(conn.id)}
                        title="Remove MCP"
                        className="w-8 h-8 rounded inline-flex items-center justify-center text-muted hover:text-error hover:bg-raised cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  {conn.lastMessage && (
                    <div
                      className={`font-mono text-[11px] truncate pt-2 border-t border-hairline ${
                        conn.lastStatus === 'error' ? 'text-error' : 'text-success'
                      }`}
                    >
                      {conn.lastMessage}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          <form
            onSubmit={handleAddCustom}
            className="rounded border border-hairline bg-panel p-4 space-y-2.5"
          >
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="MCP name (e.g. Open-Meteo)"
                className="sm:col-span-4 h-9 px-3 text-xs rounded border border-hairline bg-canvas text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
              />
              <input
                type="url"
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                placeholder="https://api.example.com/v1"
                className="sm:col-span-5 h-9 px-3 text-xs font-mono rounded border border-hairline bg-canvas text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
              />
              <button
                type="submit"
                className="sm:col-span-3 h-9 px-3 rounded bg-primary text-on-primary text-xs font-medium inline-flex items-center justify-center gap-1.5 hover:opacity-90 transition-opacity whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add MCP</span>
              </button>
            </div>
            <input
              type="text"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Short description of what this endpoint returns"
              className="w-full h-9 px-3 text-xs rounded border border-hairline bg-canvas text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
            />
            {formError && <p className="text-xs text-error">{formError}</p>}
          </form>
        </section>
      </div>
    </main>
  );
}
