import { FileCode2, Search, Sparkles, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ProjectFile } from '../types';
import { analyzeProjectDependencies, autoBundleRelevantFiles } from '../utils/contextBundler';
import { formatTokenCount } from '../utils/workspace';

interface FileContextPickerProps {
  files: ProjectFile[];
  selectedPaths: string[];
  activeFilePath?: string | null;
  promptHint?: string;
  onChange: (paths: string[]) => void;
  onClose: () => void;
}

export function FileContextPicker({
  files,
  selectedPaths,
  activeFilePath,
  promptHint = '',
  onChange,
  onClose,
}: FileContextPickerProps) {
  const [query, setQuery] = useState('');
  const [depth, setDepth] = useState<1 | 2>(2);

  const depMap = useMemo(() => analyzeProjectDependencies(files), [files]);

  const sorted = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...files]
      .sort((a, b) => a.path.localeCompare(b.path))
      .filter((f) => {
        if (!q) return true;
        const info = depMap.get(f.path);
        return (
          f.path.toLowerCase().includes(q) ||
          Boolean(info?.symbols.some((s) => s.toLowerCase().includes(q)))
        );
      });
  }, [files, query, depMap]);

  const totalTokens = useMemo(() => {
    const set = new Set(selectedPaths);
    let sum = 0;
    for (const f of files) {
      if (set.has(f.path)) sum += depMap.get(f.path)?.tokens ?? 0;
    }
    return sum;
  }, [files, selectedPaths, depMap]);

  const togglePath = (path: string) => {
    if (selectedPaths.includes(path)) {
      onChange(selectedPaths.filter((p) => p !== path));
    } else {
      onChange([...selectedPaths, path]);
    }
  };

  const handleAutoBundle = () => {
    const bundled = autoBundleRelevantFiles({
      files,
      activeFilePath,
      prompt: promptHint,
      maxDepth: depth,
      maxFiles: 12,
    });
    onChange(bundled);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-canvas/75 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="file-picker-title"
        style={{ boxShadow: 'var(--modal-shadow)' }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[82vh] flex flex-col rounded-md border border-hairline bg-panel overflow-hidden"
      >
        <header className="h-12 px-4 border-b border-hairline flex items-center justify-between gap-2 shrink-0">
          <h2 id="file-picker-title" className="text-sm font-semibold text-text">
            Bundle project context (AST & tree)
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-md inline-flex items-center justify-center text-muted hover:text-text hover:bg-raised cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="p-3 border-b border-hairline flex flex-wrap items-center gap-2 bg-canvas shrink-0">
          <div className="relative flex-1 min-w-[160px]">
            <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter files or symbols..."
              className="w-full h-8 pl-8 pr-2.5 text-xs rounded-md border border-hairline bg-panel text-text placeholder:text-muted focus:outline-none focus:border-focus-ring"
            />
          </div>
          <select
            aria-label="AST import depth"
            value={depth}
            onChange={(e) => setDepth(Number(e.target.value) === 1 ? 1 : 2)}
            className="h-8 px-2 rounded-md border border-hairline bg-panel text-xs text-text focus:outline-none"
          >
            <option value={1}>1 hop</option>
            <option value={2}>2 hops</option>
          </select>
          <button
            type="button"
            onClick={handleAutoBundle}
            className="h-8 px-2.5 rounded-md bg-primary text-on-primary text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Auto-bundle</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-hairline">
          {sorted.length === 0 ? (
            <p className="p-6 text-center text-xs text-muted">No matching project files.</p>
          ) : (
            sorted.map((file) => {
              const info = depMap.get(file.path);
              const checked = selectedPaths.includes(file.path);
              return (
                <label
                  key={file.path}
                  className={`px-4 py-2.5 flex items-center justify-between gap-3 text-xs cursor-pointer transition-colors ${
                    checked ? 'bg-raised' : 'hover:bg-raised/60'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => togglePath(file.path)}
                      className="w-3.5 h-3.5 accent-agent-active shrink-0"
                    />
                    <FileCode2 className="w-3.5 h-3.5 text-muted shrink-0" />
                    <span className="min-w-0">
                      <span className="block font-mono text-text truncate">{file.path}</span>
                      {info && (info.imports.length > 0 || info.symbols.length > 0) && (
                        <span className="block text-[10px] text-muted truncate">
                          {info.imports.length > 0 ? `${info.imports.length} imports` : ''}
                          {info.imports.length > 0 && info.symbols.length > 0 ? ' | ' : ''}
                          {info.symbols.length > 0 ? `${info.symbols.slice(0, 3).join(', ')}` : ''}
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="font-mono text-[11px] text-muted tabular-nums shrink-0">
                    ~{formatTokenCount(info?.tokens ?? 0)}
                  </span>
                </label>
              );
            })
          )}
        </div>

        <footer className="h-12 px-4 border-t border-hairline bg-canvas flex items-center justify-between gap-3 shrink-0">
          <div className="text-[11px] font-mono text-muted tabular-nums">
            {selectedPaths.length} selected | ~{formatTokenCount(totalTokens)} tokens
          </div>
          <div className="flex items-center gap-2">
            {selectedPaths.length > 0 && (
              <button
                type="button"
                onClick={() => onChange([])}
                className="h-8 px-2.5 rounded-md text-xs text-muted hover:text-text hover:bg-raised cursor-pointer"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3 rounded-md bg-primary text-on-primary text-xs font-medium hover:opacity-90 cursor-pointer"
            >
              Done
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
