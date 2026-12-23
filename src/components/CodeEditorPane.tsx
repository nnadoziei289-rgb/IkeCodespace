import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FilePlus2,
  FileText,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import type { ProjectFile, WorkspaceArtifact } from '../types';
import {
  buildPreviewSrcDoc,
  detectFileLanguage,
  downloadArtifact,
  downloadProjectFile,
  formatBytes,
} from '../utils/workspace';

interface CodeEditorPaneProps {
  files: ProjectFile[];
  artifacts: WorkspaceArtifact[];
  activeFilePath: string | null;
  activeArtifactId: string | null;
  mode: 'code' | 'preview' | 'artifact';
  mobilePane?: 'files' | 'editor' | 'agent';
  onModeChange: (mode: 'code' | 'preview' | 'artifact') => void;
  onSelectFile: (path: string) => void;
  onSelectArtifact: (id: string) => void;
  onSaveFile: (path: string, content: string) => void;
  onDeleteFile: (path: string) => void;
  onDeleteArtifact: (id: string) => void;
  onResetProject: () => void;
  onMobilePaneSelect?: (pane: 'files' | 'editor' | 'agent') => void;
}

export function CodeEditorPane({
  files,
  artifacts,
  activeFilePath,
  activeArtifactId,
  mode,
  mobilePane = 'editor',
  onModeChange,
  onSelectFile,
  onSelectArtifact,
  onSaveFile,
  onDeleteFile,
  onDeleteArtifact,
  onResetProject,
  onMobilePaneSelect,
}: CodeEditorPaneProps) {
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFilePath, setNewFilePath] = useState('');
  const [copied, setCopied] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [previewKey, setPreviewKey] = useState(0);
  const [draft, setDraft] = useState('');
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const sortedFiles = useMemo(
    () => [...files].sort((a, b) => a.path.localeCompare(b.path)),
    [files],
  );

  const activeFile = useMemo(
    () => sortedFiles.find((f) => f.path === activeFilePath) ?? sortedFiles[0] ?? null,
    [sortedFiles, activeFilePath],
  );

  const activeArtifact = useMemo(
    () => artifacts.find((a) => a.id === activeArtifactId) ?? artifacts[0] ?? null,
    [artifacts, activeArtifactId],
  );

  useEffect(() => {
    setDraft(activeFile?.content ?? '');
  }, [activeFile?.path, activeFile?.content]);

  const previewSrcDoc = useMemo(() => buildPreviewSrcDoc(files), [files]);

  const lineCount = useMemo(() => Math.max(1, draft.split('\n').length), [draft]);

  const isDirty = Boolean(activeFile && draft !== activeFile.content);

  const handleSave = () => {
    if (!activeFile) return;
    onSaveFile(activeFile.path, draft);
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 1200);
  };

  const handleCreateFile = () => {
    const cleaned = newFilePath.trim().replace(/^\/+/, '');
    if (!cleaned) return;
    const starter = cleaned.endsWith('.html')
      ? '<!DOCTYPE html>\n<html>\n<body>\n  <h1>Hello</h1>\n</body>\n</html>'
      : cleaned.endsWith('.json')
        ? '{\n  \n}'
        : '';
    onSaveFile(cleaned, starter);
    onSelectFile(cleaned);
    onModeChange('code');
    onMobilePaneSelect?.('editor');
    setNewFilePath('');
    setNewFileOpen(false);
  };

  const handleUploadLocal = async (e: ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files;
    e.target.value = '';
    if (!selected || selected.length === 0) return;
    for (const file of Array.from(selected).slice(0, 8)) {
      const content = await file.text();
      onSaveFile(file.name, content);
      onSelectFile(file.name);
    }
    onModeChange('code');
    onMobilePaneSelect?.('editor');
  };

  const handleCopy = async () => {
    if (!activeFile) return;
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
    }
  };

  const handleEditorKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      handleSave();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = `${draft.slice(0, start)}  ${draft.slice(end)}`;
      setDraft(next);
      window.requestAnimationFrame(() => {
        target.selectionStart = target.selectionEnd = start + 2;
      });
    }
  };

  const showFilesPane = mobilePane === 'files';
  const showEditorPane = mobilePane === 'editor';

  return (
    <div className="flex flex-1 min-w-0 min-h-0 bg-canvas">
      <aside
        aria-label="File explorer"
        className={`${
          showFilesPane ? 'flex' : 'hidden'
        } lg:flex w-full lg:w-[220px] shrink-0 bg-panel flex-col justify-between min-h-0 lg:border-r border-hairline`}
      >
        <div className="flex flex-col min-h-0 flex-1 overflow-y-auto">
          <div className="h-12 px-4 border-b border-hairline flex items-center justify-between shrink-0">
            <span className="text-xs font-medium text-muted">Files</span>
            <div className="flex items-center gap-1">
              <input
                ref={uploadInputRef}
                type="file"
                multiple
                onChange={handleUploadLocal}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => setNewFileOpen((v) => !v)}
                aria-label="New file"
                title="New file"
                className="w-7 h-7 inline-flex items-center justify-center rounded text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
              >
                <FilePlus2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                aria-label="Upload file"
                title="Upload file"
                className="w-7 h-7 inline-flex items-center justify-center rounded text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
              >
                <Upload className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onResetProject}
                aria-label="Reset workspace"
                title="Reset starter files"
                className="w-7 h-7 inline-flex items-center justify-center rounded text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
            </div>
          </div>

          {newFileOpen && (
            <div className="p-2 border-b border-hairline flex items-center gap-1.5 bg-canvas">
              <input
                type="text"
                autoFocus
                value={newFilePath}
                onChange={(e) => setNewFilePath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCreateFile();
                  if (e.key === 'Escape') setNewFileOpen(false);
                }}
                placeholder="src/helper.js"
                className="min-w-0 flex-1 h-8 px-2.5 text-xs font-mono rounded border border-hairline bg-panel text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
              />
              <button
                type="button"
                onClick={handleCreateFile}
                className="h-8 px-2.5 text-xs font-medium rounded bg-primary text-on-primary hover:opacity-90 cursor-pointer shrink-0"
              >
                Add
              </button>
            </div>
          )}

          <ul className="p-2 flex flex-col gap-0.5">
            {sortedFiles.map((file) => {
              const selected = mode !== 'artifact' && activeFile?.path === file.path;
              const dirty = activeFile?.path === file.path && isDirty;
              return (
                <li
                  key={file.path}
                  className={`group flex items-center gap-1 rounded px-2.5 py-2 transition-colors ${
                    selected
                      ? 'bg-raised text-text'
                      : 'text-muted hover:text-text hover:bg-raised'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectFile(file.path);
                      if (mode === 'artifact') onModeChange('code');
                      onMobilePaneSelect?.('editor');
                    }}
                    className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <FileCode2 className="w-4 h-4 shrink-0 opacity-80" />
                    <span className="truncate font-mono text-xs">{file.path}</span>
                  </button>
                  {dirty ? (
                    <span
                      title="Unsaved changes"
                      className="text-warning text-[10px] leading-none shrink-0"
                    >
                      ●
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onDeleteFile(file.path)}
                      title={`Delete ${file.path}`}
                      className="p-0.5 text-muted hover:text-error opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>

        <div className="border-t border-hairline shrink-0">
          <div className="px-4 py-2.5 border-b border-hairline flex items-center justify-between">
            <span className="text-xs font-medium text-muted">Reports</span>
            <span className="font-mono text-xs text-muted tabular-nums">
              {artifacts.length}
            </span>
          </div>
          {artifacts.length === 0 ? (
            <p className="px-4 py-3 text-xs text-muted">No reports yet</p>
          ) : (
            <ul className="p-2 flex flex-col gap-0.5 max-h-[180px] overflow-y-auto">
              {artifacts.map((art) => {
                const selected = mode === 'artifact' && activeArtifact?.id === art.id;
                return (
                  <li
                    key={art.id}
                    className={`group flex items-center gap-1 rounded px-2.5 py-2 transition-colors ${
                      selected
                        ? 'bg-raised text-text'
                        : 'text-muted hover:text-text hover:bg-raised'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectArtifact(art.id);
                        onModeChange('artifact');
                        onMobilePaneSelect?.('editor');
                      }}
                      className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <FileText className="w-4 h-4 shrink-0 opacity-80" />
                      <span className="truncate font-mono text-xs">{art.filename}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteArtifact(art.id)}
                      title={`Delete ${art.filename}`}
                      className="p-0.5 text-muted hover:text-error opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>

      <section
        aria-label="Editor and preview"
        className={`${
          showEditorPane ? 'flex' : 'hidden'
        } lg:flex flex-1 min-w-0 min-h-0 flex-col bg-canvas lg:border-r border-hairline`}
      >
        <div className="h-12 shrink-0 px-4 bg-panel border-b border-hairline flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div
              role="tablist"
              aria-label="Center view mode"
              className="inline-flex items-center p-0.5 bg-canvas border border-hairline rounded shrink-0"
            >
              {(['code', 'preview', 'artifact'] as const).map((tab) => {
                const active = mode === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => onModeChange(tab)}
                    className={`px-3 py-1 rounded-[4px] text-xs font-medium capitalize transition-colors cursor-pointer ${
                      active
                        ? 'bg-raised text-text'
                        : 'text-muted hover:text-text'
                    }`}
                  >
                    {tab}
                  </button>
                );
              })}
            </div>

            <div className="hidden sm:flex items-center gap-2 min-w-0">
              <span className="font-mono text-[13px] text-text truncate">
                {mode === 'artifact' && activeArtifact
                  ? activeArtifact.filename
                  : activeFile?.path ?? 'No file'}
              </span>
              {mode !== 'artifact' && isDirty && (
                <span className="text-xs font-medium text-warning shrink-0">
                  Unsaved
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {mode === 'code' && activeFile && (
              <>
                <button
                  type="button"
                  onClick={handleSave}
                  className={`h-8 px-2.5 rounded border text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    isDirty
                      ? 'bg-primary text-on-primary border-primary hover:opacity-90'
                      : 'bg-raised text-text border-hairline hover:bg-panel'
                  }`}
                >
                  {savedFlash ? (
                    <Check className="w-3.5 h-3.5 text-success" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>{savedFlash ? 'Saved' : 'Save'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopy}
                  title="Copy file"
                  className="h-8 px-2.5 rounded text-xs font-medium text-muted hover:text-text hover:bg-raised inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-success" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span className="hidden sm:inline">{copied ? 'Copied' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadProjectFile({ ...activeFile, content: draft })}
                  title="Download file"
                  className="w-8 h-8 rounded text-muted hover:text-text hover:bg-raised inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            {mode === 'preview' && (
              <button
                type="button"
                onClick={() => setPreviewKey((k) => k + 1)}
                title="Reload preview"
                className="h-8 px-2.5 rounded bg-raised border border-hairline text-xs font-medium text-text hover:bg-panel inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Reload</span>
              </button>
            )}
            {mode === 'artifact' && activeArtifact && (
              <button
                type="button"
                onClick={() => downloadArtifact(activeArtifact)}
                className="h-8 px-3 rounded bg-primary text-on-primary text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download</span>
              </button>
            )}
          </div>
        </div>

        {mode === 'preview' ? (
          <iframe
            key={previewKey}
            title="Live Workspace Preview"
            sandbox="allow-scripts allow-forms"
            srcDoc={previewSrcDoc}
            className="flex-1 w-full bg-white border-0"
          />
        ) : mode === 'artifact' ? (
          !activeArtifact ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-2 bg-canvas">
              <FileText className="w-6 h-6 text-muted" />
              <p className="text-sm font-medium text-text">No report selected</p>
              <p className="text-xs text-muted max-w-xs">
                Ask the agent or Report Writer sub-agent to generate a PDF report, or export a snapshot from Live Feed.
              </p>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-6 bg-canvas">
              <div className="max-w-2xl mx-auto bg-panel border border-hairline rounded p-6 flex flex-col gap-4">
                <div className="flex items-center justify-between gap-3 border-b border-hairline pb-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="w-4 h-4 text-muted shrink-0" />
                    <span className="font-mono text-[13px] text-text truncate">
                      {activeArtifact.filename}
                    </span>
                  </div>
                  <span className="font-mono text-xs text-muted tabular-nums shrink-0">
                    {formatBytes(activeArtifact.sizeBytes)}
                    {activeArtifact.subAgentName ? ` · via ${activeArtifact.subAgentName}` : ''}
                  </span>
                </div>
                <div className="space-y-1">
                  <h2 className="text-lg font-semibold text-text">
                    {activeArtifact.title}
                  </h2>
                  {activeArtifact.subtitle && (
                    <p className="text-sm text-muted">{activeArtifact.subtitle}</p>
                  )}
                </div>
                {activeArtifact.pdfSections?.map((section, idx) => (
                  <div
                    key={idx}
                    className="border border-hairline rounded p-3.5 bg-raised flex flex-col gap-1.5"
                  >
                    <h3 className="text-sm font-medium text-text">{section.heading}</h3>
                    {section.meta && (
                      <span className="font-mono text-xs text-muted">{section.meta}</span>
                    )}
                    <p className="text-sm leading-relaxed text-muted">{section.body}</p>
                    {section.bullets && section.bullets.length > 0 && (
                      <ul className="pl-4 list-disc text-sm text-muted space-y-0.5">
                        {section.bullets.map((b, i) => (
                          <li key={i}>{b}</li>
                        ))}
                      </ul>
                    )}
                    {section.link && /^https?:\/\//i.test(section.link) && (
                      <a
                        href={section.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-xs text-agent-active hover:underline break-all mt-1"
                      >
                        <span>{section.link}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )
        ) : !activeFile ? (
          <div className="flex-1 flex items-center justify-center p-6 text-xs text-muted bg-code-bg">
            Create a file or ask the agent to write code into this workspace.
          </div>
        ) : (
          <div className="flex-1 flex min-h-0 overflow-auto bg-code-bg text-code-text font-mono text-[13px] leading-6">
            <div
              aria-hidden="true"
              className="select-none text-right pr-3 pl-4 py-4 text-code-muted bg-code-bg border-r border-code-hairline shrink-0 tabular-nums text-xs leading-6"
            >
              {Array.from({ length: lineCount }).map((_, idx) => (
                <div key={idx}>{idx + 1}</div>
              ))}
            </div>
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleEditorKeyDown}
              spellCheck={false}
              data-language={detectFileLanguage(activeFile.path)}
              className="flex-1 min-w-[280px] p-4 bg-transparent text-code-text focus:outline-none resize-none leading-6 font-mono text-[13px] whitespace-pre"
            />
          </div>
        )}
      </section>
    </div>
  );
}
