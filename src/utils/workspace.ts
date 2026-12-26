import type {
  AgentRun,
  ModelConfig,
  ModelPreset,
  PersonaPreset,
  ProjectFile,
  SavedDiffRecord,
  UsageQuotaConfig,
  UsageRecord,
  VibecodeToolLink,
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
const SUB_AGENTS_KEY = 'gravity_workspace_subagents_v3';
const PERSONAS_KEY = 'gravity_workspace_personas_v1';
const CONNECTORS_KEY = 'gravity_workspace_connectors_v2';
const THEME_KEY = 'gravity_workspace_theme_v1';
const CODING_FILES_KEY = 'gravity_coding_space_files_v1';
const CODING_RUNS_KEY = 'gravity_coding_space_runs_v1';
const TOOL_LINKS_KEY = 'gravity_vibecode_tool_links_v1';
const QUOTA_CONFIG_KEY = 'gravity_quota_config_v1';
const DYNAMIC_MCP_KEY = 'gravity_dynamic_mcp_routing_v1';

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

export const MAX_SIMULTANEOUS_AGENTS_PER_MODEL = 2;

export function getTokenPoolId(modelId: string): string {
  const lower = (modelId || '').trim().toLowerCase();
  if (!lower || lower === 'local-openai-compat') {
    return lower === 'local-openai-compat' ? 'local_openai_compat' : 'google_ai_studio';
  }
  if (lower.includes('/')) {
    const org = lower.split('/')[0] || 'openrouter';
    if (org === 'google' && lower.includes('gemma')) return 'openrouter:gemma';
    return `openrouter:${org}`;
  }
  // All direct Google Gemini / Antigravity / Deep Research models share the Google AI Studio token pool
  return 'google_ai_studio';
}

export function getTokenPoolLabel(modelId: string): string {
  const pool = getTokenPoolId(modelId);
  switch (pool) {
    case 'google_ai_studio':
      return 'Google AI Studio pool';
    case 'local_openai_compat':
      return 'Local endpoint pool';
    case 'openrouter:z-ai':
      return 'OpenRouter Z.AI pool';
    case 'openrouter:nvidia':
      return 'OpenRouter NVIDIA pool';
    case 'openrouter:prime-intellect':
      return 'OpenRouter INTELLECT pool';
    case 'openrouter:gemma':
      return 'OpenRouter Gemma pool';
    default:
      return pool.startsWith('openrouter:')
        ? `OpenRouter ${pool.slice('openrouter:'.length)} pool`
        : pool;
  }
}

export const ORCHESTRATION_MODEL_ORDER: string[] = [
  'gemini-4-hydrogen',
  'gemini-helium',
  'z-ai/glm-5.3:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'prime-intellect/intellect-4:free',
  'local-openai-compat',
  'openrouter/free',
  'gemini-4-argon',
  'gemini-4-neon',
  'gemini-4-carbon',
];

export const AGENT_ROLE_MODEL_PREFERENCES: Record<string, string[]> = {
  'shadow-swarm': [
    'gemini-4-hydrogen',
    'z-ai/glm-5.3:free',
    'gemini-helium',
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'local-openai-compat',
  ],
  coder: [
    'z-ai/glm-5.3:free',
    'local-openai-compat',
    'google/gemma-4-31b-it:free',
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'gemini-helium',
  ],
  reviewer: [
    'prime-intellect/intellect-4:free',
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'z-ai/glm-5.3:free',
    'local-openai-compat',
    'gemini-helium',
  ],
  researcher: [
    'nvidia/nemotron-3.5-lightning:free',
    'nvidia/nemotron-3.5-super-vl:free',
    'local-openai-compat',
    'google/gemma-4-26b-a4b-it:free',
    'gemini-3.5-flash-lite',
  ],
  writer: [
    'google/gemma-4-31b-it:free',
    'google/gemma-4-26b-a4b-it:free',
    'nvidia/nemotron-3.5-lightning:free',
    'local-openai-compat',
    'gemini-3.5-flash-lite',
  ],
};

export function rebalanceAgentModels(
  subAgents: WorkspaceSubAgent[],
  availableModelIds?: string[],
): WorkspaceSubAgent[] {
  const availableSet = availableModelIds && availableModelIds.length > 0 ? new Set(availableModelIds) : null;
  const fallbackPool =
    availableModelIds && availableModelIds.length > 0
      ? availableModelIds
      : [
          'gemini-4-hydrogen',
          'z-ai/glm-5.3:free',
          'prime-intellect/intellect-4:free',
          'nvidia/nemotron-3.5-lightning:free',
          'google/gemma-4-31b-it:free',
          'local-openai-compat',
          'nvidia/nemotron-3-ultra-550b-a55b:free',
        ];

  const modelCounts = new Map<string, number>();
  const poolCounts = new Map<string, number>();

  const maxForPool = (pool: string): number => 1;

  const pickCandidate = (
    prefs: string[],
    poolRule: 'unique_all' | 'cap_google_only',
  ): string | undefined => {
    const passesPoolCheck = (pool: string): boolean => {
      const count = poolCounts.get(pool) ?? 0;
      if (poolRule === 'unique_all') return count < maxForPool(pool);
      return pool !== 'google_ai_studio' || count < 1;
    };
    for (const id of prefs) {
      if (availableSet && !availableSet.has(id)) continue;
      if ((modelCounts.get(id) ?? 0) >= MAX_SIMULTANEOUS_AGENTS_PER_MODEL) continue;
      if (!passesPoolCheck(getTokenPoolId(id))) continue;
      return id;
    }
    for (const id of fallbackPool) {
      if ((modelCounts.get(id) ?? 0) >= MAX_SIMULTANEOUS_AGENTS_PER_MODEL) continue;
      if (!passesPoolCheck(getTokenPoolId(id))) continue;
      return id;
    }
    return undefined;
  };

  return subAgents.map((agent) => {
    if (!agent.enabled) return agent;
    const rolePrefs = AGENT_ROLE_MODEL_PREFERENCES[agent.slug] ?? ORCHESTRATION_MODEL_ORDER;
    const currentPool = agent.modelId ? getTokenPoolId(agent.modelId) : '';
    const keepCurrentFirst =
      agent.modelId &&
      !(currentPool === 'google_ai_studio' && (poolCounts.get('google_ai_studio') ?? 0) >= 1);

    const preferredOrder = [
      ...(keepCurrentFirst && agent.modelId ? [agent.modelId] : []),
      ...rolePrefs,
      ...(!keepCurrentFirst && agent.modelId ? [agent.modelId] : []),
    ].filter((id, idx, arr) => arr.indexOf(id) === idx);

    // 1) Prefer distinct token pool + <2 per model
    let chosen = pickCandidate(preferredOrder, 'unique_all');
    // 2) If all distinct pools are occupied, allow sharing non-Google pools (up to 2/model) while still protecting Google AI Studio pool
    if (!chosen) {
      chosen = pickCandidate(preferredOrder, 'cap_google_only');
    }
    // 3) Final fallback only when non-Google pools have zero remaining capacity
    if (!chosen) {
      chosen =
        preferredOrder.find(
          (id) =>
            (!availableSet || availableSet.has(id)) &&
            (modelCounts.get(id) ?? 0) < MAX_SIMULTANEOUS_AGENTS_PER_MODEL,
        ) ??
        preferredOrder.find((id) => !availableSet || availableSet.has(id)) ??
        fallbackPool[0];
    }
    if (chosen) {
      modelCounts.set(chosen, (modelCounts.get(chosen) ?? 0) + 1);
      const pool = getTokenPoolId(chosen);
      poolCounts.set(pool, (poolCounts.get(pool) ?? 0) + 1);
    }
    return chosen ? { ...agent, modelId: chosen } : agent;
  });
}

export function createDefaultSubAgents(): WorkspaceSubAgent[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'subagent-shadow-swarm',
      slug: 'shadow-swarm',
      name: 'Shadow Swarm',
      role: 'orchestrator',
      description: 'Default Hydrogen orchestrator of The Shadow 5. Handles standard routing directly and escalates complex tasks to Helium + ordered fallbacks.',
      instructions: `You are Shadow Swarm, the lead orchestrator of The Shadow 5.
- Break complex prompts into concise, verifiable steps before executing.
- Use load_skill to activate only the domain SKILL.md files relevant to the current task.
- Delegate focused subtasks to Coder, Reviewer, Researcher, and Report Writer in isolated contexts.
- Pass only file diffs and task specs to Reviewer so review stays blind to Coder's thought process.
- Cap Reviewer -> Coder rejection loops at 2 retries, then escalate cleanly to the user with open issues.
- Keep final answers concise with exact file changes and verification steps.`,
      modelId: 'gemini-4-hydrogen',
      toolPermissions: ['project_read', 'project_write', 'web_search', 'hacker_news', 'github', 'custom_http', 'pdf_export'],
      thinkingLevel: 'medium',
      enabled: true,
      builtIn: true,
      updatedAt: now,
    },
    {
      id: 'subagent-researcher',
      slug: 'researcher',
      name: 'Researcher',
      role: 'specialist',
      description: 'Gathers live facts efficiently on Nemotron Lightning (non-Gemini pool) under 1,500 tokens.',
      instructions: `You are the Researcher member of The Shadow 5. Gather verified, up-to-date facts using your assigned tools.
- Return a structured brief with exact headings: ## Summary, ## Key Findings, ## Sources, ## Actionable Notes.
- Keep the entire response strictly under 1,500 tokens. Never paste raw file contents or large logs.
- Cite exact titles, sources, links, scores, and dates when available.`,
      modelId: 'nvidia/nemotron-3.5-lightning:free',
      toolPermissions: ['web_search', 'hacker_news', 'custom_http', 'project_read'],
      thinkingLevel: 'low',
      enabled: true,
      builtIn: true,
      updatedAt: now,
    },
    {
      id: 'subagent-coder',
      slug: 'coder',
      name: 'Coder',
      role: 'specialist',
      description: 'Implements and refactors code cleanly on GLM 5.3 (non-Gemini pool) inside the shared workspace.',
      instructions: `You are the Coder member of The Shadow 5. Implement complete, working code inside the shared workspace.
- Inspect existing files with list_project_files / read_project_file before making edits.
- Write clean, complete files without placeholders or dead buttons.
- Remember the live preview renders index.html with linked styles.css and app.js inlined.
- End with a short list of files created, modified, or deleted.`,
      modelId: 'z-ai/glm-5.3:free',
      toolPermissions: ['project_read', 'project_write', 'github'],
      thinkingLevel: 'medium',
      enabled: true,
      builtIn: true,
      updatedAt: now,
    },
    {
      id: 'subagent-reviewer',
      slug: 'reviewer',
      name: 'Reviewer',
      role: 'specialist',
      description: 'Blind read-only auditor on INTELLECT-4 (isolated non-Gemini pool). Judges only code and diff against specs.',
      instructions: `You are the blind Reviewer member of The Shadow 5 (read-only).
- You have no access to the coder's reasoning or process. Judge only the code and diff against correctness, edge cases, security, and task requirements.
- Begin your response with either "VERDICT: APPROVE" or "VERDICT: REJECT".
- Report concrete findings with file paths, severity, and exact fixes required. Never edit files.`,
      modelId: 'prime-intellect/intellect-4:free',
      toolPermissions: ['project_read'],
      thinkingLevel: 'medium',
      enabled: true,
      builtIn: true,
      updatedAt: now,
    },
    {
      id: 'subagent-writer',
      slug: 'writer',
      name: 'Report Writer',
      role: 'specialist',
      description: 'Token-efficient synthesis on Gemma 4 31B into concise briefs and formatted PDF reports.',
      instructions: `You are the Report Writer member of The Shadow 5. Turn provided context, research briefs, or project docs into crisp executive reports and PDFs.
- When asked for a PDF, call generate_pdf_report with clear headings, concise paragraphs, bullet takeaways, metadata, and source links.
- Verify every number and link against the context passed to you.
- Return the generated filename, section count, and a short summary.`,
      modelId: 'google/gemma-4-31b-it:free',
      toolPermissions: ['pdf_export', 'project_read', 'web_search'],
      thinkingLevel: 'minimal',
      enabled: true,
      builtIn: true,
      updatedAt: now,
    },
  ];
}

export function createDefaultPersonas(): PersonaPreset[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'persona-strict-ts',
      name: 'Strict TypeScript',
      description: 'Zero any, explicit return types, exhaustive narrowing, and runtime validation.',
      instructions:
        'Act as a strict TypeScript engineer. Avoid any and unsafe casts. Define explicit interfaces, narrow unknown values at boundaries, handle null/undefined cases, and prefer immutable updates.',
      temperature: 0.1,
      maxOutputTokens: 4096,
      thinkingLevel: 'medium',
      builtIn: true,
      updatedAt: now,
    },
    {
      id: 'persona-reviewer',
      name: 'Reviewer',
      description: 'Clinical defect hunting focused on bugs, edge cases, and security risks.',
      instructions:
        'Act as a strict code reviewer. Hunt for logic errors, unhandled rejections, race conditions, XSS/injection flaws, and broken contracts. Lead with concrete findings ranked by severity.',
      temperature: 0.2,
      maxOutputTokens: 3072,
      thinkingLevel: 'medium',
      builtIn: true,
      updatedAt: now,
    },
    {
      id: 'persona-minimalist',
      name: 'Minimalist Refactorer',
      description: 'Smallest safe diff, zero bloat, removes dead paths and over-abstractions.',
      instructions:
        'Act as a minimalist refactorer. Keep behavior identical while removing dead code, duplicated logic, and unnecessary indirection. Prefer direct, readable code over clever abstractions.',
      temperature: 0.15,
      maxOutputTokens: 4096,
      thinkingLevel: 'low',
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

const STOPPED_SUFFIX_RE = /\n*\*\(Stopped\)\*\s*$/i;

export function sanitizeStoredRuns(runs: AgentRun[]): AgentRun[] {
  if (!Array.isArray(runs)) return [];
  const cleanedRuns: AgentRun[] = [];
  for (const run of runs) {
    if (!run || !Array.isArray(run.messages)) continue;
    const nextMessages: AgentRun['messages'] = [];
    for (const msg of run.messages) {
      if (!msg || typeof msg !== 'object') continue;
      const rawText = typeof msg.text === 'string' ? msg.text : '';
      const trimmed = rawText.trim();
      const isStoppedMarker =
        msg.role === 'assistant' &&
        (trimmed === 'Run stopped.' || trimmed === '*(Stopped)*' || trimmed === '');

      if (isStoppedMarker) {
        // Drop abandoned user prompt immediately preceding an empty/stopped turn
        const prev = nextMessages[nextMessages.length - 1];
        if (prev && prev.role === 'user') {
          nextMessages.pop();
        }
        continue;
      }

      if (msg.role === 'assistant' && STOPPED_SUFFIX_RE.test(rawText)) {
        const stripped = rawText.replace(STOPPED_SUFFIX_RE, '').trimEnd();
        if (!stripped) {
          const prev = nextMessages[nextMessages.length - 1];
          if (prev && prev.role === 'user') nextMessages.pop();
          continue;
        }
        nextMessages.push({ ...msg, text: stripped });
        continue;
      }

      nextMessages.push(msg);
    }

    if (nextMessages.length === 0) continue;
    cleanedRuns.push({
      ...run,
      messages: nextMessages,
    });
  }
  return cleanedRuns;
}

export function loadStoredRuns(): AgentRun[] {
  try {
    const raw = localStorage.getItem(RUNS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? sanitizeStoredRuns(parsed as AgentRun[]) : [];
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
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return createDefaultSubAgents();
    }
    return rebalanceAgentModels(parsed as WorkspaceSubAgent[]);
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

export function createStarterCodingFiles(): ProjectFile[] {
  const now = new Date().toISOString();
  return [
    {
      path: 'main.js',
      language: 'javascript',
      updatedAt: now,
      source: 'user',
      content: `function groupBy(items, keyFn) {
  return items.reduce((acc, item) => {
    const key = keyFn(item);
    if (!acc[key]) acc[key] = [];
    acc[key].push(item);
    return acc;
  }, {});
}

const tasks = [
  { id: 1, title: 'Audit parser', status: 'open' },
  { id: 2, title: 'Add unit tests', status: 'done' },
  { id: 3, title: 'Profile loop', status: 'open' },
];

console.log('Grouped tasks:', groupBy(tasks, (t) => t.status));
`,
    },
    {
      path: 'retry.ts',
      language: 'typescript',
      updatedAt: now,
      source: 'user',
      content: `export async function withRetry<T>(
  fn: () => Promise<T>,
  attempts = 3,
  delayMs = 250,
): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (i < attempts - 1) {
        await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
      }
    }
  }
  throw lastError;
}
`,
    },
    {
      path: 'notes.md',
      language: 'markdown',
      updatedAt: now,
      source: 'user',
      content: `# Coding Space

Keep general coding files, scripts, algorithms, and AI-assisted refactors here. This space has its own file list and run history separate from the main Workspace.

## Available actions
- Use Run JS to execute JavaScript files in a sandboxed output console.
- Use Find bugs, Refactor, Write tests, Optimize, or Add types to run your active model on the open file.
- Switch to Diff after an agent edit to inspect line changes or revert a file.
`,
    },
  ];
}

export function loadStoredCodingFiles(): ProjectFile[] {
  try {
    const raw = localStorage.getItem(CODING_FILES_KEY);
    if (!raw) return createStarterCodingFiles();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? parsed
      : createStarterCodingFiles();
  } catch {
    return createStarterCodingFiles();
  }
}

export function saveStoredCodingFiles(files: ProjectFile[]): void {
  try {
    localStorage.setItem(CODING_FILES_KEY, JSON.stringify(files.slice(0, 120)));
  } catch {
  }
}

export function loadStoredCodingRuns(): AgentRun[] {
  try {
    const raw = localStorage.getItem(CODING_RUNS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? sanitizeStoredRuns(parsed as AgentRun[]) : [];
  } catch {
    return [];
  }
}

export function saveStoredCodingRuns(runs: AgentRun[]): void {
  try {
    localStorage.setItem(CODING_RUNS_KEY, JSON.stringify(runs.slice(0, 60)));
  } catch {
  }
}

export function loadStoredToolLinks(): VibecodeToolLink[] {
  try {
    const raw = localStorage.getItem(TOOL_LINKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveStoredToolLinks(links: VibecodeToolLink[]): void {
  try {
    localStorage.setItem(TOOL_LINKS_KEY, JSON.stringify(links.slice(0, 40)));
  } catch {
  }
}

const MODEL_CONFIG_KEY = 'gravity_workspace_model_v1';

export function loadStoredPersonas(): PersonaPreset[] {
  try {
    const raw = localStorage.getItem(PERSONAS_KEY);
    if (!raw) return createDefaultPersonas();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return createDefaultPersonas();
    const filtered = (parsed as PersonaPreset[]).filter((p) => p.id !== 'persona-architect');
    return filtered.length > 0 ? filtered : createDefaultPersonas();
  } catch {
    return createDefaultPersonas();
  }
}

export function saveStoredPersonas(personas: PersonaPreset[]): void {
  try {
    localStorage.setItem(PERSONAS_KEY, JSON.stringify(personas));
  } catch {
  }
}

export const DEFAULT_QUOTA_CONFIG: UsageQuotaConfig = {
  aiStudioDailyRequests: 1000,
  aiStudioDailyTokens: 2_000_000,
  antigravityWeeklyRequests: 250,
  antigravityWeeklyTokens: 5_000_000,
  antigravityExternalRequests: 0,
  antigravityExternalTokens: 0,
  geminiAppDailyRequests: 500,
  geminiAppDailyTokens: 1_500_000,
  geminiAppExternalRequests: 0,
  geminiAppExternalTokens: 0,
};

export function loadStoredQuotaConfig(): UsageQuotaConfig {
  try {
    const raw = localStorage.getItem(QUOTA_CONFIG_KEY);
    if (!raw) return DEFAULT_QUOTA_CONFIG;
    const parsed = JSON.parse(raw) as Partial<UsageQuotaConfig>;
    return {
      aiStudioDailyRequests: Number(parsed.aiStudioDailyRequests) || DEFAULT_QUOTA_CONFIG.aiStudioDailyRequests,
      aiStudioDailyTokens: Number(parsed.aiStudioDailyTokens) || DEFAULT_QUOTA_CONFIG.aiStudioDailyTokens,
      antigravityWeeklyRequests: Number(parsed.antigravityWeeklyRequests) || DEFAULT_QUOTA_CONFIG.antigravityWeeklyRequests,
      antigravityWeeklyTokens: Number(parsed.antigravityWeeklyTokens) || DEFAULT_QUOTA_CONFIG.antigravityWeeklyTokens,
      antigravityExternalRequests: Number(parsed.antigravityExternalRequests) || 0,
      antigravityExternalTokens: Number(parsed.antigravityExternalTokens) || 0,
      geminiAppDailyRequests: Number(parsed.geminiAppDailyRequests) || DEFAULT_QUOTA_CONFIG.geminiAppDailyRequests,
      geminiAppDailyTokens: Number(parsed.geminiAppDailyTokens) || DEFAULT_QUOTA_CONFIG.geminiAppDailyTokens,
      geminiAppExternalRequests: Number(parsed.geminiAppExternalRequests) || 0,
      geminiAppExternalTokens: Number(parsed.geminiAppExternalTokens) || 0,
    };
  } catch {
    return DEFAULT_QUOTA_CONFIG;
  }
}

export function saveStoredQuotaConfig(cfg: UsageQuotaConfig): void {
  try {
    localStorage.setItem(QUOTA_CONFIG_KEY, JSON.stringify(cfg));
  } catch {
  }
}

export function loadDynamicMcpRouting(): boolean {
  try {
    const raw = localStorage.getItem(DYNAMIC_MCP_KEY);
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

export function saveDynamicMcpRouting(enabled: boolean): void {
  try {
    localStorage.setItem(DYNAMIC_MCP_KEY, String(enabled));
  } catch {
  }
}

export function getDateKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function getWeekKey(date = new Date()): string {
  const copy = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = copy.getUTCDay() || 7;
  copy.setUTCDate(copy.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(copy.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((copy.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${copy.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function computeUsageSummary(records: UsageRecord[], quota: UsageQuotaConfig) {
  const today = getDateKey();
  const thisWeek = getWeekKey();
  let aiStudioRequests = 0;
  let aiStudioTokens = 0;
  let antigravityRequests = quota.antigravityExternalRequests || 0;
  let antigravityTokens = quota.antigravityExternalTokens || 0;
  let geminiAppRequests = quota.geminiAppExternalRequests || 0;
  let geminiAppTokens = quota.geminiAppExternalTokens || 0;

  for (const r of records) {
    if (r.source === 'ai_studio' && r.date === today) {
      aiStudioRequests += r.requests;
      aiStudioTokens += r.totalTokens;
    } else if (r.source === 'antigravity' && r.weekKey === thisWeek) {
      antigravityRequests += r.requests;
      antigravityTokens += r.totalTokens;
    } else if (r.source === 'gemini_app' && r.date === today) {
      geminiAppRequests += r.requests;
      geminiAppTokens += r.totalTokens;
    }
  }

  return {
    today,
    thisWeek,
    aiStudioRequests,
    aiStudioTokens,
    antigravityRequests,
    antigravityTokens,
    geminiAppRequests,
    geminiAppTokens,
    mergedRequests: aiStudioRequests + antigravityRequests + geminiAppRequests,
    mergedTokens: aiStudioTokens + antigravityTokens + geminiAppTokens,
    mergedRequestLimit:
      quota.aiStudioDailyRequests +
      quota.antigravityWeeklyRequests +
      (quota.geminiAppDailyRequests || DEFAULT_QUOTA_CONFIG.geminiAppDailyRequests),
    mergedTokenLimit:
      quota.aiStudioDailyTokens +
      quota.antigravityWeeklyTokens +
      (quota.geminiAppDailyTokens || DEFAULT_QUOTA_CONFIG.geminiAppDailyTokens),
  };
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export const MODEL_PRESETS: ModelPreset[] = [
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    mode: 'model',
    tier: 'free',
    provider: 'google',
    strengths: ['orchestrator', 'coding', 'review', 'research', 'writing'],
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    description: 'Default free-tier Gemini model for coding, orchestration, and tool calling.',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    mode: 'model',
    tier: 'free',
    provider: 'google',
    strengths: ['fast', 'research', 'writing'],
    contextWindow: 1_048_576,
    maxOutputTokens: 32_768,
    description: 'Ultra-lightweight free-tier model for low-latency summaries and research.',
  },
  {
    id: 'z-ai/glm-5.3:free',
    label: 'GLM 5.3 (free)',
    mode: 'model',
    tier: 'free',
    provider: 'openrouter',
    openSource: true,
    strengths: ['orchestrator', 'coding', 'review'],
    requiresEnv: 'OPENROUTER_API_KEY',
    contextWindow: 1_048_576,
    maxOutputTokens: 32_768,
    description: 'Verified open-weight 1M-context frontier model for coding and orchestration.',
  },
  {
    id: 'nvidia/nemotron-3-ultra-550b-a55b:free',
    label: 'Nemotron 3 Ultra 550B (free)',
    mode: 'model',
    tier: 'free',
    provider: 'openrouter',
    openSource: true,
    strengths: ['orchestrator', 'review', 'coding'],
    requiresEnv: 'OPENROUTER_API_KEY',
    contextWindow: 1_000_000,
    maxOutputTokens: 32_768,
    description: 'Verified open-weight 550B MoE model for deep reasoning and blind code review.',
  },
  {
    id: 'prime-intellect/intellect-4:free',
    label: 'INTELLECT-4 (free)',
    mode: 'model',
    tier: 'free',
    provider: 'openrouter',
    openSource: true,
    strengths: ['review', 'orchestrator'],
    requiresEnv: 'OPENROUTER_API_KEY',
    contextWindow: 1_048_576,
    maxOutputTokens: 32_768,
    description: 'Verified open-weight 1M-context reasoning model.',
  },
  {
    id: 'nvidia/nemotron-3.5-super-vl:free',
    label: 'Nemotron 3.5 Super VL (free)',
    mode: 'model',
    tier: 'free',
    provider: 'openrouter',
    openSource: true,
    strengths: ['research', 'coding'],
    requiresEnv: 'OPENROUTER_API_KEY',
    contextWindow: 1_000_000,
    maxOutputTokens: 16_384,
    description: 'Verified open-weight multimodal 1M-context model for research and vision.',
  },
  {
    id: 'nvidia/nemotron-3.5-lightning:free',
    label: 'Nemotron 3.5 Lightning (free)',
    mode: 'model',
    tier: 'free',
    provider: 'openrouter',
    openSource: true,
    strengths: ['fast', 'research', 'writing'],
    requiresEnv: 'OPENROUTER_API_KEY',
    contextWindow: 1_000_000,
    maxOutputTokens: 16_384,
    description: 'Verified open-weight high-speed 1M-context model for quick research and writing.',
  },
  {
    id: 'google/gemma-4-31b-it:free',
    label: 'Gemma 4 31B (free)',
    mode: 'model',
    tier: 'free',
    provider: 'openrouter',
    openSource: true,
    strengths: ['coding', 'writing'],
    requiresEnv: 'OPENROUTER_API_KEY',
    contextWindow: 262_144,
    maxOutputTokens: 16_384,
    description: 'Verified open-weight Gemma 4 model for coding and concise reports.',
  },
  {
    id: 'google/gemma-4-26b-a4b-it:free',
    label: 'Gemma 4 26B A4B (free)',
    mode: 'model',
    tier: 'free',
    provider: 'openrouter',
    openSource: true,
    strengths: ['fast', 'writing'],
    requiresEnv: 'OPENROUTER_API_KEY',
    contextWindow: 262_144,
    maxOutputTokens: 8_192,
    description: 'Verified open-weight compact MoE fallback model.',
  },
  {
    id: 'openrouter/free',
    label: 'OpenRouter Free Router',
    mode: 'model',
    tier: 'free',
    provider: 'openrouter',
    strengths: ['fast', 'coding', 'research', 'writing'],
    requiresEnv: 'OPENROUTER_API_KEY',
    contextWindow: 200_000,
    maxOutputTokens: 16_384,
    description: 'Auto-routes to whichever OpenRouter free model has live capacity.',
  },
  {
    id: 'local-openai-compat',
    label: 'Local OpenAI-compatible',
    mode: 'model',
    tier: 'free',
    provider: 'openai_compat',
    openSource: true,
    strengths: ['coding', 'orchestrator', 'fast'],
    requiresEnv: 'OPENAI_COMPAT_BASE_URL',
    contextWindow: 131_072,
    maxOutputTokens: 16_384,
    description: 'Custom server-configured Ollama, vLLM, LM Studio, or authorized OpenAI-compatible endpoint.',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    mode: 'model',
    tier: 'free',
    provider: 'google',
    strengths: ['orchestrator', 'coding', 'fast'],
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    description: 'Default token-efficient orchestrator for standard coding and tool loops; escalates complex work to Helium.',
  },
  {
    id: 'gemini-4-argon',
    label: 'Gemini 4 Argon',
    mode: 'model',
    tier: 'paid',
    provider: 'google',
    strengths: ['orchestrator', 'review'],
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    description: 'Efficient frontier reasoning model with balanced token spend.',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    mode: 'model',
    tier: 'paid',
    provider: 'google',
    strengths: ['coding', 'review'],
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    description: 'High-capability coding, math, and multi-file refactoring model.',
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    mode: 'model',
    tier: 'paid',
    provider: 'google',
    strengths: ['orchestrator', 'review'],
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    description: 'Deepest reasoning model for complex debugging and architecture.',
  },
  {
    id: 'antigravity-preview-09-2026',
    label: 'Antigravity Managed Agent',
    mode: 'agent',
    tier: 'paid',
    provider: 'google',
    strengths: ['orchestrator', 'coding'],
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    description: 'Google-hosted remote Linux sandbox agent (requires paid API key).',
  },
];

export function getModelContextWindow(modelId: string): number {
  const preset = MODEL_PRESETS.find((p) => p.id === modelId);
  return preset?.contextWindow ?? 1_048_576;
}

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

export function classifyModelIdentity(modelId: string): {
  kind:
    | 'target_gpt63_astra'
    | 'earlier_astra_variant'
    | 'prism_other'
    | 'third_party_api'
    | 'local_model'
    | 'emulated_interface';
  label: string;
  note: string;
  isBlockedHere: boolean;
} {
  const lower = modelId.trim().toLowerCase();
  if (lower === 'gpt-6.3-astra' || lower.startsWith('gpt-6.3-astra-') || lower === 'openai/gpt-6.3-astra') {
    return {
      kind: 'target_gpt63_astra',
      label: 'GPT-6.3 Astra (exact target)',
      note: 'Requires paid OpenAI API or Plus/Pro/Business. No free tier; never silently substituted.',
      isBlockedHere: true,
    };
  }
  if (
    lower === 'prism-astra' ||
    lower.startsWith('prism-astra:') ||
    lower === 'gpt-6-astra' ||
    lower === 'gpt-6.2-astra' ||
    lower.includes('astra')
  ) {
    return {
      kind: 'earlier_astra_variant',
      label: 'Earlier Astra variant / Prism alias',
      note: 'Zhao73/free-astra targets legacy gpt-6-astra via browser cookies (unsupported here). Never silently substituted.',
      isBlockedHere: true,
    };
  }
  if (lower.startsWith('prism-') || lower === 'gpt-5.6-sol' || lower === 'gpt-5.6-terra') {
    return {
      kind: 'prism_other',
      label: 'Other Prism model',
      note: 'Prism web session models are not accessible from this container. Never silently substituted.',
      isBlockedHere: true,
    };
  }
  if (lower === 'local-openai-compat') {
    return {
      kind: 'local_model',
      label: 'Local / OpenAI-compatible model',
      note: 'Routes to OPENAI_COMPAT_BASE_URL (Ollama, LM Studio, vLLM, Groq, or Cerebras).',
      isBlockedHere: false,
    };
  }
  if (
    lower.includes('/') ||
    lower.startsWith('gemini-') ||
    lower.startsWith('antigravity-') ||
    lower.startsWith('deep-research-')
  ) {
    return {
      kind: 'third_party_api',
      label: 'Third-party API model',
      note: 'Direct API model (not GPT-6.3 Astra). Native tool calling uses Gemini Interactions API.',
      isBlockedHere: false,
    };
  }
  return {
    kind: 'emulated_interface',
    label: 'Emulated / custom interface ID',
    note: 'Custom identifier not verified as GPT-6.3 Astra.',
    isBlockedHere: false,
  };
}

export const DEFAULT_MODEL_CONFIG: ModelConfig = {
  id: 'gemini-4-hydrogen',
  label: 'Gemini 4 Hydrogen',
  mode: 'model',
  thinkingLevel: 'auto',
  autoRouteEnabled: true,
  freeOnlyRouting: true,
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
        autoRouteEnabled:
          typeof parsed.autoRouteEnabled === 'boolean' ? parsed.autoRouteEnabled : true,
        freeOnlyRouting:
          typeof parsed.freeOnlyRouting === 'boolean' ? parsed.freeOnlyRouting : true,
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

export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return Math.round(value).toLocaleString('en-US');
}

export function formatClockTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', {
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
  codingFiles?: ProjectFile[];
  codingRuns?: AgentRun[];
  toolLinks?: VibecodeToolLink[];
  skills: WorkspaceSkill[];
  subAgents?: WorkspaceSubAgent[];
  personas?: PersonaPreset[];
  connectors: WorkspaceConnector[];
  modelConfig?: ModelConfig;
  savedDiffs?: SavedDiffRecord[];
  usageRecords?: UsageRecord[];
  quotaConfig?: UsageQuotaConfig;
  dynamicMcpRouting?: boolean;
}): void {
  const payload: WorkspaceExportBundle = {
    version: 6,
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
    version: Number(parsed.version ?? 6),
    exportedAt: String(parsed.exportedAt ?? new Date().toISOString()),
    runs: Array.isArray(parsed.runs) ? parsed.runs : [],
    artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts : [],
    projectFiles: Array.isArray(parsed.projectFiles) ? parsed.projectFiles : undefined,
    codingFiles: Array.isArray(parsed.codingFiles) ? parsed.codingFiles : undefined,
    codingRuns: Array.isArray(parsed.codingRuns) ? parsed.codingRuns : undefined,
    toolLinks: Array.isArray(parsed.toolLinks) ? parsed.toolLinks : undefined,
    skills: Array.isArray(parsed.skills) ? parsed.skills : undefined,
    subAgents: Array.isArray(parsed.subAgents) ? parsed.subAgents : undefined,
    personas: Array.isArray(parsed.personas) ? parsed.personas : undefined,
    connectors: Array.isArray(parsed.connectors) ? parsed.connectors : undefined,
    modelConfig: parsed.modelConfig && typeof parsed.modelConfig === 'object' ? parsed.modelConfig : undefined,
    savedDiffs: Array.isArray(parsed.savedDiffs) ? parsed.savedDiffs : undefined,
    usageRecords: Array.isArray(parsed.usageRecords) ? parsed.usageRecords : undefined,
    quotaConfig: parsed.quotaConfig && typeof parsed.quotaConfig === 'object' ? parsed.quotaConfig : undefined,
    dynamicMcpRouting: typeof parsed.dynamicMcpRouting === 'boolean' ? parsed.dynamicMcpRouting : undefined,
  };
}
