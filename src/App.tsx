import {
  AlertCircle,
  ArrowUp,
  CheckCircle2,
  FileCode2,
  FileText,
  MessageSquarePlus,
  Plus,
  Search,
  SlidersHorizontal,
  Square,
  Trash2,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import { AgentsView } from './components/AgentsView';
import { CodeEditorPane } from './components/CodeEditorPane';
import { ConnectorsView } from './components/ConnectorsView';
import { ExecutionInspector } from './components/ExecutionInspector';
import { LiveFeedView } from './components/LiveFeedView';
import { MarkdownView } from './components/MarkdownView';
import { ModelSettingsModal } from './components/ModelSettingsModal';
import { NewRunModal } from './components/NewRunModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { SkillsView } from './components/SkillsView';
import type {
  AgentRun,
  ChatMessage,
  ExecutionStep,
  ModelConfig,
  ProjectFile,
  UsageStats,
  WorkspaceArtifact,
  WorkspaceConnector,
  WorkspaceSkill,
  WorkspaceSubAgent,
  WorkspaceTab,
} from './types';
import {
  createDefaultSubAgents,
  createStarterProjectFiles,
  detectFileLanguage,
  downloadArtifact,
  exportWorkspaceBundle,
  formatBytes,
  formatRelativeTime,
  loadStoredArtifacts,
  loadStoredConnectors,
  loadStoredModelConfig,
  loadStoredProjectFiles,
  loadStoredRuns,
  loadStoredSkills,
  loadStoredSubAgents,
  loadStoredTheme,
  parseWorkspaceBundle,
  saveStoredArtifacts,
  saveStoredConnectors,
  saveStoredModelConfig,
  saveStoredProjectFiles,
  saveStoredRuns,
  saveStoredSkills,
  saveStoredSubAgents,
  saveStoredTheme,
} from './utils/workspace';

const NAV_ITEMS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'workspace', label: 'Workspace' },
  { id: 'agents', label: 'Agents' },
  { id: 'skills', label: 'Skills' },
  { id: 'connectors', label: 'Connectors' },
  { id: 'feed', label: 'Live Feed' },
];

const STARTER_PROMPTS = [
  {
    title: 'Multi-agent code & review',
    prompt:
      'Delegate to Coder to add priority tags and localStorage persistence to the task board, then have Reviewer audit the updated files for bugs and edge cases.',
  },
  {
    title: 'Hacker News Top 10 PDF',
    prompt:
      'Have Researcher read the top 10 Hacker News stories, then have Report Writer compile the summary into a downloadable PDF.',
  },
  {
    title: 'Build a Pomodoro timer app',
    prompt:
      'Replace index.html, styles.css, and app.js with a clean Pomodoro focus timer featuring start/pause/reset controls and session history.',
  },
  {
    title: 'Import & inspect a GitHub repo',
    prompt:
      'Use github_fetch_repo to pull sveltejs/template and explain its project structure.',
  },
];

type AgentPanelTab = 'chat' | 'trace' | 'history';

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => loadStoredTheme());
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('workspace');
  const [agentPanelTab, setAgentPanelTab] = useState<AgentPanelTab>('chat');

  const [runs, setRuns] = useState<AgentRun[]>(() => loadStoredRuns());
  const [artifacts, setArtifacts] = useState<WorkspaceArtifact[]>(() => loadStoredArtifacts());
  const [projectFiles, setProjectFiles] = useState<ProjectFile[]>(() => loadStoredProjectFiles());
  const [skills, setSkills] = useState<WorkspaceSkill[]>(() => loadStoredSkills());
  const [subAgents, setSubAgents] = useState<WorkspaceSubAgent[]>(() =>
    loadStoredSubAgents(),
  );
  const [connectors, setConnectors] = useState<WorkspaceConnector[]>(() =>
    loadStoredConnectors(),
  );
  const [modelConfig, setModelConfig] = useState<ModelConfig>(() => loadStoredModelConfig());
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [newRunModalOpen, setNewRunModalOpen] = useState(false);
  const [wsMobilePane, setWsMobilePane] = useState<'files' | 'editor' | 'agent'>('editor');

  const [activeRunId, setActiveRunId] = useState<string | null>(() => {
    const stored = loadStoredRuns();
    return stored[0]?.id ?? null;
  });
  const [activeFilePath, setActiveFilePath] = useState<string | null>(() => {
    const files = loadStoredProjectFiles();
    return files[0]?.path ?? null;
  });
  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
  const [editorMode, setEditorMode] = useState<'code' | 'preview' | 'artifact'>('preview');

  const [runSearch, setRunSearch] = useState('');
  const [promptInput, setPromptInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingPhase, setStreamingPhase] = useState('');
  const [toast, setToast] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Sync theme classes for both Tailwind dark: variants and Stitch CSS variables
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    root.classList.toggle('theme-light', theme === 'light');
    saveStoredTheme(theme);
  }, [theme]);

  useEffect(() => {
    saveStoredRuns(runs);
  }, [runs]);
  useEffect(() => {
    saveStoredArtifacts(artifacts);
  }, [artifacts]);
  useEffect(() => {
    saveStoredProjectFiles(projectFiles);
  }, [projectFiles]);
  useEffect(() => {
    saveStoredSkills(skills);
  }, [skills]);
  useEffect(() => {
    saveStoredSubAgents(subAgents);
  }, [subAgents]);
  useEffect(() => {
    saveStoredConnectors(connectors);
  }, [connectors]);
  useEffect(() => {
    saveStoredModelConfig(modelConfig);
  }, [modelConfig]);

  const showToast = useCallback((kind: 'ok' | 'error', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast(null), 3200);
  }, []);

  const activeRun = useMemo(
    () => runs.find((r) => r.id === activeRunId) ?? null,
    [runs, activeRunId],
  );

  const filteredRuns = useMemo(() => {
    const q = runSearch.trim().toLowerCase();
    if (!q) return runs;
    return runs.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.messages.some((m) => m.text.toLowerCase().includes(q)),
    );
  }, [runs, runSearch]);

  const activeRunSteps = useMemo<ExecutionStep[]>(() => {
    if (!activeRun) return [];
    const list: ExecutionStep[] = [];
    for (const m of activeRun.messages) {
      if (m.steps) list.push(...m.steps);
    }
    return list;
  }, [activeRun]);

  const activeRunArtifacts = useMemo<WorkspaceArtifact[]>(() => {
    if (!activeRun) return [];
    const ids = new Set<string>();
    for (const m of activeRun.messages) {
      for (const id of m.artifactIds ?? []) ids.add(id);
    }
    return artifacts.filter((a) => ids.has(a.id) || a.runId === activeRun.id);
  }, [activeRun, artifacts]);

  const activeRunUsage = useMemo<UsageStats | undefined>(() => {
    if (!activeRun) return undefined;
    let inputTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;
    for (const m of activeRun.messages) {
      if (m.usage) {
        inputTokens += m.usage.inputTokens ?? 0;
        outputTokens += m.usage.outputTokens ?? 0;
        totalTokens += m.usage.totalTokens ?? 0;
      }
    }
    return totalTokens > 0 ? { inputTokens, outputTokens, totalTokens } : undefined;
  }, [activeRun]);

  const artifactMap = useMemo(() => {
    const map = new Map<string, WorkspaceArtifact>();
    for (const a of artifacts) map.set(a.id, a);
    return map;
  }, [artifacts]);

  const enabledSkills = useMemo(() => skills.filter((s) => s.enabled), [skills]);
  const enabledSubAgents = useMemo(() => subAgents.filter((a) => a.enabled), [subAgents]);
  const enabledConnectorsCount = useMemo(
    () => connectors.filter((c) => c.enabled).length,
    [connectors],
  );

  useEffect(() => {
    if (activeTab === 'workspace' && agentPanelTab === 'chat') {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [activeRun?.messages.length, isStreaming, activeTab, agentPanelTab]);

  const handleSaveProjectFile = useCallback((path: string, content: string) => {
    const cleaned = path.trim().replace(/^\/+/, '');
    if (!cleaned) return;
    const language = detectFileLanguage(cleaned);
    const updatedAt = new Date().toISOString();
    setProjectFiles((prev) => {
      const idx = prev.findIndex((f) => f.path === cleaned);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], content, language, updatedAt, source: 'user' };
        return next;
      }
      return [...prev, { path: cleaned, content, language, updatedAt, source: 'user' }];
    });
  }, []);

  const handleDeleteProjectFile = useCallback(
    (path: string) => {
      setProjectFiles((prev) => {
        const next = prev.filter((f) => f.path !== path);
        if (activeFilePath === path) {
          setActiveFilePath(next[0]?.path ?? null);
        }
        return next;
      });
    },
    [activeFilePath],
  );

  const handleResetProject = useCallback(() => {
    const starter = createStarterProjectFiles();
    setProjectFiles(starter);
    setActiveFilePath(starter[0]?.path ?? null);
    setEditorMode('preview');
    showToast('ok', 'Starter project restored.');
  }, [showToast]);

  const handleImportProjectFiles = useCallback(
    (incoming: ProjectFile[], repoName: string) => {
      setProjectFiles((prev) => {
        const map = new Map(prev.map((f) => [f.path, f]));
        for (const f of incoming) map.set(f.path, f);
        return Array.from(map.values());
      });
      if (incoming[0]) {
        setActiveFilePath(incoming[0].path);
        setEditorMode('code');
      }
      setActiveTab('workspace');
      setWsMobilePane('editor');
      showToast('ok', `Imported ${incoming.length} files from ${repoName}.`);
    },
    [showToast],
  );

  const handleCreateSkill = useCallback((skill: WorkspaceSkill) => {
    setSkills((prev) => [skill, ...prev]);
  }, []);

  const handleUpdateSkill = useCallback(
    (id: string, patch: Partial<WorkspaceSkill>) => {
      setSkills((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
    },
    [],
  );

  const handleDeleteSkill = useCallback((id: string) => {
    setSkills((prev) => prev.filter((s) => s.id !== id));
  }, []);

  const handleCreateSubAgent = useCallback((agent: WorkspaceSubAgent) => {
    setSubAgents((prev) => [agent, ...prev]);
  }, []);

  const handleUpdateSubAgent = useCallback(
    (id: string, patch: Partial<WorkspaceSubAgent>) => {
      setSubAgents((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
    },
    [],
  );

  const handleDeleteSubAgent = useCallback((id: string) => {
    setSubAgents((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const handleResetSubAgents = useCallback(() => {
    setSubAgents(createDefaultSubAgents());
    showToast('ok', 'Default sub-agents restored.');
  }, [showToast]);

  const handleRunWithSubAgent = useCallback((agent: WorkspaceSubAgent) => {
    setActiveTab('workspace');
    setAgentPanelTab('chat');
    setWsMobilePane('agent');
    setPromptInput(`Delegate to ${agent.name} (${agent.slug}): `);
    window.setTimeout(() => textareaRef.current?.focus(), 60);
  }, []);

  const handleToggleConnector = useCallback((id: string) => {
    setConnectors((prev) =>
      prev.map((c) => (c.id === id ? { ...c, enabled: !c.enabled } : c)),
    );
  }, []);

  const handleUpdateConnector = useCallback(
    (id: string, patch: Partial<WorkspaceConnector>) => {
      setConnectors((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    },
    [],
  );

  const handleAddConnector = useCallback((connector: WorkspaceConnector) => {
    setConnectors((prev) => [...prev, connector]);
  }, []);

  const handleDeleteConnector = useCallback((id: string) => {
    setConnectors((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const handleCreateArtifact = useCallback((artifact: WorkspaceArtifact) => {
    setArtifacts((prev) => [artifact, ...prev]);
    setActiveArtifactId(artifact.id);
    setEditorMode('artifact');
    setActiveTab('workspace');
    setWsMobilePane('editor');
  }, []);

  const handleDeleteArtifact = useCallback(
    (id: string) => {
      setArtifacts((prev) => prev.filter((a) => a.id !== id));
      if (activeArtifactId === id) {
        setActiveArtifactId(null);
        setEditorMode('code');
      }
    },
    [activeArtifactId],
  );

  const handleOpenArtifact = useCallback((id: string) => {
    setActiveArtifactId(id);
    setEditorMode('artifact');
    setActiveTab('workspace');
    setWsMobilePane('editor');
  }, []);

  const handleNewRun = useCallback(() => {
    if (isStreaming) {
      abortRef.current?.abort();
      setIsStreaming(false);
    }
    setActiveRunId(null);
    setAgentPanelTab('chat');
    setActiveTab('workspace');
    setWsMobilePane('agent');
    window.setTimeout(() => textareaRef.current?.focus(), 50);
  }, [isStreaming]);

  const handleStopStream = useCallback(() => {
    abortRef.current?.abort();
    setIsStreaming(false);
    setStreamingPhase('');
  }, []);

  const sendPrompt = useCallback(
    async (rawPrompt: string, options?: { fresh?: boolean }) => {
      const prompt = rawPrompt.trim();
      if (!prompt || isStreaming) return;

      const now = new Date().toISOString();
      const forceFresh = Boolean(options?.fresh);
      let runId = forceFresh ? null : activeRunId;
      let previousInteractionId = forceFresh ? undefined : activeRun?.lastInteractionId;

      const userMsg: ChatMessage = {
        id: `msg-u-${Date.now()}`,
        role: 'user',
        text: prompt,
        timestamp: now,
      };
      const assistantMsgId = `msg-a-${Date.now() + 1}`;
      const assistantMsg: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        text: '',
        timestamp: now,
        steps: [],
        artifactIds: [],
        modifiedFiles: [],
        activeSkills: enabledSkills.map((s) => s.name),
      };

      if (!runId || !activeRun || forceFresh) {
        runId = `run-${Date.now()}`;
        previousInteractionId = undefined;
        const newRun: AgentRun = {
          id: runId,
          title: prompt.slice(0, 60),
          createdAt: now,
          updatedAt: now,
          messages: [userMsg, assistantMsg],
        };
        setRuns((prev) => [newRun, ...prev]);
        setActiveRunId(runId);
      } else {
        const targetId = runId;
        setRuns((prev) =>
          prev.map((r) =>
            r.id === targetId
              ? {
                  ...r,
                  updatedAt: now,
                  messages: [...r.messages, userMsg, assistantMsg],
                }
              : r,
          ),
        );
      }

      setActiveTab('workspace');
      setAgentPanelTab('chat');
      setWsMobilePane('agent');
      setPromptInput('');
      setIsStreaming(true);
      setStreamingPhase('Starting run...');

      const controller = new AbortController();
      abortRef.current = controller;

      const updateAssistantMessage = (
        updater: (msg: ChatMessage) => ChatMessage,
        runPatch?: Partial<AgentRun>,
      ) => {
        setRuns((prev) =>
          prev.map((r) => {
            if (r.id !== runId) return r;
            return {
              ...r,
              ...runPatch,
              updatedAt: new Date().toISOString(),
              messages: r.messages.map((m) => (m.id === assistantMsgId ? updater(m) : m)),
            };
          }),
        );
      };

      const isEnabled = (builtInId: string) =>
        connectors.some((c) => c.builtInId === builtInId && c.enabled);

      try {
        const res = await fetch('/api/agent/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            prompt,
            previousInteractionId,
            modelConfig,
            projectFiles: projectFiles.map((f) => ({
              path: f.path,
              content: f.content,
              language: f.language,
            })),
            skills: enabledSkills.map((s) => ({
              name: s.name,
              description: s.description,
              instructions: s.instructions,
            })),
            subAgents: enabledSubAgents.map((a) => ({
              id: a.id,
              slug: a.slug,
              name: a.name,
              description: a.description,
              instructions: a.instructions,
              modelId: a.modelId,
              toolPermissions: a.toolPermissions,
            })),
            connectors: {
              googleSearch: isEnabled('google_search'),
              urlContext: isEnabled('url_context'),
              hackerNews: isEnabled('hacker_news'),
              github: isEnabled('github'),
              pdfExport: isEnabled('pdf_export'),
              customHttp: connectors
                .filter((c) => c.kind === 'custom_http' && c.enabled && c.endpointUrl)
                .map((c) => ({
                  id: c.id,
                  name: c.name,
                  description: c.description,
                  endpointUrl: c.endpointUrl,
                })),
            },
          }),
        });

        if (!res.ok || !res.body) {
          const errJson = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          throw new Error(errJson.error || `Request failed (${res.status})`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let splitIdx = buffer.indexOf('\n\n');
          while (splitIdx !== -1) {
            const rawEvent = buffer.slice(0, splitIdx);
            buffer = buffer.slice(splitIdx + 2);
            splitIdx = buffer.indexOf('\n\n');

            const lines = rawEvent.split('\n');
            let eventName = 'message';
            let dataLine = '';
            for (const line of lines) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
            }
            if (!dataLine) continue;

            let payload: Record<string, unknown>;
            try {
              payload = JSON.parse(dataLine) as Record<string, unknown>;
            } catch {
              continue;
            }

            if (eventName === 'status') {
              setStreamingPhase(String(payload.phase ?? 'Running...'));
            } else if (eventName === 'step') {
              const step = payload as unknown as ExecutionStep;
              updateAssistantMessage((m) => ({
                ...m,
                steps: [...(m.steps ?? []), step],
              }));
            } else if (eventName === 'text') {
              updateAssistantMessage((m) => ({
                ...m,
                text: String(payload.text ?? ''),
              }));
            } else if (eventName === 'file_write') {
              const written: ProjectFile = {
                path: String(payload.path ?? ''),
                content: String(payload.content ?? ''),
                language: String(payload.language ?? detectFileLanguage(String(payload.path ?? ''))),
                updatedAt: String(payload.updatedAt ?? new Date().toISOString()),
                source: payload.source === 'github' ? 'github' : 'agent',
              };
              setProjectFiles((prev) => {
                const idx = prev.findIndex((f) => f.path === written.path);
                if (idx >= 0) {
                  const next = [...prev];
                  next[idx] = written;
                  return next;
                }
                return [...prev, written];
              });
              setActiveFilePath(written.path);
              updateAssistantMessage((m) => {
                const existing = m.modifiedFiles ?? [];
                return {
                  ...m,
                  modifiedFiles: existing.includes(written.path)
                    ? existing
                    : [...existing, written.path],
                };
              });
            } else if (eventName === 'file_delete') {
              const delPath = String(payload.path ?? '');
              setProjectFiles((prev) => prev.filter((f) => f.path !== delPath));
            } else if (eventName === 'artifact') {
              const art = { ...(payload as unknown as WorkspaceArtifact), runId };
              setArtifacts((prev) => [art, ...prev]);
              setActiveArtifactId(art.id);
              setEditorMode('artifact');
              updateAssistantMessage((m) => ({
                ...m,
                artifactIds: [...(m.artifactIds ?? []), art.id],
              }));
            } else if (eventName === 'done') {
              const interactionId =
                typeof payload.interactionId === 'string'
                  ? payload.interactionId
                  : undefined;
              const usage = payload.usage as UsageStats | undefined;
              const finalText = typeof payload.text === 'string' ? payload.text : '';
              updateAssistantMessage(
                (m) => ({
                  ...m,
                  text: finalText || m.text || 'Done.',
                  interactionId,
                  usage,
                }),
                interactionId ? { lastInteractionId: interactionId } : undefined,
              );
            } else if (eventName === 'error') {
              const message = String(payload.message ?? 'Agent request failed.');
              updateAssistantMessage((m) => ({
                ...m,
                role: 'error',
                text: message,
                steps: [
                  ...(m.steps ?? []),
                  {
                    id: `err-${Date.now()}`,
                    type: 'error',
                    title: 'API error',
                    summary: message,
                    timestamp: new Date().toISOString(),
                  },
                ],
              }));
            }
          }
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') {
          updateAssistantMessage((m) => ({
            ...m,
            text: m.text ? `${m.text}\n\n*(Stopped)*` : 'Run stopped.',
          }));
        } else {
          updateAssistantMessage((m) => ({
            ...m,
            role: 'error',
            text: err instanceof Error ? err.message : 'Network error.',
          }));
        }
      } finally {
        setIsStreaming(false);
        setStreamingPhase('');
        abortRef.current = null;
      }
    },
    [activeRun, activeRunId, connectors, enabledSkills, enabledSubAgents, isStreaming, modelConfig, projectFiles],
  );

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendPrompt(promptInput);
    }
  };

  const handleExportBundle = () => {
    exportWorkspaceBundle({
      runs,
      artifacts,
      projectFiles,
      skills,
      subAgents,
      connectors,
      modelConfig,
    });
    showToast('ok', 'Workspace exported as JSON.');
  };

  const handleImportBundle = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const bundle = parseWorkspaceBundle(await file.text());
      if (bundle.runs.length > 0) setRuns(bundle.runs);
      if (bundle.artifacts.length > 0) setArtifacts(bundle.artifacts);
      if (bundle.projectFiles && bundle.projectFiles.length > 0) {
        setProjectFiles(bundle.projectFiles);
        setActiveFilePath(bundle.projectFiles[0].path);
      }
      if (bundle.skills && bundle.skills.length > 0) setSkills(bundle.skills);
      if (bundle.subAgents && bundle.subAgents.length > 0) setSubAgents(bundle.subAgents);
      if (bundle.connectors && bundle.connectors.length > 0) {
        setConnectors(bundle.connectors);
      }
      if (bundle.modelConfig) {
        setModelConfig(bundle.modelConfig);
      }
      showToast('ok', 'Workspace imported.');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Invalid JSON bundle.');
    }
  };

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-canvas text-text">
      <input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        onChange={handleImportBundle}
        className="hidden"
      />

      <header className="hidden md:grid h-header-height shrink-0 bg-canvas border-b border-hairline px-6 grid-cols-[1fr_auto_1fr] items-center z-30">
        <div className="flex items-center justify-self-start">
          <button
            type="button"
            onClick={() => setActiveTab('workspace')}
            className="inline-flex items-center gap-2.5 rounded text-primary whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="shrink-0">
              <ellipse cx="12" cy="12" rx="10" ry="4.5" transform="rotate(-24 12 12)" stroke="currentColor" strokeWidth="1.25" />
              <circle cx="12" cy="12" r="3" fill="currentColor" />
              <circle cx="19.5" cy="8.5" r="1.5" fill="currentColor" />
            </svg>
            <span className="text-[17px] font-semibold tracking-tight text-primary">
              IKECodespace
            </span>
          </button>
        </div>

        <nav aria-label="Primary navigation" className="flex items-center h-full gap-7 justify-self-center">
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveTab(item.id)}
                className={`h-full relative inline-flex items-center text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer ${
                  active
                    ? 'text-text border-primary'
                    : 'text-muted border-transparent hover:text-text'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2 justify-self-end">
          <button
            type="button"
            onClick={() => setModelModalOpen(true)}
            aria-label="Settings"
            title="Model, theme, backup, and install settings"
            className="w-9 h-9 rounded inline-flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
          >
            <SlidersHorizontal className="w-[18px] h-[18px]" />
          </button>
          <button
            type="button"
            onClick={() => setNewRunModalOpen(true)}
            className="h-9 px-4 rounded bg-primary text-on-primary text-sm font-medium inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>New run</span>
          </button>
        </div>
      </header>

      <header className="md:hidden shrink-0 bg-canvas border-b border-hairline z-30">
        <div className="h-14 px-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('workspace')}
            className="inline-flex items-center gap-2 rounded text-primary whitespace-nowrap shrink-0 cursor-pointer"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="shrink-0">
              <ellipse cx="12" cy="12" rx="10" ry="4.5" transform="rotate(-24 12 12)" stroke="currentColor" strokeWidth="1.25" />
              <circle cx="12" cy="12" r="3" fill="currentColor" />
              <circle cx="19.5" cy="8.5" r="1.5" fill="currentColor" />
            </svg>
            <span className="text-[16px] font-semibold tracking-tight text-primary">
              IKECodespace
            </span>
          </button>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setModelModalOpen(true)}
              aria-label="Settings"
              className="w-11 h-11 rounded inline-flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
            >
              <SlidersHorizontal className="w-[18px] h-[18px]" />
            </button>
            <button
              type="button"
              onClick={() => setNewRunModalOpen(true)}
              className="min-h-[44px] px-3.5 rounded bg-primary text-on-primary text-sm font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>New run</span>
            </button>
          </div>
        </div>
        <nav
          aria-label="Mobile navigation"
          className="flex items-center overflow-x-auto border-t border-hairline px-2 gap-1"
        >
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveTab(item.id)}
                className={`min-h-[44px] px-3 text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer ${
                  active
                    ? 'text-text border-primary'
                    : 'text-muted border-transparent hover:text-text'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      {activeTab === 'workspace' && (
        <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
          <div className="flex flex-1 min-h-0 overflow-hidden flex-col lg:flex-row">
            <div
              className={`${
                wsMobilePane === 'agent' ? 'hidden' : 'flex'
              } lg:flex flex-1 min-w-0 min-h-0`}
            >
              <CodeEditorPane
                files={projectFiles}
                artifacts={artifacts}
                activeFilePath={activeFilePath}
                activeArtifactId={activeArtifactId}
                mode={editorMode}
                mobilePane={wsMobilePane}
                onMobilePaneSelect={setWsMobilePane}
                onModeChange={setEditorMode}
                onSelectFile={setActiveFilePath}
                onSelectArtifact={setActiveArtifactId}
                onSaveFile={handleSaveProjectFile}
                onDeleteFile={handleDeleteProjectFile}
                onDeleteArtifact={handleDeleteArtifact}
                onResetProject={handleResetProject}
              />
            </div>

            <section
              aria-label="Agent panel"
              className={`${
                wsMobilePane === 'agent' ? 'flex' : 'hidden'
              } lg:flex w-full lg:w-[420px] shrink-0 flex-1 lg:flex-none flex-col min-h-0 bg-canvas border-l border-hairline`}
            >
              <div className="h-12 shrink-0 px-4 border-b border-hairline flex items-center justify-between gap-2 bg-panel">
                <div role="tablist" aria-label="Agent panel tabs" className="flex items-center h-full gap-5">
                  {(['chat', 'trace', 'history'] as const).map((tab) => {
                    const active = agentPanelTab === tab;
                    return (
                      <button
                        key={tab}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setAgentPanelTab(tab)}
                        className={`h-full relative inline-flex items-center text-xs font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                          active
                            ? 'text-text border-primary'
                            : 'text-muted border-transparent hover:text-text'
                        }`}
                      >
                        {tab === 'trace'
                          ? `Trace (${activeRunSteps.length})`
                          : tab === 'history'
                            ? `History (${runs.length})`
                            : 'Agent'}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={handleNewRun}
                    title="Start blank chat"
                    aria-label="Start blank chat"
                    className="w-8 h-8 rounded inline-flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
                  >
                    <MessageSquarePlus className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setModelModalOpen(true)}
                    title="Model and workspace settings"
                    aria-label="Model and workspace settings"
                    className="w-8 h-8 rounded inline-flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
                  >
                    <SlidersHorizontal className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {agentPanelTab === 'trace' && (
                <div className="flex-1 min-h-0">
                  <ExecutionInspector
                    steps={activeRunSteps}
                    artifacts={activeRunArtifacts}
                    usage={activeRunUsage}
                    isStreaming={isStreaming}
                    streamingPhase={streamingPhase}
                    onOpenArtifact={handleOpenArtifact}
                  />
                </div>
              )}

              {agentPanelTab === 'history' && (
                <div className="flex-1 min-h-0 flex flex-col bg-canvas">
                  <div className="p-3 border-b border-hairline bg-panel">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={runSearch}
                        onChange={(e) => setRunSearch(e.target.value)}
                        placeholder="Search past runs..."
                        className="w-full h-9 pl-8 pr-3 text-xs rounded border border-hairline bg-canvas text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                      />
                    </div>
                  </div>
                  <div className="flex-1 overflow-y-auto divide-y divide-hairline">
                    {filteredRuns.length === 0 ? (
                      <p className="p-8 text-center text-xs text-muted">No runs saved yet.</p>
                    ) : (
                      filteredRuns.map((run) => {
                        const selected = activeRunId === run.id;
                        return (
                          <div
                            key={run.id}
                            className={`group px-4 py-3 flex items-center gap-2 transition-colors ${
                              selected ? 'bg-raised' : 'bg-canvas hover:bg-panel'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setActiveRunId(run.id);
                                setAgentPanelTab('chat');
                              }}
                              className="min-w-0 flex-1 text-left cursor-pointer"
                            >
                              <div className="text-xs font-medium text-text truncate">
                                {run.title}
                              </div>
                              <div className="text-[11px] font-mono text-muted mt-0.5 tabular-nums">
                                {run.messages.length} msgs · {formatRelativeTime(run.updatedAt)}
                              </div>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRuns((prev) => prev.filter((r) => r.id !== run.id));
                                if (activeRunId === run.id) setActiveRunId(null);
                              }}
                              title="Delete run"
                              className="w-7 h-7 rounded inline-flex items-center justify-center text-muted hover:text-error opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {agentPanelTab === 'chat' && (
                <>
                  <div className="flex-1 overflow-y-auto p-4 space-y-4">
                    {!activeRun || activeRun.messages.length === 0 ? (
                      <div className="space-y-4 pt-2">
                        <div className="space-y-1">
                          <h1 className="text-[15px] font-semibold text-text">
                            Coding agent
                          </h1>
                          <p className="text-xs text-muted leading-relaxed">
                            Ask the agent to read, edit, or create workspace files using your active sub-agents, skills, and connectors.
                          </p>
                        </div>
                        <div className="space-y-2">
                          {STARTER_PROMPTS.map((item) => (
                            <button
                              key={item.title}
                              type="button"
                              onClick={() => sendPrompt(item.prompt)}
                              className="w-full text-left p-3 rounded border border-hairline bg-panel hover:bg-raised transition-colors cursor-pointer"
                            >
                              <div className="text-xs font-medium text-text">
                                {item.title}
                              </div>
                              <p className="text-[11px] text-muted mt-1 line-clamp-2 leading-snug">
                                {item.prompt}
                              </p>
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      activeRun.messages.map((msg) => {
                        if (msg.role === 'user') {
                          return (
                            <div key={msg.id} className="flex justify-end">
                              <div className="max-w-[88%] rounded bg-raised border border-hairline text-text px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap">
                                {msg.text}
                              </div>
                            </div>
                          );
                        }

                        if (msg.role === 'error') {
                          return (
                            <div
                              key={msg.id}
                              className="flex items-start gap-2 rounded border border-error/40 bg-panel p-3 text-xs text-error"
                            >
                              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                              <span>{msg.text}</span>
                            </div>
                          );
                        }

                        const msgArtifacts = (msg.artifactIds ?? [])
                          .map((id) => artifactMap.get(id))
                          .filter((a): a is WorkspaceArtifact => Boolean(a));

                        return (
                          <div key={msg.id} className="space-y-2">
                            <div className="rounded border border-hairline bg-panel px-3.5 py-3 text-xs">
                              {msg.text ? (
                                <MarkdownView content={msg.text} />
                              ) : (
                                <p className="text-muted">
                                  {streamingPhase || 'Working...'}
                                </p>
                              )}

                              {msg.modifiedFiles && msg.modifiedFiles.length > 0 && (
                                <div className="mt-3 pt-2.5 border-t border-hairline space-y-1.5">
                                  <div className="text-[11px] font-medium text-muted">
                                    Updated files
                                  </div>
                                  <div className="flex flex-wrap gap-1.5">
                                    {msg.modifiedFiles.map((filePath) => (
                                      <button
                                        key={filePath}
                                        type="button"
                                        onClick={() => {
                                          setActiveFilePath(filePath);
                                          setEditorMode('code');
                                          setWsMobilePane('editor');
                                        }}
                                        className="inline-flex items-center gap-1.5 px-2 py-1 text-[11px] font-mono rounded bg-canvas border border-hairline text-text hover:border-muted transition-colors cursor-pointer"
                                      >
                                        <CheckCircle2 className="w-3 h-3 text-success shrink-0" />
                                        <FileCode2 className="w-3 h-3 text-muted shrink-0" />
                                        <span>{filePath}</span>
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {msgArtifacts.length > 0 && (
                                <div className="mt-3 pt-2.5 border-t border-hairline space-y-1.5">
                                  {msgArtifacts.map((art) => (
                                    <div
                                      key={art.id}
                                      className="flex items-center justify-between gap-2 p-2 rounded bg-canvas border border-hairline"
                                    >
                                      <button
                                        type="button"
                                        onClick={() => handleOpenArtifact(art.id)}
                                        className="flex items-center gap-2 min-w-0 text-left cursor-pointer"
                                      >
                                        <FileText className="w-3.5 h-3.5 text-warning shrink-0" />
                                        <div className="min-w-0">
                                          <div className="text-[11px] font-medium text-text truncate">
                                            {art.filename}
                                          </div>
                                          <div className="text-[10px] font-mono text-muted">
                                            {formatBytes(art.sizeBytes)}
                                          </div>
                                        </div>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => downloadArtifact(art)}
                                        className="h-7 px-2.5 text-[11px] font-medium bg-primary text-on-primary rounded hover:opacity-90 transition-opacity cursor-pointer"
                                      >
                                        Save
                                      </button>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                    <div ref={messagesEndRef} />
                  </div>

                  <div className="shrink-0 p-3 border-t border-hairline bg-panel">
                    <div className="rounded border border-hairline bg-canvas focus-within:border-focus-ring focus-within:ring-1 focus-within:ring-focus-ring">
                      <textarea
                        ref={textareaRef}
                        rows={2}
                        value={promptInput}
                        onChange={(e) => setPromptInput(e.target.value)}
                        onKeyDown={handleComposerKeyDown}
                        placeholder="Instruct the agent to edit code, import a repo, or research..."
                        className="w-full px-3 pt-2.5 pb-1.5 bg-transparent text-xs text-text placeholder:text-muted focus:outline-none resize-none leading-relaxed"
                      />
                      <div className="px-2.5 pb-2 pt-1 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[11px] font-mono text-muted min-w-0 overflow-hidden">
                          <button
                            type="button"
                            onClick={() => setModelModalOpen(true)}
                            className="text-text hover:text-agent-active truncate max-w-[118px] cursor-pointer"
                            title={`Active model: ${modelConfig.id}`}
                          >
                            {modelConfig.id}
                          </button>
                          <span aria-hidden="true">·</span>
                          <button
                            type="button"
                            onClick={() => setActiveTab('agents')}
                            className="hover:text-text whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {enabledSubAgents.length} agents
                          </button>
                          <span aria-hidden="true">·</span>
                          <button
                            type="button"
                            onClick={() => setActiveTab('skills')}
                            className="hover:text-text whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {enabledSkills.length} skills
                          </button>
                          <span aria-hidden="true" className="hidden sm:inline">·</span>
                          <button
                            type="button"
                            onClick={() => setActiveTab('connectors')}
                            className="hidden sm:inline hover:text-text whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {enabledConnectorsCount} conn
                          </button>
                        </div>
                        {isStreaming ? (
                          <button
                            type="button"
                            onClick={handleStopStream}
                            className="h-7 px-2.5 inline-flex items-center gap-1 text-xs font-medium text-text bg-raised border border-hairline rounded hover:border-muted transition-colors cursor-pointer shrink-0"
                          >
                            <Square className="w-3 h-3 fill-current" />
                            <span>Stop</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={!promptInput.trim()}
                            onClick={() => sendPrompt(promptInput)}
                            className="h-7 px-2.5 inline-flex items-center gap-1 text-xs font-medium bg-primary text-on-primary rounded hover:opacity-90 disabled:opacity-40 transition-opacity cursor-pointer shrink-0"
                          >
                            <span>Run</span>
                            <ArrowUp className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </section>
          </div>

          <div
            role="tablist"
            aria-label="Workspace panes"
            className="lg:hidden grid grid-cols-3 border-t border-hairline bg-panel shrink-0"
          >
            {(['files', 'editor', 'agent'] as const).map((pane) => {
              const active = wsMobilePane === pane;
              return (
                <button
                  key={pane}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setWsMobilePane(pane)}
                  className={`min-h-[44px] text-xs font-medium capitalize border-t-2 transition-colors cursor-pointer ${
                    active
                      ? 'text-text border-primary bg-raised'
                      : 'text-muted border-transparent hover:text-text'
                  }`}
                >
                  {pane}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {activeTab === 'agents' && (
        <AgentsView
          subAgents={subAgents}
          workspaceModelId={modelConfig.id}
          onCreateSubAgent={handleCreateSubAgent}
          onUpdateSubAgent={handleUpdateSubAgent}
          onDeleteSubAgent={handleDeleteSubAgent}
          onResetDefaults={handleResetSubAgents}
          onRunWithSubAgent={handleRunWithSubAgent}
        />
      )}

      {activeTab === 'skills' && (
        <SkillsView
          skills={skills}
          onCreateSkill={handleCreateSkill}
          onUpdateSkill={handleUpdateSkill}
          onDeleteSkill={handleDeleteSkill}
        />
      )}

      {activeTab === 'connectors' && (
        <ConnectorsView
          connectors={connectors}
          onToggleConnector={handleToggleConnector}
          onUpdateConnector={handleUpdateConnector}
          onAddConnector={handleAddConnector}
          onDeleteConnector={handleDeleteConnector}
          onImportProjectFiles={handleImportProjectFiles}
        />
      )}

      {activeTab === 'feed' && (
        <LiveFeedView
          runs={runs}
          activeStreamingRunId={isStreaming ? activeRunId : null}
          onOpenRun={(runId) => {
            setActiveRunId(runId);
            setAgentPanelTab('chat');
            setActiveTab('workspace');
            setWsMobilePane('agent');
          }}
          onRunAgentPrompt={(p) => sendPrompt(p)}
          onSaveArtifact={handleCreateArtifact}
        />
      )}

      {newRunModalOpen && (
        <NewRunModal
          subAgents={subAgents}
          skills={skills}
          modelId={modelConfig.id}
          onStartBlank={handleNewRun}
          onStartRun={(prompt) => sendPrompt(prompt, { fresh: true })}
          onClose={() => setNewRunModalOpen(false)}
        />
      )}

      {modelModalOpen && (
        <ModelSettingsModal
          config={modelConfig}
          theme={theme}
          onThemeChange={setTheme}
          onExportBundle={handleExportBundle}
          onImportBundleClick={() => importInputRef.current?.click()}
          onSave={(next) => {
            setModelConfig(next);
            showToast('ok', `Active model set to ${next.id}`);
          }}
          onClose={() => setModelModalOpen(false)}
        />
      )}

      {toast && (
        <div
          role="status"
          style={{ boxShadow: 'var(--modal-shadow)' }}
          className="fixed bottom-4 left-4 z-50 px-3.5 py-2.5 rounded bg-panel border border-hairline flex items-center gap-2 text-xs font-medium text-text max-w-xs"
        >
          {toast.kind === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-error shrink-0" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      <OfflineIndicator />
    </div>
  );
}
