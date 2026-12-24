import type { ProjectFile } from '../types';
import { estimateTokens } from './workspace';

export interface FileDependencyInfo {
  path: string;
  imports: string[];
  symbols: string[];
  tokens: number;
}

const RESOLVE_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.json', '.py'];

function normalizePath(baseDir: string, spec: string): string {
  const combined = spec.startsWith('/') ? spec.slice(1) : baseDir ? `${baseDir}/${spec}` : spec;
  const parts: string[] = [];
  for (const part of combined.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

function resolveImportPath(fromPath: string, spec: string, allPaths: Set<string>): string | null {
  if (!spec || spec.startsWith('http://') || spec.startsWith('https://') || spec.startsWith('data:')) {
    return null;
  }
  const cleanSpec = spec.replace(/[?#].*$/, '').trim();
  if (!cleanSpec) return null;

  const isRelative = cleanSpec.startsWith('./') || cleanSpec.startsWith('../') || cleanSpec.startsWith('/');
  const dir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '';
  const candidate = isRelative ? normalizePath(dir, cleanSpec) : cleanSpec;

  if (allPaths.has(candidate)) return candidate;
  for (const ext of RESOLVE_EXTS) {
    if (allPaths.has(`${candidate}${ext}`)) return `${candidate}${ext}`;
    if (allPaths.has(`${candidate}/index${ext}`)) return `${candidate}/index${ext}`;
  }
  if (!isRelative) {
    const suffix = `/${candidate}`;
    for (const p of allPaths) {
      if (p === candidate || p.endsWith(suffix)) return p;
    }
  }
  return null;
}

export function extractImports(content: string): string[] {
  const specs = new Set<string>();
  const patterns = [
    /\bimport\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bexport\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)['"]([^'"]+)['"]/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /<script[^>]+src=['"]([^'"]+)['"]/gi,
    /<link[^>]+href=['"]([^'"]+)['"]/gi,
    /@import\s+(?:url\()?['"]([^'"]+)['"]\)?/gi,
    /^\s*from\s+([a-zA-Z0-9_.]+)\s+import\b/gm,
  ];
  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(content)) !== null) {
      if (match[1]) specs.add(match[1]);
    }
  }
  return Array.from(specs);
}

export function extractSymbols(content: string): string[] {
  const symbols = new Set<string>();
  const patterns = [
    /\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|const|let|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/g,
    /\b(?:function|class|interface|type|def)\s+([A-Za-z_][A-Za-z0-9_]*)/g,
  ];
  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(content)) !== null) {
      if (match[1] && match[1].length >= 2) symbols.add(match[1]);
      if (symbols.size >= 32) break;
    }
    if (symbols.size >= 32) break;
  }
  return Array.from(symbols);
}

export function analyzeProjectDependencies(files: ProjectFile[]): Map<string, FileDependencyInfo> {
  const pathSet = new Set(files.map((f) => f.path));
  const map = new Map<string, FileDependencyInfo>();
  for (const file of files) {
    const rawImports = extractImports(file.content);
    const resolved = Array.from(
      new Set(
        rawImports
          .map((spec) => resolveImportPath(file.path, spec, pathSet))
          .filter((p): p is string => Boolean(p) && p !== file.path),
      ),
    );
    map.set(file.path, {
      path: file.path,
      imports: resolved,
      symbols: extractSymbols(file.content),
      tokens: estimateTokens(file.content),
    });
  }
  return map;
}

export function autoBundleRelevantFiles(params: {
  files: ProjectFile[];
  activeFilePath?: string | null;
  prompt?: string;
  maxDepth?: number;
  maxFiles?: number;
}): string[] {
  const { files, activeFilePath, prompt = '', maxDepth = 2, maxFiles = 10 } = params;
  if (files.length === 0) return [];

  const deps = analyzeProjectDependencies(files);
  const reverseDeps = new Map<string, string[]>();
  for (const info of deps.values()) {
    for (const target of info.imports) {
      const list = reverseDeps.get(target) ?? [];
      list.push(info.path);
      reverseDeps.set(target, list);
    }
  }

  const promptLower = prompt.toLowerCase();
  const promptWords = new Set(
    promptLower
      .split(/[^a-z0-9_.-]+/)
      .filter((w) => w.length >= 3),
  );

  const selected: string[] = [];
  const visited = new Set<string>();
  const queue: Array<{ path: string; depth: number }> = [];

  if (activeFilePath && deps.has(activeFilePath)) {
    queue.push({ path: activeFilePath, depth: 0 });
  }

  for (const file of files) {
    const lowerPath = file.path.toLowerCase();
    const baseName = lowerPath.split('/').pop() ?? lowerPath;
    const info = deps.get(file.path);
    const pathHit = promptLower.includes(lowerPath) || promptWords.has(baseName);
    const symbolHit = info?.symbols.some((sym) => promptWords.has(sym.toLowerCase()));
    if (pathHit || symbolHit) {
      queue.push({ path: file.path, depth: 0 });
    }
  }

  while (queue.length > 0 && selected.length < maxFiles) {
    const current = queue.shift()!;
    if (visited.has(current.path)) continue;
    visited.add(current.path);
    selected.push(current.path);

    if (current.depth >= maxDepth) continue;
    const info = deps.get(current.path);
    if (info) {
      for (const imp of info.imports) {
        if (!visited.has(imp)) queue.push({ path: imp, depth: current.depth + 1 });
      }
    }
    for (const caller of reverseDeps.get(current.path) ?? []) {
      if (!visited.has(caller)) queue.push({ path: caller, depth: current.depth + 1 });
    }
  }

  if (selected.length === 0 && activeFilePath && deps.has(activeFilePath)) {
    selected.push(activeFilePath);
  }
  return selected;
}

export function buildBundledContextBlock(files: ProjectFile[], selectedPaths: string[]): string {
  const chosen = files.filter((f) => selectedPaths.includes(f.path));
  if (chosen.length === 0) return '';
  const blocks = chosen.map(
    (f) => `### Bundled file: ${f.path} (${f.language})\n\`\`\`${f.language}\n${f.content}\n\`\`\``,
  );
  return `Bundled project context (${chosen.length} files via AST/tree selector):\n\n${blocks.join('\n\n')}`;
}
