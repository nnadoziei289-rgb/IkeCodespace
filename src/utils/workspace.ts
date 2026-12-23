import type {
  AgentRun,
  ModelConfig,
  ModelPreset,
  ProjectFile,
  WorkspaceArtifact,
  WorkspaceConnector,
  WorkspaceExportBundle,
  WorkspaceSkill,
  WorkspaceSubAgent,
  SubAgentToolPermission,
} from '../types';

const RUNS_KEY = 'gravity_workspace_runs_v2';
const ARTIFACTS_KEY = 'gravity_workspace_artifacts_v2';
const FILES_KEY = 'gravity_workspace_files_v2';
const SKILLS_KEY = 'gravity_workspace_skills_v2';
const SUB_AGENTS_KEY = 'gravity_workspace_subagents_v1';
const CONNECTORS_KEY = 'gravity_workspace_connectors_v2';
const THEME_KEY = 'gravity_workspace_theme_v1';

export function createStarterProjectFiles(): ProjectFile[] {
  const now = new Date().toISOString();
  return [
    {
      path: 'index.html',
      language: 'html',
      updatedAt: now,
      source: 'user',
      content: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Workspace App</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <main class="shell">
    <header class="topbar">
      <h1>Task Board</h1>
      <span id="count" class="count">0 open</span>
    </header>

    <form id="task-form" class="composer">
      <input id="task-input" type="text" placeholder="Add a coding task..." autocomplete="off" />
      <button type="submit">Add</button>
    </form>

    <ul id="task-list" class="list"></ul>
  </main>
  <script src="app.js"></script>
</body>
</html>`,
    },
    {
      path: 'styles.css',
      language: 'css',
      updatedAt: now,
      source: 'user',
      content: `* { box-sizing: border-box; }

body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  background: #f8fafc;
  color: #0f172a;
  padding: 40px 20px;
}

.shell {
  max-width: 520px;
  margin: 0 auto;
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 24px;
}

.topbar {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 18px;
}

h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.count {
  font-size: 12px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.composer {
  display: flex;
  gap: 8px;
  margin-bottom: 18px;
}

.composer input {
  flex: 1;
  padding: 9px 12px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  font-size: 14px;
}

.composer input:focus {
  outline: 2px solid #bfdbfe;
  border-color: #2563eb;
}

.composer button {
  padding: 9px 16px;
  background: #2563eb;
  color: #ffffff;
  border: none;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.composer button:hover {
  background: #1d4ed8;
}

.list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  font-size: 14px;
}

.item label {
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
}

.item.done span {
  text-decoration: line-through;
  color: #94a3b8;
}

.remove {
  background: transparent;
  border: none;
  color: #94a3b8;
  cursor: pointer;
  font-size: 12px;
}

.remove:hover {
  color: #dc2626;
}`,
    },
    {
      path: 'app.js',
      language: 'javascript',
      updatedAt: now,
      source: 'user',
      content: `const tasks = [
  { id: 1, text: 'Ask the agent to redesign or extend this app', done: false },
  { id: 2, text: 'Enable skills to guide coding style', done: true },
];

const form = document.getElementById('task-form');
const input = document.getElementById('task-input');
const list = document.getElementById('task-list');
const count = document.getElementById('count');

function render() {
  const openCount = tasks.filter((t) => !t.done).length;
  count.textContent = openCount + ' open';
  list.innerHTML = '';

  tasks.forEach((task) => {
    const li = document.createElement('li');
    li.className = task.done ? 'item done' : 'item';

    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = task.done;
    checkbox.addEventListener('change', () => {
      task.done = checkbox.checked;
      render();
    });

    const span = document.createElement('span');
    span.textContent = task.text;
    label.appendChild(checkbox);
    label.appendChild(span);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'remove';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', () => {
      const idx = tasks.findIndex((t) => t.id === task.id);
      if (idx !== -1) tasks.splice(idx, 1);
      render();
    });

    li.appendChild(label);
    li.appendChild(removeBtn);
    list.appendChild(li);
  });
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  tasks.unshift({ id: Date.now(), text, done: false });
  input.value = '';
  render();
});

render();`,
    },
    {
      path: 'README.md',
      language: 'markdown',
      updatedAt: now,
      source: 'user',
      content: `# IKECodespace Project Workspace

Edit files directly in the editor or ask the agent to inspect, refactor, and build features across multiple files.

## Included Files
- \`index.html\`: Entry document rendered in the Live Preview pane
- \`styles.css\`: Clean base stylesheet automatically linked in preview
- \`app.js\`: Interactive task board logic

Try asking the agent:
- "Add priority tags and localStorage persistence to this task board."
- "Import vitejs/vite docs or inspect files from a public GitHub repo."
- "Read Hacker News top 10 stories and save a formatted PDF digest."`,
    },
  ];
}

export function createDefaultSkills(): WorkspaceSkill[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'skill-frontend-architect',
      name: 'Frontend Architect',
      description: 'Builds responsive, accessible HTML/CSS/JS and React UIs with clean spacing and zero dead buttons.',
      triggers: ['ui', 'css', 'layout', 'design', 'app'],
      enabled: true,
      builtIn: true,
      updatedAt: now,
      instructions: `When building or updating UI files:
- Always write complete, working HTML, CSS, and JS without placeholders or stubs.
- Ensure every interactive button, form, and toggle has a real event handler.
- Favor crisp neutral surfaces, hairline 1px borders, strong WCAG AA contrast, and tabular numbers for counts.
- Use clean semantic HTML and keep CSS modular and responsive across desktop and mobile.`,
    },
    {
      id: 'skill-code-reviewer',
      name: 'Code Reviewer & Debugger',
      description: 'Audits project files for bugs, edge cases, XSS issues, and applies surgical fixes.',
      triggers: ['review', 'bug', 'fix', 'audit', 'refactor'],
      enabled: true,
      builtIn: true,
      updatedAt: now,
      instructions: `When reviewing or fixing code:
- Read the relevant files with read_project_file before making edits.
- Check for DOM/state bugs, unhandled empty states, XSS (prefer textContent over innerHTML for untrusted text), and broken edge cases.
- Summarize the exact root cause and every file modified.`,
    },
    {
      id: 'skill-research-pdf',
      name: 'Web Researcher & PDF Writer',
      description: 'Combines Google Search, URL reading, and Hacker News to compile cited briefs and PDF digests.',
      triggers: ['research', 'hacker news', 'pdf', 'summarize', 'report'],
      enabled: true,
      builtIn: true,
      updatedAt: now,
      instructions: `When researching topics or summarizing Hacker News:
- Always call fetch_hacker_news_top for Hacker News requests instead of inventing stories.
- Include exact source links, points, comments, and concise analytical takeaways.
- When asked for a PDF, call generate_pdf_report with clean, well-structured sections.`,
    },
    {
      id: 'skill-data-modeler',
      name: 'API & JSON Modeler',
      description: 'Designs typed schemas, REST client helpers, and clean JSON fixtures.',
      triggers: ['api', 'schema', 'json', 'typescript', 'data'],
      enabled: false,
      builtIn: true,
      updatedAt: now,
      instructions: `When working with APIs or data models:
- Prefer explicit, self-documenting field names and strict input validation.
- Handle HTTP errors, timeouts, and empty payloads gracefully.`,
    },
  ];
}

export const SUB_AGENT_PERMISSIONS: Array<{
  id: SubAgentToolPermission;
  label: string;
  description: string;
}> = [
  { id: 'project_read', label: 'Project Read', description: 'List, read, and search workspace files.' },
  { id: 'project_write', label: 'Project Write', description: 'Create, overwrite, and delete workspace files.' },
  { id: 'web_search', label: 'Web Search & URLs', description: 'Use Google Search and read public URLs.' },
  { id: 'hacker_news', label: 'Hacker News', description: 'Fetch live top/best/new/Show/Ask HN feeds.' },
  { id: 'github', label: 'GitHub Import', description: 'Pull public repository files into the workspace.' },
  { id: 'custom_http', label: 'Custom APIs', description: 'Query enabled read-only HTTP JSON connectors.' },
  { id: 'pdf_export', label: 'PDF Export', description: 'Compile downloadable formatted PDF reports.' },
];

export function createDefaultSubAgents(): WorkspaceSubAgent[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'subagent-researcher',
      slug: 'researcher',
      name: 'Researcher',
      description: 'Searches the web, reads URLs, fetches Hacker News stories, and queries public API connectors.',
      instructions: `You are the Researcher sub-agent. Gather verified, up-to-date facts using your assigned tools.
- Never fabricate URLs, statistics, quotes, or Hacker News stories.
- Cite exact titles, sources, links, scores, and dates when available.
- Return a concise, structured brief that the coordinator or another sub-agent can immediately use.`,
      toolPermissions: ['web_search', 'hacker_news', 'custom_http', 'project_read'],
      enabled: true,
      builtIn: true,
      updatedAt: now,
    },
    {
      id: 'subagent-coder',
      slug: 'coder',
      name: 'Coder',
      description: 'Reads, searches, writes, and refactors workspace files and imports public GitHub repos.',
      instructions: `You are the Coder sub-agent. Implement complete, working code inside the shared workspace.
- Always inspect existing files with list_project_files / read_project_file before making edits.
- Write clean, complete files without placeholders or dead buttons.
- Remember the live preview renders index.html with linked styles.css and app.js inlined.
- End with a short summary of every file you created, modified, or deleted.`,
      toolPermissions: ['project_read', 'project_write', 'github'],
      enabled: true,
      builtIn: true,
      updatedAt: now,
    },
    {
      id: 'subagent-reviewer',
      slug: 'reviewer',
      name: 'Reviewer',
      description: 'Read-only auditor that inspects code for bugs, security risks, edge cases, and UX issues.',
      instructions: `You are the Reviewer sub-agent (read-only). Audit the current workspace files thoroughly.
- Use list_project_files, read_project_file, and search_project_files to inspect real code.
- Look for logic bugs, XSS/innerHTML risks, missing error handling, broken DOM references, accessibility issues, and dead controls.
- Report concrete findings with file paths, line context, severity, and actionable fixes. Do not claim to have edited files.`,
      toolPermissions: ['project_read'],
      enabled: true,
      builtIn: true,
      updatedAt: now,
    },
    {
      id: 'subagent-writer',
      slug: 'writer',
      name: 'Report Writer',
      description: 'Synthesizes research findings or project docs into formatted, downloadable PDF reports.',
      instructions: `You are the Report Writer sub-agent. Turn provided context, research notes, or workspace files into clear executive briefs and PDF reports.
- When asked for a PDF, call generate_pdf_report with crisp headings, concise paragraphs, bullet takeaways, metadata, and source links.
- Verify any referenced numbers or links against the context passed to you or read from project files / web search.
- Return the generated filename, section count, and a brief summary.`,
      toolPermissions: ['pdf_export', 'project_read', 'web_search'],
      enabled: true,
      builtIn: true,
      updatedAt: now,
    },
  ];
}

export function createDefaultConnectors(): WorkspaceConnector[] {
  return [
    {
      id: 'conn-google-search',
      name: 'Google Search',
      description: 'Live web search grounding built into Gemini Helium.',
      kind: 'builtin',
      builtInId: 'google_search',
      enabled: true,
    },
    {
      id: 'conn-url-context',
      name: 'URL Reader',
      description: 'Reads public web pages and documentation URLs passed in prompts.',
      kind: 'builtin',
      builtInId: 'url_context',
      enabled: true,
    },
    {
      id: 'conn-hacker-news',
      name: 'Hacker News API',
      description: 'Fetches live top, best, new, Show HN, and Ask HN stories directly.',
      kind: 'builtin',
      builtInId: 'hacker_news',
      enabled: true,
    },
    {
      id: 'conn-github',
      name: 'GitHub Public Repos',
      description: 'Browse and import source files from public GitHub repositories into your coding workspace.',
      kind: 'builtin',
      builtInId: 'github',
      enabled: true,
    },
    {
      id: 'conn-pdf-export',
      name: 'PDF Report Engine',
      description: 'Compiles formatted multi-page downloadable PDF reports via server-side pdfkit.',
      kind: 'builtin',
      builtInId: 'pdf_export',
      enabled: true,
    },
  ];
}

export function loadStoredRuns(): AgentRun[] {
  try {
    const raw = localStorage.getItem(RUNS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveStoredRuns(runs: AgentRun[]): void {
  try {
    localStorage.setItem(RUNS_KEY, JSON.stringify(runs.slice(0, 60)));
  } catch {
  }
}

export function loadStoredArtifacts(): WorkspaceArtifact[] {
  try {
    const raw = localStorage.getItem(ARTIFACTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveStoredArtifacts(artifacts: WorkspaceArtifact[]): void {
  try {
    localStorage.setItem(ARTIFACTS_KEY, JSON.stringify(artifacts.slice(0, 60)));
  } catch {
  }
}

export function loadStoredProjectFiles(): ProjectFile[] {
  try {
    const raw = localStorage.getItem(FILES_KEY);
    if (!raw) return createStarterProjectFiles();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? parsed
      : createStarterProjectFiles();
  } catch {
    return createStarterProjectFiles();
  }
}

export function saveStoredProjectFiles(files: ProjectFile[]): void {
  try {
    localStorage.setItem(FILES_KEY, JSON.stringify(files.slice(0, 100)));
  } catch {
  }
}

export function loadStoredSkills(): WorkspaceSkill[] {
  try {
    const raw = localStorage.getItem(SKILLS_KEY);
    if (!raw) return createDefaultSkills();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? parsed
      : createDefaultSkills();
  } catch {
    return createDefaultSkills();
  }
}

export function saveStoredSkills(skills: WorkspaceSkill[]): void {
  try {
    localStorage.setItem(SKILLS_KEY, JSON.stringify(skills));
  } catch {
  }
}

export function loadStoredSubAgents(): WorkspaceSubAgent[] {
  try {
    const raw = localStorage.getItem(SUB_AGENTS_KEY);
    if (!raw) return createDefaultSubAgents();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? parsed
      : createDefaultSubAgents();
  } catch {
    return createDefaultSubAgents();
  }
}

export function saveStoredSubAgents(subAgents: WorkspaceSubAgent[]): void {
  try {
    localStorage.setItem(SUB_AGENTS_KEY, JSON.stringify(subAgents));
  } catch {
  }
}

export function loadStoredConnectors(): WorkspaceConnector[] {
  try {
    const raw = localStorage.getItem(CONNECTORS_KEY);
    if (!raw) return createDefaultConnectors();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? parsed
      : createDefaultConnectors();
  } catch {
    return createDefaultConnectors();
  }
}

export function saveStoredConnectors(connectors: WorkspaceConnector[]): void {
  try {
    localStorage.setItem(CONNECTORS_KEY, JSON.stringify(connectors));
  } catch {
  }
}

export function loadStoredTheme(): 'light' | 'dark' {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function saveStoredTheme(theme: 'light' | 'dark'): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
  }
}

const MODEL_CONFIG_KEY = 'gravity_workspace_model_v1';

export const MODEL_PRESETS: ModelPreset[] = [
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    mode: 'model',
    tier: 'free',
    description: 'Default free-tier model for fast coding, research, and tool calling.',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    mode: 'model',
    tier: 'free',
    description: 'Ultra-lightweight model optimized for low-latency turns.',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    mode: 'model',
    tier: 'paid',
    description: 'Fast Flash-class model for extended coding and agentic loops.',
  },
  {
    id: 'gemini-4-argon',
    label: 'Gemini 4 Argon',
    mode: 'model',
    tier: 'paid',
    description: 'Efficient frontier reasoning model with balanced token spend.',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    mode: 'model',
    tier: 'paid',
    description: 'High-capability coding, math, and multi-file refactoring model.',
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    mode: 'model',
    tier: 'paid',
    description: 'Deepest reasoning model for complex debugging and architecture.',
  },
  {
    id: 'antigravity-preview-09-2026',
    label: 'Antigravity Managed Agent',
    mode: 'agent',
    tier: 'paid',
    description: 'Google-hosted remote Linux sandbox agent (requires paid API key).',
  },
];

export const DEFAULT_MODEL_CONFIG: ModelConfig = {
  id: 'gemini-helium',
  label: 'Gemini Helium',
  mode: 'model',
  thinkingLevel: 'auto',
};

export function loadStoredModelConfig(): ModelConfig {
  try {
    const raw = localStorage.getItem(MODEL_CONFIG_KEY);
    if (!raw) return DEFAULT_MODEL_CONFIG;
    const parsed = JSON.parse(raw) as Partial<ModelConfig>;
    if (typeof parsed.id === 'string' && parsed.id.trim()) {
      return {
        id: parsed.id.trim(),
        label: typeof parsed.label === 'string' && parsed.label.trim() ? parsed.label.trim() : parsed.id.trim(),
        mode: parsed.mode === 'agent' ? 'agent' : 'model',
        thinkingLevel:
          parsed.thinkingLevel === 'minimal' ||
          parsed.thinkingLevel === 'low' ||
          parsed.thinkingLevel === 'medium' ||
          parsed.thinkingLevel === 'high' ||
          parsed.thinkingLevel === 'xhigh'
            ? parsed.thinkingLevel
            : 'auto',
      };
    }
    return DEFAULT_MODEL_CONFIG;
  } catch {
    return DEFAULT_MODEL_CONFIG;
  }
}

export function saveStoredModelConfig(config: ModelConfig): void {
  try {
    localStorage.setItem(MODEL_CONFIG_KEY, JSON.stringify(config));
  } catch {
  }
}

export function detectFileLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'ts':
    case 'tsx':
      return 'typescript';
    case 'js':
    case 'jsx':
    case 'mjs':
      return 'javascript';
    case 'html':
    case 'htm':
      return 'html';
    case 'css':
    case 'scss':
      return 'css';
    case 'json':
      return 'json';
    case 'md':
      return 'markdown';
    case 'py':
      return 'python';
    case 'sql':
      return 'sql';
    default:
      return 'plaintext';
  }
}

export function buildPreviewSrcDoc(files: ProjectFile[]): string {
  const htmlFile =
    files.find((f) => f.path === 'index.html') ??
    files.find((f) => f.path.endsWith('.html'));

  if (!htmlFile) {
    return `<!doctype html><html><body style="font-family:sans-serif;padding:24px;color:#475569">No <code>index.html</code> found in the workspace. Create one or ask the agent to build a web app.</body></html>`;
  }

  let doc = htmlFile.content;

  doc = doc.replace(
    /<link\s+[^>]*href=["'](?:\.\/)?([^"']+\.css)["'][^>]*>/gi,
    (match, href: string) => {
      const target = files.find((f) => f.path === href || f.path.endsWith(`/${href}`));
      if (!target) return match;
      return `<style>${target.content}</style>`;
    },
  );

  doc = doc.replace(
    /<script\s+[^>]*src=["'](?:\.\/)?([^"']+\.js)["'][^>]*>\s*<\/script>/gi,
    (match, src: string) => {
      const target = files.find((f) => f.path === src || f.path.endsWith(`/${src}`));
      if (!target) return match;
      const safeJs = target.content.replace(/<\/script>/gi, '<\\/script>');
      return `<script>${safeJs}</script>`;
    },
  );

  return doc;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatRelativeTime(isoOrUnix: string | number): string {
  const ts =
    typeof isoOrUnix === 'number'
      ? isoOrUnix * 1000
      : new Date(isoOrUnix).getTime();
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export function formatClockTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to encode file'));
    reader.readAsDataURL(blob);
  });
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadProjectFile(file: ProjectFile): void {
  const filename = file.path.split('/').pop() || file.path;
  triggerDownload(new Blob([file.content], { type: 'text/plain;charset=utf-8' }), filename);
}

export function downloadArtifact(artifact: WorkspaceArtifact): void {
  if (artifact.kind === 'pdf' && artifact.base64Data) {
    triggerDownload(base64ToBlob(artifact.base64Data, 'application/pdf'), artifact.filename);
    return;
  }
  triggerDownload(
    new Blob([artifact.content ?? ''], {
      type: artifact.mimeType || 'text/plain;charset=utf-8',
    }),
    artifact.filename,
  );
}

export function exportWorkspaceBundle(bundle: {
  runs: AgentRun[];
  artifacts: WorkspaceArtifact[];
  projectFiles: ProjectFile[];
  skills: WorkspaceSkill[];
  subAgents?: WorkspaceSubAgent[];
  connectors: WorkspaceConnector[];
  modelConfig?: ModelConfig;
}): void {
  const payload: WorkspaceExportBundle = {
    version: 4,
    exportedAt: new Date().toISOString(),
    ...bundle,
  };
  const dateStamp = new Date().toISOString().slice(0, 10);
  triggerDownload(
    new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' }),
    `ikecodespace-backup-${dateStamp}.json`,
  );
}

export function parseWorkspaceBundle(rawText: string): WorkspaceExportBundle {
  const parsed = JSON.parse(rawText) as Partial<WorkspaceExportBundle>;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid workspace bundle format.');
  }
  return {
    version: Number(parsed.version ?? 4),
    exportedAt: String(parsed.exportedAt ?? new Date().toISOString()),
    runs: Array.isArray(parsed.runs) ? parsed.runs : [],
    artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts : [],
    projectFiles: Array.isArray(parsed.projectFiles) ? parsed.projectFiles : undefined,
    skills: Array.isArray(parsed.skills) ? parsed.skills : undefined,
    subAgents: Array.isArray(parsed.subAgents) ? parsed.subAgents : undefined,
    connectors: Array.isArray(parsed.connectors) ? parsed.connectors : undefined,
    modelConfig: parsed.modelConfig && typeof parsed.modelConfig === 'object' ? parsed.modelConfig : undefined,
  };
}
