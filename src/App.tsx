import {
  AlertCircle,
  ArrowUp,
  CheckCircle2,
  FileCode2,
  FileText,
  FolderTree,
  MessageSquarePlus,
  Mic,
  MicOff,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Square,
  Trash2,
  X,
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
import { ChatComposerPlusMenu } from './components/ChatComposerPlusMenu';
import { CodeEditorPane } from './components/CodeEditorPane';
import { CodingSpaceView } from './components/CodingSpaceView';
import { ContextWindowMeter } from './components/ContextWindowMeter';
import { ExecutionInspector } from './components/ExecutionInspector';
import { FileContextPicker } from './components/FileContextPicker';
import { LiveFeedView } from './components/LiveFeedView';
import { MarkdownView } from './components/MarkdownView';
import { ModelSettingsModal } from './components/ModelSettingsModal';
import { NewRunModal } from './components/NewRunModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { SkillsView } from './components/SkillsView';
import { useVoiceInput } from './hooks/useVoiceInput';
import type {
  AgentRun,
  ChatAttachment,
  ChatMessage,
  ExecutionStep,
  ModelConfig,
  PersonaPreset,
  ProjectFile,
  SavedDiffRecord,
  SyncState,
  TaskStatus,
  UsageQuotaConfig,
  UsageRecord,
  UsageStats,
  VibecodeToolLink,
  WorkspaceArtifact,
  WorkspaceConnector,
  WorkspaceSkill,
  WorkspaceSubAgent,
  WorkspaceTab,
  WorkspaceTaskSummary,
} from './types';
import {
  autoBundleRelevantFiles,
  buildBundledContextBlock,
} from './utils/contextBundler';
import {
  idbGet,
  idbListDiffs,
  idbListUsage,
  idbSaveDiff,
  idbSet,
  idbUpsertUsage,
} from './utils/db';
import { computeLineDiff } from './utils/diff';
import {
  createDefaultPersonas,
  createDefaultSubAgents,
  createStarterCodingFiles,
  createStarterProjectFiles,
  detectFileLanguage,
  downloadArtifact,
  estimateTokens,
  exportWorkspaceBundle,
  formatBytes,
  formatRelativeTime,
  getDateKey,
  getWeekKey,
  loadDynamicMcpRouting,
  loadStoredArtifacts,
  loadStoredCodingFiles,
  loadStoredCodingRuns,
  loadStoredConnectors,
  loadStoredModelConfig,
  loadStoredPersonas,
  loadStoredProjectFiles,
  loadStoredQuotaConfig,
  loadStoredRuns,
  loadStoredSkills,
  loadStoredSubAgents,
  loadStoredSyncState,
  loadStoredTheme,
  loadStoredToolLinks,
  parseWorkspaceBundle,
  saveDynamicMcpRouting,
  saveStoredArtifacts,
  saveStoredCodingFiles,
  saveStoredCodingRuns,
  saveStoredConnectors,
  saveStoredModelConfig,
  saveStoredPersonas,
  saveStoredProjectFiles,
  saveStoredQuotaConfig,
  saveStoredRuns,
  saveStoredSkills,
  saveStoredSubAgents,
  saveStoredSyncState,
  saveStoredTheme,
  saveStoredToolLinks,
} from './utils/workspace';

const NAV_ITEMS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'coding', label: 'Vibecode' },
  { id: 'workspace', label: 'Workspace' },
  { id: 'agents', label: 'Agents' },
  { id: 'skills', label: 'Skills' },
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
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('coding');
  const [agentPanelTab, setAgentPanelTab] = useState<AgentPanelTab>('chat');

  const [runs, setRuns] = useState<AgentRun[]>(() => loadStoredRuns());
  const [artifacts, setArtifacts] = useState<WorkspaceArtifact[]>(() => loadStoredArtifacts());
  const [projectFiles, setProjectFiles] = useState<ProjectFile[]>(() => loadStoredProjectFiles());
  const [codingFiles, setCodingFiles] = useState<ProjectFile[]>(() => loadStoredCodingFiles());
  const [codingRuns, setCodingRuns] = useState<AgentRun[]>(() => loadStoredCodingRuns());
  const [toolLinks, setToolLinks] = useState<VibecodeToolLink[]>(() => loadStoredToolLinks());
  const [skills, setSkills] = useState<WorkspaceSkill[]>(() => loadStoredSkills());
  const [subAgents, setSubAgents] = useState<WorkspaceSubAgent[]>(() =>
    loadStoredSubAgents(),
  );
  const [personas, setPersonas] = useState<PersonaPreset[]>(() => loadStoredPersonas());
  const [connectors, setConnectors] = useState<WorkspaceConnector[]>(() =>
    loadStoredConnectors(),
  );
  const [modelConfig, setModelConfig] = useState<ModelConfig>(() => loadStoredModelConfig());
  const [usageRecords, setUsageRecords] = useState<UsageRecord[]>([]);
  const [quotaConfig, setQuotaConfig] = useState<UsageQuotaConfig>(() =>
    loadStoredQuotaConfig(),
  );
  const [savedDiffs, setSavedDiffs] = useState<SavedDiffRecord[]>([]);
  const [syncState, setSyncState] = useState<SyncState>(() => loadStoredSyncState());
  const [dynamicMcpRouting, setDynamicMcpRouting] = useState<boolean>(() =>
    loadDynamicMcpRouting(),
  );
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [newRunModalOpen, setNewRunModalOpen] = useState(false);
  const [vibecodeLaunch, setVibecodeLaunch] = useState<{ id: number; prompt?: string } | null>(
    null,
  );
  const [wsMobilePane, setWsMobilePane] = useState<'files' | 'editor' | 'agent'>('editor');

  const [wsTargetSlug, setWsTargetSlug] = useState<string>('shadow-swarm');
  const [wsPersonaId, setWsPersonaId] = useState<string | null>(null);
  const [wsAttachments, setWsAttachments] = useState<ChatAttachment[]>([]);
  const [wsBundledPaths, setWsBundledPaths] = useState<string[]>([]);
  const [wsFilePickerOpen, setWsFilePickerOpen] = useState(false);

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
  const idbReadyRef = useRef(false);

  const voice = useVoiceInput(
    useCallback((text: string) => {
      setPromptInput((prev) => (prev ? `${prev.trimEnd()} ${text}` : text));
    }, []),
  );

  // Sync theme classes for both Tailwind dark: variants and Stitch CSS variables
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    root.classList.toggle('theme-light', theme === 'light');
    saveStoredTheme(theme);
  }, [theme]);

  // Hydrate persistent records from IndexedDB on startup
  useEffect(() => {
    let active = true;
    (async () => {
      const [idbRuns, idbCodingRuns, idbArtifacts, idbPersonas, idbDiffs, idbUsage] =
        await Promise.all([
          idbGet<AgentRun[]>('runs'),
          idbGet<AgentRun[]>('codingRuns'),
          idbGet<WorkspaceArtifact[]>('artifacts'),
          idbGet<PersonaPreset[]>('personas'),
          idbListDiffs(200),
          idbListUsage(),
        ]);
      if (!active) return;
      if (Array.isArray(idbRuns) && idbRuns.length > 0) {
        setRuns(idbRuns);
        setActiveRunId((prev) => prev ?? idbRuns[0].id);
      }
      if (Array.isArray(idbCodingRuns) && idbCodingRuns.length > 0) {
        setCodingRuns(idbCodingRuns);
      }
      if (Array.isArray(idbArtifacts) && idbArtifacts.length > 0) {
        setArtifacts(idbArtifacts);
      }
      if (Array.isArray(idbPersonas) && idbPersonas.length > 0) {
        setPersonas(idbPersonas);
      }
      if (idbDiffs.length > 0) {
        setSavedDiffs(idbDiffs);
      }
      if (idbUsage.length > 0) {
        setUsageRecords(idbUsage);
      }
      idbReadyRef.current = true;
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    saveStoredRuns(runs);
    if (idbReadyRef.current) void idbSet('runs', runs);
  }, [runs]);
  useEffect(() => {
    saveStoredArtifacts(artifacts);
    if (idbReadyRef.current) void idbSet('artifacts', artifacts);
  }, [artifacts]);
  useEffect(() => {
    saveStoredProjectFiles(projectFiles);
  }, [projectFiles]);
  useEffect(() => {
    saveStoredCodingFiles(codingFiles);
  }, [codingFiles]);
  useEffect(() => {
    saveStoredCodingRuns(codingRuns);
    if (idbReadyRef.current) void idbSet('codingRuns', codingRuns);
  }, [codingRuns]);
  useEffect(() => {
    saveStoredToolLinks(toolLinks);
  }, [toolLinks]);
  useEffect(() => {
    saveStoredSkills(skills);
  }, [skills]);
  useEffect(() => {
    saveStoredSubAgents(subAgents);
  }, [subAgents]);
  useEffect(() => {
    saveStoredPersonas(personas);
    if (idbReadyRef.current) void idbSet('personas', personas);
  }, [personas]);
  useEffect(() => {
    saveStoredConnectors(connectors);
  }, [connectors]);
  useEffect(() => {
    saveStoredModelConfig(modelConfig);
  }, [modelConfig]);
  useEffect(() => {
    saveStoredQuotaConfig(quotaConfig);
  }, [quotaConfig]);
  useEffect(() => {
    saveStoredSyncState(syncState);
  }, [syncState]);
  useEffect(() => {
    saveDynamicMcpRouting(dynamicMcpRouting);
  }, [dynamicMcpRouting]);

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
  const wsActivePersona = useMemo(
    () => personas.find((p) => p.id === wsPersonaId) ?? null,
    [personas, wsPersonaId],
  );
  const wsContextBreakdown = useMemo(() => {
    const historyText = activeRun
      ? activeRun.messages.map((m) => m.text).join('\n')
      : '';
    const bundledText = wsBundledPaths.length
      ? projectFiles
          .filter((f) => wsBundledPaths.includes(f.path))
          .map((f) => f.content)
          .join('\n')
      : '';
    const skillMetaText = enabledSkills
      .map((s) => `${s.name} ${s.description} ${(s.triggers ?? []).join(' ')}`)
      .join('\n');
    const attachmentTokens = wsAttachments.reduce(
      (sum, a) => sum + (a.kind === 'image' ? 258 : a.kind === 'document' ? 1000 : estimateTokens(a.textContent ?? '')),
      0,
    );
    return {
      promptTokens: estimateTokens(promptInput),
      bundledTokens: estimateTokens(bundledText),
      historyTokens: estimateTokens(historyText),
      attachmentTokens,
      skillMetaTokens: estimateTokens(skillMetaText),
    };
  }, [activeRun, enabledSkills, projectFiles, promptInput, wsAttachments, wsBundledPaths]);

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
    setWsTargetSlug(agent.slug);
    window.setTimeout(() => textareaRef.current?.focus(), 60);
  }, []);

  const handleCreatePersona = useCallback((persona: PersonaPreset) => {
    setPersonas((prev) => [persona, ...prev]);
  }, []);

  const handleUpdatePersona = useCallback((id: string, patch: Partial<PersonaPreset>) => {
    setPersonas((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  }, []);

  const handleDeletePersona = useCallback(
    (id: string) => {
      setPersonas((prev) => prev.filter((p) => p.id !== id));
      if (wsPersonaId === id) setWsPersonaId(null);
    },
    [wsPersonaId],
  );

  const handleResetPersonas = useCallback(() => {
    setPersonas(createDefaultPersonas());
    showToast('ok', 'Default personas restored.');
  }, [showToast]);

  const handleRecordUsage = useCallback((modelId: string, usage?: UsageStats) => {
    if (!usage) return;
    const input = usage.inputTokens ?? 0;
    const output = usage.outputTokens ?? 0;
    const total = usage.totalTokens ?? input + output;
    if (total <= 0) return;
    const date = getDateKey();
    const weekKey = getWeekKey();
    const source: 'ai_studio' | 'antigravity' = modelId.startsWith('antigravity-')
      ? 'antigravity'
      : 'ai_studio';
    const id = `${date}_${source}_${modelId}`;
    const now = new Date().toISOString();
    setUsageRecords((prev) => {
      const existing = prev.find((r) => r.id === id);
      const nextRecord: UsageRecord = existing
        ? {
            ...existing,
            requests: existing.requests + 1,
            inputTokens: existing.inputTokens + input,
            outputTokens: existing.outputTokens + output,
            totalTokens: existing.totalTokens + total,
            updatedAt: now,
          }
        : {
            id,
            date,
            weekKey,
            source,
            modelId,
            requests: 1,
            inputTokens: input,
            outputTokens: output,
            totalTokens: total,
            updatedAt: now,
          };
      void idbUpsertUsage(nextRecord);
      return existing
        ? prev.map((r) => (r.id === id ? nextRecord : r))
        : [nextRecord, ...prev];
    });
  }, []);

  const handlePersistDiff = useCallback((record: SavedDiffRecord) => {
    void idbSaveDiff(record);
    setSavedDiffs((prev) => [record, ...prev].slice(0, 200));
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
    async (rawPrompt: string, options?: { fresh?: boolean; resumeRun?: AgentRun }) => {
      const resumeTarget = options?.resumeRun;
      const resumeTaskId = resumeTarget?.taskId;
      const prompt = resumeTaskId
        ? rawPrompt.trim() || resumeTarget.title || 'Resume task'
        : rawPrompt.trim();
      if (!prompt || isStreaming) return;

      const now = new Date().toISOString();
      const forceFresh = !resumeTaskId && Boolean(options?.fresh);
      let runId = resumeTarget ? resumeTarget.id : forceFresh ? null : activeRunId;
      let previousInteractionId = resumeTarget
        ? resumeTarget.lastInteractionId
        : forceFresh
          ? undefined
          : activeRun?.lastInteractionId;

      const targetAgent =
        wsTargetSlug && wsTargetSlug !== 'shadow-swarm'
          ? enabledSubAgents.find((a) => a.slug === wsTargetSlug)
          : undefined;
      const fullPrompt = targetAgent
        ? `Delegate directly to ${targetAgent.name} (${targetAgent.slug}):\n\n${prompt}`
        : prompt;

      const selectedAttachments = resumeTaskId ? [] : [...wsAttachments];
      const autoPaths = resumeTaskId
        ? []
        : wsBundledPaths.length > 0
          ? wsBundledPaths
          : autoBundleRelevantFiles({
              files: projectFiles,
              prompt,
              activeFilePath,
              maxDepth: 2,
              maxFiles: 6,
            });
      const bundledContext = resumeTaskId ? '' : buildBundledContextBlock(projectFiles, autoPaths);

      const userMsg: ChatMessage = {
        id: `msg-u-${Date.now()}`,
        role: 'user',
        text: prompt,
        timestamp: now,
        attachments: selectedAttachments.length > 0 ? selectedAttachments : undefined,
        personaName: wsActivePersona?.name,
        bundledFiles: autoPaths.length > 0 ? autoPaths : undefined,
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

      if (resumeTarget) {
        const targetId = resumeTarget.id;
        runId = targetId;
        setRuns((prev) =>
          prev.map((r) =>
            r.id === targetId
              ? {
                  ...r,
                  taskStatus: 'running',
                  taskError: undefined,
                  taskWaitUntil: undefined,
                  updatedAt: now,
                  messages: [...r.messages, assistantMsg],
                }
              : r,
          ),
        );
        setActiveRunId(targetId);
      } else if (!runId || !activeRun || forceFresh) {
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
      if (!resumeTaskId) {
        setPromptInput('');
        setWsAttachments([]);
      }
      setIsStreaming(true);
      setStreamingPhase(resumeTaskId ? 'Resuming persisted task...' : 'Starting run...');

      const controller = new AbortController();
      abortRef.current = controller;

      const fileSnapshotMap = new Map(projectFiles.map((f) => [f.path, f.content]));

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

      const requestBody = resumeTaskId
        ? {
            taskSpace: 'workspace',
            runId,
            resumeTaskId,
            modelConfig,
          }
        : {
            taskSpace: 'workspace',
            runId,
            prompt: fullPrompt,
            previousInteractionId,
            modelConfig,
            persona: wsActivePersona
              ? {
                  name: wsActivePersona.name,
                  instructions: wsActivePersona.instructions,
                  temperature: wsActivePersona.temperature,
                  maxOutputTokens: wsActivePersona.maxOutputTokens,
                  thinkingLevel: wsActivePersona.thinkingLevel,
                }
              : undefined,
            dynamicMcpRouting,
            bundledContext,
            attachments: selectedAttachments.map((a) => ({
              kind: a.kind,
              name: a.name,
              mimeType: a.mimeType,
              base64Data: a.base64Data,
              textContent: a.textContent,
            })),
            projectFiles: projectFiles.map((f) => ({
              path: f.path,
              content: f.content,
              language: f.language,
            })),
            skills: enabledSkills.map((s) => ({
              name: s.name,
              description: s.description,
              triggers: s.triggers,
              instructions: s.instructions,
            })),
            subAgents: enabledSubAgents.map((a) => ({
              id: a.id,
              slug: a.slug,
              name: a.name,
              description: a.description,
              instructions: a.instructions,
              modelId: a.modelId,
              thinkingLevel: a.thinkingLevel,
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
          };

      try {
        const res = await fetch('/api/agent/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify(requestBody),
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
              const beforeContent = fileSnapshotMap.get(written.path);
              if (beforeContent !== undefined && beforeContent !== written.content) {
                const diffLines = computeLineDiff(beforeContent, written.content);
                handlePersistDiff({
                  id: `diff-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  space: 'workspace',
                  filePath: written.path,
                  before: beforeContent,
                  after: written.content,
                  added: diffLines.filter((l) => l.type === 'add').length,
                  removed: diffLines.filter((l) => l.type === 'remove').length,
                  runId: runId ?? undefined,
                  createdAt: new Date().toISOString(),
                });
              }
              fileSnapshotMap.set(written.path, written.content);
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
              fileSnapshotMap.delete(delPath);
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
            } else if (eventName === 'task_state') {
              const summary = payload as unknown as WorkspaceTaskSummary;
              setRuns((prev) =>
                prev.map((r) =>
                  r.id === runId
                    ? {
                        ...r,
                        taskId: summary.id,
                        taskStatus: summary.status,
                        taskStage: summary.stage,
                        taskWaitUntil: summary.waitUntil,
                        taskError: summary.errorMessage,
                      }
                    : r,
                ),
              );
            } else if (eventName === 'done') {
              const interactionId =
                typeof payload.interactionId === 'string'
                  ? payload.interactionId
                  : undefined;
              const usage = payload.usage as UsageStats | undefined;
              const finalText = typeof payload.text === 'string' ? payload.text : '';
              const modelMeta =
                typeof payload.modelUsed === 'string'
                  ? {
                      requestedModel: String(payload.requestedModel ?? modelConfig.id),
                      modelUsed: String(payload.modelUsed),
                      provider: typeof payload.provider === 'string' ? payload.provider : undefined,
                      modelClassLabel:
                        typeof payload.modelClassLabel === 'string'
                          ? payload.modelClassLabel
                          : undefined,
                      substituted: Boolean(payload.substituted),
                      fallbackReason:
                        typeof payload.fallbackReason === 'string'
                          ? payload.fallbackReason
                          : undefined,
                      succeeded: payload.succeeded !== false,
                    }
                  : undefined;
              handleRecordUsage(modelMeta?.modelUsed ?? modelConfig.id, usage);
              updateAssistantMessage(
                (m) => ({
                  ...m,
                  text: finalText || m.text || 'Done.',
                  interactionId,
                  usage,
                  modelMeta,
                }),
                {
                  ...(interactionId ? { lastInteractionId: interactionId } : {}),
                  ...(typeof payload.taskId === 'string' ? { taskId: payload.taskId } : {}),
                  taskStatus: 'completed',
                  taskStage: 'completed',
                  taskWaitUntil: undefined,
                  taskError: undefined,
                },
              );
            } else if (eventName === 'error') {
              const message = String(payload.message ?? 'Agent request failed.');
              const taskStatus: TaskStatus =
                payload.taskStatus === 'waiting_for_provider' ? 'waiting_for_provider' : 'recoverable';
              updateAssistantMessage(
                (m) => ({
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
                }),
                {
                  ...(typeof payload.taskId === 'string' ? { taskId: payload.taskId } : {}),
                  taskStatus,
                  taskWaitUntil: typeof payload.waitUntil === 'string' ? payload.waitUntil : undefined,
                  taskError: message,
                },
              );
            }
          }
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') {
          updateAssistantMessage(
            (m) => ({
              ...m,
              text: m.text ? `${m.text}\n\n*(Stopped)*` : 'Run stopped.',
            }),
            {
              taskStatus: 'recoverable',
              taskStage: 'stopped_by_user',
            },
          );
        } else {
          const message = err instanceof Error ? err.message : 'Network error.';
          updateAssistantMessage(
            (m) => ({
              ...m,
              role: 'error',
              text: message,
            }),
            {
              taskStatus: 'recoverable',
              taskError: message,
            },
          );
        }
      } finally {
        setIsStreaming(false);
        setStreamingPhase('');
        abortRef.current = null;
      }
    },
    [
      activeFilePath,
      activeRun,
      activeRunId,
      connectors,
      dynamicMcpRouting,
      enabledSkills,
      enabledSubAgents,
      handlePersistDiff,
      handleRecordUsage,
      isStreaming,
      modelConfig,
      projectFiles,
      wsActivePersona,
      wsAttachments,
      wsBundledPaths,
      wsTargetSlug,
    ],
  );

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendPrompt(promptInput);
    }
  };

  const handleSaveCodingFile = useCallback(
    (path: string, content: string, source: 'user' | 'agent' | 'github' = 'user') => {
      const cleaned = path.trim().replace(/^\/+/, '');
      if (!cleaned) return;
      const language = detectFileLanguage(cleaned);
      const updatedAt = new Date().toISOString();
      setCodingFiles((prev) => {
        const idx = prev.findIndex((f) => f.path === cleaned);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = { ...next[idx], content, language, updatedAt, source };
          return next;
        }
        return [...prev, { path: cleaned, content, language, updatedAt, source }];
      });
    },
    [],
  );

  const handleDeleteCodingFile = useCallback((path: string) => {
    setCodingFiles((prev) => prev.filter((f) => f.path !== path));
  }, []);

  const handleResetCodingFiles = useCallback(() => {
    setCodingFiles(createStarterCodingFiles());
  }, []);

  const handleAddToolLink = useCallback((link: VibecodeToolLink) => {
    setToolLinks((prev) => [...prev, link]);
  }, []);

  const handleDeleteToolLink = useCallback((id: string) => {
    setToolLinks((prev) => prev.filter((l) => l.id !== id));
  }, []);

  const buildSyncSnapshot = useCallback(
    () => ({
      version: 6,
      exportedAt: new Date().toISOString(),
      runs,
      artifacts,
      projectFiles,
      codingFiles,
      codingRuns,
      toolLinks,
      skills,
      subAgents,
      personas,
      connectors,
      modelConfig,
      savedDiffs,
      usageRecords,
      quotaConfig,
      dynamicMcpRouting,
    }),
    [
      artifacts,
      codingFiles,
      codingRuns,
      connectors,
      dynamicMcpRouting,
      modelConfig,
      personas,
      projectFiles,
      quotaConfig,
      runs,
      savedDiffs,
      skills,
      subAgents,
      toolLinks,
      usageRecords,
    ],
  );

  const applyImportedSnapshot = useCallback(
    (bundle: ReturnType<typeof parseWorkspaceBundle>) => {
      if (bundle.runs.length > 0) setRuns(bundle.runs);
      if (bundle.artifacts.length > 0) setArtifacts(bundle.artifacts);
      if (bundle.projectFiles && bundle.projectFiles.length > 0) {
        setProjectFiles(bundle.projectFiles);
        setActiveFilePath(bundle.projectFiles[0].path);
      }
      if (bundle.codingFiles && bundle.codingFiles.length > 0) {
        setCodingFiles(bundle.codingFiles);
      }
      if (bundle.codingRuns && bundle.codingRuns.length > 0) {
        setCodingRuns(bundle.codingRuns);
      }
      if (bundle.toolLinks && bundle.toolLinks.length > 0) {
        setToolLinks(bundle.toolLinks);
      }
      if (bundle.skills && bundle.skills.length > 0) setSkills(bundle.skills);
      if (bundle.subAgents && bundle.subAgents.length > 0) setSubAgents(bundle.subAgents);
      if (bundle.personas && bundle.personas.length > 0) setPersonas(bundle.personas);
      if (bundle.connectors && bundle.connectors.length > 0) {
        setConnectors(bundle.connectors);
      }
      if (bundle.modelConfig) {
        setModelConfig(bundle.modelConfig);
      }
      if (bundle.savedDiffs && bundle.savedDiffs.length > 0) {
        setSavedDiffs(bundle.savedDiffs);
        for (const diff of bundle.savedDiffs) void idbSaveDiff(diff);
      }
      if (bundle.usageRecords && bundle.usageRecords.length > 0) {
        setUsageRecords(bundle.usageRecords);
        for (const rec of bundle.usageRecords) void idbUpsertUsage(rec);
      }
      if (bundle.quotaConfig) setQuotaConfig(bundle.quotaConfig);
      if (typeof bundle.dynamicMcpRouting === 'boolean') {
        setDynamicMcpRouting(bundle.dynamicMcpRouting);
      }
    },
    [],
  );

  const handleSyncCreate = useCallback(async () => {
    try {
      const res = await fetch('/api/sync/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ snapshot: buildSyncSnapshot() }),
      });
      const data = (await res.json()) as { code?: string; updatedAt?: string; error?: string };
      if (!res.ok || !data.code) throw new Error(data.error || 'Could not create sync code.');
      setSyncState((prev) => ({
        ...prev,
        code: data.code!,
        lastSyncedAt: data.updatedAt ?? new Date().toISOString(),
      }));
      showToast('ok', `Sync code ${data.code} created.`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Sync create failed.');
    }
  }, [buildSyncSnapshot, showToast]);

  const handleSyncPush = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim().toUpperCase();
      if (!code) {
        await handleSyncCreate();
        return;
      }
      try {
        const res = await fetch(`/api/sync/${encodeURIComponent(code)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ snapshot: buildSyncSnapshot() }),
        });
        const data = (await res.json()) as { code?: string; updatedAt?: string; error?: string };
        if (!res.ok || !data.code) throw new Error(data.error || 'Sync push failed.');
        setSyncState((prev) => ({
          ...prev,
          code: data.code!,
          lastSyncedAt: data.updatedAt ?? new Date().toISOString(),
        }));
        showToast('ok', `Pushed snapshot to ${data.code}.`);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Sync push failed.');
      }
    },
    [buildSyncSnapshot, handleSyncCreate, showToast],
  );

  const handleSyncPull = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim().toUpperCase();
      if (!code) {
        showToast('error', 'Enter a sync code first.');
        return;
      }
      try {
        const res = await fetch(`/api/sync/${encodeURIComponent(code)}`);
        const data = (await res.json()) as {
          code?: string;
          updatedAt?: string;
          snapshot?: unknown;
          error?: string;
        };
        if (!res.ok || !data.snapshot) throw new Error(data.error || 'Sync pull failed.');
        const bundle = parseWorkspaceBundle(JSON.stringify(data.snapshot));
        applyImportedSnapshot(bundle);
        setSyncState((prev) => ({
          ...prev,
          code: data.code ?? code,
          lastSyncedAt: data.updatedAt ?? new Date().toISOString(),
        }));
        showToast('ok', `Pulled snapshot from ${data.code ?? code}.`);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Sync pull failed.');
      }
    },
    [applyImportedSnapshot, showToast],
  );

  const handleExportBundle = () => {
    exportWorkspaceBundle({
      runs,
      artifacts,
      projectFiles,
      codingFiles,
      codingRuns,
      toolLinks,
      skills,
      subAgents,
      personas,
      connectors,
      modelConfig,
      savedDiffs,
      usageRecords,
      quotaConfig,
      dynamicMcpRouting,
    });
    showToast('ok', 'Workspace exported as JSON.');
  };

  const handleImportBundle = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const bundle = parseWorkspaceBundle(await file.text());
      applyImportedSnapshot(bundle);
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
            onClick={() => setActiveTab('coding')}
            className="inline-flex items-center gap-2.5 rounded-md text-primary whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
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

        <nav aria-label="Primary navigation" className="flex items-center h-full md:gap-5 lg:gap-7 justify-self-center">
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
            className="w-9 h-9 rounded-md inline-flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
          >
            <SlidersHorizontal className="w-[18px] h-[18px]" />
          </button>
          <button
            type="button"
            onClick={() => setNewRunModalOpen(true)}
            className="h-9 px-4 rounded-md bg-primary text-on-primary text-sm font-medium inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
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
            onClick={() => setActiveTab('coding')}
            className="inline-flex items-center gap-2 rounded-md text-primary whitespace-nowrap shrink-0 cursor-pointer"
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
              className="w-11 h-11 rounded-md inline-flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
            >
              <SlidersHorizontal className="w-[18px] h-[18px]" />
            </button>
            <button
              type="button"
              onClick={() => setNewRunModalOpen(true)}
              className="min-h-[44px] px-3.5 rounded-md bg-primary text-on-primary text-sm font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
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
                <div role="tablist" aria-label="Agent panel tabs" className="flex items-center h-full gap-4">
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
                        className="w-full h-9 pl-8 pr-3 text-xs rounded-md border border-hairline bg-canvas text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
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
                            Shadow Swarm
                          </h1>
                          <p className="text-xs text-muted leading-relaxed">
                            Ask Shadow Swarm to coordinate The Shadow 5 across workspace files, skills, and MCPs.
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
                            <div key={msg.id} className="flex flex-col items-end gap-1">
                              {msg.attachments && msg.attachments.length > 0 && (
                                <div className="flex flex-wrap justify-end gap-1.5 max-w-[88%]">
                                  {msg.attachments.map((att) =>
                                    att.kind === 'image' && att.base64Data ? (
                                      <img
                                        key={att.id}
                                        src={`data:${att.mimeType};base64,${att.base64Data}`}
                                        alt={att.name}
                                        className="w-16 h-16 object-cover rounded border border-hairline"
                                      />
                                    ) : (
                                      <span
                                        key={att.id}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-panel border border-hairline text-[10px] font-mono text-muted"
                                      >
                                        <Paperclip className="w-2.5 h-2.5" />
                                        {att.name}
                                      </span>
                                    ),
                                  )}
                                </div>
                              )}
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

                              {msg.modelMeta?.substituted && (
                                <div className="mt-2.5 pt-2 border-t border-hairline/50 text-[11px] font-mono text-muted/80 leading-snug">
                                  Model fallback: {msg.modelMeta.requestedModel} {'->'} {msg.modelMeta.modelUsed}
                                  {msg.modelMeta.provider ? ` (${msg.modelMeta.provider})` : ''}
                                  {msg.modelMeta.fallbackReason ? ` · ${msg.modelMeta.fallbackReason}` : ''}
                                  {msg.modelMeta.succeeded ? ' · succeeded' : ' · failed'}
                                </div>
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
                    {!isStreaming &&
                      activeRun?.taskId &&
                      (activeRun.taskStatus === 'waiting_for_provider' ||
                        activeRun.taskStatus === 'recoverable') && (
                        <div className="rounded border border-hairline bg-panel p-3 flex items-center justify-between gap-3">
                          <div className="min-w-0 space-y-0.5">
                            <div className="text-xs font-medium text-warning">
                              {activeRun.taskStatus === 'waiting_for_provider'
                                ? 'Waiting for provider quota'
                                : 'Task paused & saved for recovery'}
                            </div>
                            <div className="text-[11px] font-mono text-muted truncate">
                              {activeRun.taskStage ? `${activeRun.taskStage}` : 'checkpoint ready'}
                              {activeRun.taskWaitUntil
                                ? ` · retry after ${new Date(activeRun.taskWaitUntil).toLocaleTimeString()}`
                                : ''}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void sendPrompt(activeRun.title, { resumeRun: activeRun })}
                            className="h-8 px-3 rounded-md bg-primary text-on-primary text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 shrink-0 cursor-pointer"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>Resume</span>
                          </button>
                        </div>
                      )}
                    <div ref={messagesEndRef} />
                  </div>

                  <div className="shrink-0 p-3 border-t border-hairline bg-panel">
                    {(wsAttachments.length > 0 || wsBundledPaths.length > 0 || voice.error || voice.interim) && (
                      <div className="mb-2 flex flex-wrap items-center gap-1.5">
                        {wsBundledPaths.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setWsFilePickerOpen(true)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-canvas border border-hairline text-[10px] font-mono text-text hover:border-muted cursor-pointer"
                          >
                            <FolderTree className="w-3 h-3 text-muted" />
                            <span>{wsBundledPaths.length} bundled</span>
                          </button>
                        )}
                        {wsAttachments.map((att) => (
                          <span
                            key={att.id}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-canvas border border-hairline text-[10px] font-mono text-text"
                          >
                            <Paperclip className="w-2.5 h-2.5 text-muted" />
                            <span className="max-w-[110px] truncate">{att.name}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setWsAttachments((prev) => prev.filter((x) => x.id !== att.id))
                              }
                              className="text-muted hover:text-error cursor-pointer"
                              aria-label={`Remove ${att.name}`}
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </span>
                        ))}
                        {voice.interim && (
                          <span className="text-[11px] font-mono text-agent-active truncate max-w-full">
                            Listening: {voice.interim}
                          </span>
                        )}
                        {voice.error && (
                          <span className="text-[11px] text-error">{voice.error}</span>
                        )}
                      </div>
                    )}
                    <div className="rounded-md border border-hairline bg-canvas focus-within:border-focus-ring focus-within:ring-1 focus-within:ring-focus-ring">
                      <textarea
                        ref={textareaRef}
                        rows={2}
                        value={promptInput}
                        onChange={(e) => setPromptInput(e.target.value)}
                        onKeyDown={handleComposerKeyDown}
                        placeholder="Instruct Shadow Swarm to edit code, import a repo, or research..."
                        className="w-full px-3 pt-2.5 pb-1.5 bg-transparent text-xs text-text/90 placeholder:text-muted/65 focus:outline-none resize-none leading-relaxed"
                      />
                      <div className="px-2 pb-2 pt-1.5 flex items-center justify-between gap-2 border-t border-hairline/50">
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <ChatComposerPlusMenu
                            subAgents={subAgents}
                            skills={skills}
                            connectors={connectors}
                            personas={personas}
                            selectedAgentSlug={wsTargetSlug}
                            selectedPersonaId={wsPersonaId}
                            dynamicMcpRouting={dynamicMcpRouting}
                            bundledCount={wsBundledPaths.length}
                            onSelectAgent={setWsTargetSlug}
                            onSelectPersona={setWsPersonaId}
                            onToggleSkill={(id) => {
                              const target = skills.find((s) => s.id === id);
                              if (!target) return;
                              handleUpdateSkill(id, {
                                enabled: !target.enabled,
                                updatedAt: new Date().toISOString(),
                              });
                            }}
                            onToggleConnector={handleToggleConnector}
                            onAddConnector={handleAddConnector}
                            onDeleteConnector={handleDeleteConnector}
                            onToggleDynamicMcpRouting={() =>
                              setDynamicMcpRouting((prev) => !prev)
                            }
                            onAddAttachments={(items) =>
                              setWsAttachments((prev) => [...prev, ...items])
                            }
                            onAddProjectFile={(file) => {
                              handleSaveProjectFile(file.path, file.content);
                              setWsBundledPaths((prev) =>
                                prev.includes(file.path) ? prev : [...prev, file.path],
                              );
                            }}
                            onOpenFilePicker={() => setWsFilePickerOpen(true)}
                            onError={(msg) => showToast('error', msg)}
                          />
                          <ContextWindowMeter
                            modelId={modelConfig.id}
                            promptTokens={wsContextBreakdown.promptTokens}
                            bundledTokens={wsContextBreakdown.bundledTokens}
                            historyTokens={wsContextBreakdown.historyTokens}
                            attachmentTokens={wsContextBreakdown.attachmentTokens}
                            skillMetaTokens={wsContextBreakdown.skillMetaTokens}
                            usageRecords={usageRecords}
                            quotaConfig={quotaConfig}
                            onOpenSettings={() => setModelModalOpen(true)}
                          />
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {voice.supported && (
                            <button
                              type="button"
                              onClick={voice.toggle}
                              title={voice.listening ? 'Stop voice prompt' : 'Voice prompt'}
                              aria-label={voice.listening ? 'Stop voice prompt' : 'Voice prompt'}
                              className={`w-8 h-8 rounded-md inline-flex items-center justify-center border transition-colors cursor-pointer ${
                                voice.listening
                                  ? 'border-error bg-error/10 text-error'
                                  : 'border-hairline bg-panel text-muted hover:text-text hover:bg-raised'
                              }`}
                            >
                              {voice.listening ? (
                                <MicOff className="w-3.5 h-3.5" />
                              ) : (
                                <Mic className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                          {isStreaming ? (
                            <button
                              type="button"
                              onClick={handleStopStream}
                              className="h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-text bg-raised border border-hairline rounded-md hover:border-muted transition-colors cursor-pointer shrink-0"
                            >
                              <Square className="w-3 h-3 fill-current" />
                              <span>Stop</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={!promptInput.trim()}
                              onClick={() => sendPrompt(promptInput)}
                              className="h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium bg-primary text-on-primary rounded-md hover:opacity-90 disabled:opacity-40 transition-opacity cursor-pointer shrink-0"
                            >
                              <span>Run</span>
                              <ArrowUp className="w-3 h-3" />
                            </button>
                          )}
                        </div>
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

      {activeTab === 'coding' && (
        <CodingSpaceView
          files={codingFiles}
          runs={codingRuns}
          skills={skills}
          subAgents={subAgents}
          personas={personas}
          connectors={connectors}
          toolLinks={toolLinks}
          modelConfig={modelConfig}
          usageRecords={usageRecords}
          quotaConfig={quotaConfig}
          savedDiffs={savedDiffs}
          dynamicMcpRouting={dynamicMcpRouting}
          onToggleDynamicMcpRouting={() => setDynamicMcpRouting((prev) => !prev)}
          onSaveFile={handleSaveCodingFile}
          onDeleteFile={handleDeleteCodingFile}
          onResetFiles={handleResetCodingFiles}
          onChangeRuns={setCodingRuns}
          onToggleConnector={handleToggleConnector}
          onUpdateConnector={handleUpdateConnector}
          onAddConnector={handleAddConnector}
          onDeleteConnector={handleDeleteConnector}
          onToggleSubAgent={(id) => {
            const target = subAgents.find((a) => a.id === id);
            if (!target) return;
            handleUpdateSubAgent(id, {
              enabled: !target.enabled,
              updatedAt: new Date().toISOString(),
            });
          }}
          onToggleSkill={(id) => {
            const target = skills.find((s) => s.id === id);
            if (!target) return;
            handleUpdateSkill(id, {
              enabled: !target.enabled,
              updatedAt: new Date().toISOString(),
            });
          }}
          onAddToolLink={handleAddToolLink}
          onDeleteToolLink={handleDeleteToolLink}
          onRecordUsage={handleRecordUsage}
          onPersistDiff={handlePersistDiff}
          onOpenSettings={() => setModelModalOpen(true)}
          onShowToast={showToast}
          launchRequest={vibecodeLaunch}
          onConsumeLaunchRequest={() => setVibecodeLaunch(null)}
        />
      )}

      {activeTab === 'agents' && (
        <AgentsView
          subAgents={subAgents}
          personas={personas}
          workspaceModelId={modelConfig.id}
          onCreateSubAgent={handleCreateSubAgent}
          onUpdateSubAgent={handleUpdateSubAgent}
          onDeleteSubAgent={handleDeleteSubAgent}
          onResetDefaults={handleResetSubAgents}
          onRunWithSubAgent={handleRunWithSubAgent}
          onCreatePersona={handleCreatePersona}
          onUpdatePersona={handleUpdatePersona}
          onDeletePersona={handleDeletePersona}
          onResetPersonas={handleResetPersonas}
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
          defaultSpace={activeTab === 'workspace' ? 'workspace' : 'coding'}
          subAgents={subAgents}
          skills={skills}
          modelId={modelConfig.id}
          onStartBlank={(space) => {
            if (space === 'coding') {
              setActiveTab('coding');
              setVibecodeLaunch({ id: Date.now() });
            } else {
              handleNewRun();
            }
          }}
          onStartRun={(space, prompt) => {
            if (space === 'coding') {
              setActiveTab('coding');
              setVibecodeLaunch({ id: Date.now(), prompt });
            } else {
              sendPrompt(prompt, { fresh: true });
            }
          }}
          onClose={() => setNewRunModalOpen(false)}
        />
      )}

      {wsFilePickerOpen && (
        <FileContextPicker
          files={projectFiles}
          selectedPaths={wsBundledPaths}
          activeFilePath={activeFilePath}
          promptHint={promptInput}
          onChange={setWsBundledPaths}
          onClose={() => setWsFilePickerOpen(false)}
        />
      )}

      {modelModalOpen && (
        <ModelSettingsModal
          config={modelConfig}
          theme={theme}
          usageRecords={usageRecords}
          quotaConfig={quotaConfig}
          syncState={syncState}
          onThemeChange={setTheme}
          onQuotaConfigChange={setQuotaConfig}
          onSyncCreate={handleSyncCreate}
          onSyncPush={handleSyncPush}
          onSyncPull={handleSyncPull}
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
