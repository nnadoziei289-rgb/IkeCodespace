import {
  AlertCircle,
  ArrowUp,
  Bug,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  FilePlus2,
  FlaskConical,
  Gauge,
  MessageSquarePlus,
  Mic,
  MicOff,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Square,
  Terminal,
  Trash2,
  Undo2,
  Upload,
  Wand2,
  X,
  Braces,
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
import type {
  AgentRun,
  ChatAttachment,
  ChatMessage,
  ExecutionStep,
  ModelConfig,
  PersonaPreset,
  ProjectFile,
  SavedDiffRecord,
  TaskStatus,
  UsageQuotaConfig,
  UsageRecord,
  UsageStats,
  VibecodeToolLink,
  WorkspaceConnector,
  WorkspaceSkill,
  WorkspaceSubAgent,
  WorkspaceTaskSummary,
} from '../types';
import { useVoiceInput } from '../hooks/useVoiceInput';
import { apiFetch } from '../utils/apiFetch';
import { autoBundleRelevantFiles, buildBundledContextBlock } from '../utils/contextBundler';
import { computeLineDiff } from '../utils/diff';
import {
  buildPreviewSrcDoc,
  DEFAULT_QUOTA_CONFIG,
  detectFileLanguage,
  downloadProjectFile,
  estimateTokens,
  formatRelativeTime,
} from '../utils/workspace';
import { ChatComposerPlusMenu } from './ChatComposerPlusMenu';
import { ContextWindowMeter } from './ContextWindowMeter';
import { ExecutionInspector } from './ExecutionInspector';
import { FileContextPicker } from './FileContextPicker';
import { MarkdownView } from './MarkdownView';
import { VibecodeToolsPanel } from './VibecodeToolsPanel';

interface CodingSpaceViewProps {
  files: ProjectFile[];
  runs: AgentRun[];
  skills: WorkspaceSkill[];
  subAgents: WorkspaceSubAgent[];
  personas?: PersonaPreset[];
  connectors: WorkspaceConnector[];
  toolLinks: VibecodeToolLink[];
  modelConfig: ModelConfig;
  usageRecords?: UsageRecord[];
  quotaConfig?: UsageQuotaConfig;
  savedDiffs?: SavedDiffRecord[];
  dynamicMcpRouting?: boolean;
  onToggleDynamicMcpRouting?: () => void;
  onSaveFile: (path: string, content: string, source?: 'user' | 'agent' | 'github') => void;
  onDeleteFile: (path: string) => void;
  onResetFiles: () => void;
  onChangeRuns: (updater: (prev: AgentRun[]) => AgentRun[]) => void;
  onToggleConnector: (id: string) => void;
  onUpdateConnector: (id: string, patch: Partial<WorkspaceConnector>) => void;
  onAddConnector: (connector: WorkspaceConnector) => void;
  onDeleteConnector: (id: string) => void;
  onToggleSubAgent: (id: string) => void;
  onToggleSkill: (id: string) => void;
  onAddToolLink: (link: VibecodeToolLink) => void;
  onDeleteToolLink: (id: string) => void;
  onRecordUsage?: (modelId: string, usage?: UsageStats) => void;
  onPersistDiff?: (record: SavedDiffRecord) => void;
  onOpenSettings: () => void;
  onShowToast: (kind: 'ok' | 'error', text: string) => void;
  launchRequest?: { id: number; prompt?: string } | null;
  onConsumeLaunchRequest?: () => void;
}

type CenterMode = 'editor' | 'preview' | 'diff' | 'output';
type PanelTab = 'chat' | 'tools' | 'trace' | 'history';
type MobilePane = 'files' | 'editor' | 'tools';

interface ConsoleEntry {
  id: string;
  level: 'log' | 'info' | 'warn' | 'error';
  text: string;
}

const CODING_ACTIONS = [
  {
    id: 'bugs',
    label: 'Find bugs',
    icon: Bug,
    preferredSlug: 'reviewer',
    buildPrompt: (filePath: string) =>
      `Audit ${filePath} for bugs, race conditions, null or boundary errors, and security risks. List concrete fixes by line.`,
  },
  {
    id: 'refactor',
    label: 'Refactor',
    icon: Wand2,
    preferredSlug: 'coder',
    buildPrompt: (filePath: string) =>
      `Refactor ${filePath} for clarity, small composable functions, and strong error handling while keeping existing behavior intact. Write the updated file directly.`,
  },
  {
    id: 'tests',
    label: 'Write tests',
    icon: FlaskConical,
    preferredSlug: 'coder',
    buildPrompt: (filePath: string) => {
      const dotIdx = filePath.lastIndexOf('.');
      const testPath =
        dotIdx > 0
          ? `${filePath.slice(0, dotIdx)}.test${filePath.slice(dotIdx)}`
          : `${filePath}.test.js`;
      return `Write thorough unit tests for ${filePath} covering normal cases, edge cases, and error paths. Save the test suite to ${testPath}.`;
    },
  },
  {
    id: 'optimize',
    label: 'Optimize',
    icon: Gauge,
    preferredSlug: 'coder',
    buildPrompt: (filePath: string) =>
      `Analyze ${filePath} for performance bottlenecks and unnecessary allocations. Apply targeted optimizations directly to ${filePath} and summarize the gains.`,
  },
  {
    id: 'types',
    label: 'Add types',
    icon: Braces,
    preferredSlug: 'coder',
    buildPrompt: (filePath: string) =>
      `Add strict TypeScript types or clear JSDoc parameter and return annotations to ${filePath}. Write the updated file directly.`,
  },
];

function isRunnableJs(filePath: string | null): boolean {
  if (!filePath) return false;
  const lower = filePath.toLowerCase();
  return lower.endsWith('.js') || lower.endsWith('.mjs');
}

function buildRunnerSrcDoc(code: string, nonce: string): string {
  const escapedCode = code.replace(/<\/script>/gi, '<\\/script>');
  return `<!doctype html><html><body><script>
(function(){
  const nonce = ${JSON.stringify(nonce)};
  const send = (level, args) => {
    const parts = args.map((item) => {
      if (item instanceof Error) return item.stack || item.message;
      if (typeof item === 'string') return item;
      try { return JSON.stringify(item, null, 2); } catch { return String(item); }
    });
    parent.postMessage({ source: 'ike-js-runner', nonce, level, text: parts.join(' ') }, '*');
  };
  ['log', 'info', 'warn', 'error'].forEach((level) => {
    console[level] = function() { send(level, Array.prototype.slice.call(arguments)); };
  });
  window.addEventListener('error', (e) => {
    send('error', [e.message || 'Runtime error']);
  });
  window.addEventListener('unhandledrejection', (e) => {
    send('error', ['Unhandled promise rejection:', e.reason]);
  });
  try {
    ${escapedCode}
  } catch (err) {
    send('error', [err]);
  }
  parent.postMessage({ source: 'ike-js-runner', nonce, done: true }, '*');
})();
<\/script></body></html>`;
}

export function CodingSpaceView({
  files,
  runs,
  skills,
  subAgents,
  personas = [],
  connectors,
  toolLinks,
  modelConfig,
  usageRecords = [],
  quotaConfig = DEFAULT_QUOTA_CONFIG,
  savedDiffs = [],
  dynamicMcpRouting = true,
  onToggleDynamicMcpRouting,
  onSaveFile,
  onDeleteFile,
  onResetFiles,
  onChangeRuns,
  onToggleConnector,
  onUpdateConnector,
  onAddConnector,
  onDeleteConnector,
  onToggleSubAgent,
  onToggleSkill,
  onAddToolLink,
  onDeleteToolLink,
  onRecordUsage,
  onPersistDiff,
  onOpenSettings,
  onShowToast,
  launchRequest = null,
  onConsumeLaunchRequest,
}: CodingSpaceViewProps) {
  const [activeFilePath, setActiveFilePath] = useState<string | null>(
    () => files[0]?.path ?? null,
  );
  const [activeRunId, setActiveRunId] = useState<string | null>(
    () => runs[0]?.id ?? null,
  );
  const [centerMode, setCenterMode] = useState<CenterMode>('editor');
  const [panelTab, setPanelTab] = useState<PanelTab>('chat');
  const [mobilePane, setMobilePane] = useState<MobilePane>('tools');
  const [previewKey, setPreviewKey] = useState(0);

  const [draft, setDraft] = useState('');
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFilePath, setNewFilePath] = useState('');
  const [copied, setCopied] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);

  const [fileSnapshots, setFileSnapshots] = useState<Record<string, string>>({});
  const [consoleEntries, setConsoleEntries] = useState<ConsoleEntry[]>([]);
  const [runnerSrcDoc, setRunnerSrcDoc] = useState<string | null>(null);
  const [runnerKey, setRunnerKey] = useState(0);
  const runnerNonceRef = useRef<string>('');

  const [promptInput, setPromptInput] = useState('');
  const [includeActiveFile, setIncludeActiveFile] = useState(true);
  const [targetSlug, setTargetSlug] = useState('auto');
  const [selectedPersonaId, setSelectedPersonaId] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [bundledPaths, setBundledPaths] = useState<string[]>([]);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [runSearch, setRunSearch] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingPhase, setStreamingPhase] = useState('');

  const voice = useVoiceInput(
    useCallback((chunk: string) => {
      setPromptInput((prev) => (prev ? `${prev} ${chunk}` : chunk));
    }, []),
  );

  useEffect(() => {
    if (savedDiffs.length === 0) return;
    setFileSnapshots((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const rec of savedDiffs) {
        if (rec.space === 'coding' && next[rec.filePath] === undefined) {
          next[rec.filePath] = rec.before;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [savedDiffs]);

  const abortRef = useRef<AbortController | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const filesRef = useRef<ProjectFile[]>(files);
  useEffect(() => {
    filesRef.current = files;
  }, [files]);

  const sortedFiles = useMemo(
    () => [...files].sort((a, b) => a.path.localeCompare(b.path)),
    [files],
  );

  const activeFile = useMemo(
    () => files.find((f) => f.path === activeFilePath) ?? files[0] ?? null,
    [files, activeFilePath],
  );

  useEffect(() => {
    if (activeFile && activeFile.path !== activeFilePath) {
      setActiveFilePath(activeFile.path);
    }
    setDraft(activeFile?.content ?? '');
  }, [activeFile?.path, activeFile?.content, activeFile?.updatedAt]);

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

  const enabledSkills = useMemo(() => skills.filter((s) => s.enabled), [skills]);
  const enabledSubAgents = useMemo(() => subAgents.filter((a) => a.enabled), [subAgents]);
  const activePersona = useMemo(
    () => (selectedPersonaId ? personas.find((p) => p.id === selectedPersonaId) : undefined),
    [personas, selectedPersonaId],
  );
  const bundledTokens = useMemo(() => {
    const set = new Set(bundledPaths);
    return files
      .filter((f) => set.has(f.path))
      .reduce((acc, f) => acc + estimateTokens(f.content), 0);
  }, [files, bundledPaths]);
  const historyTokens = useMemo(() => {
    if (!activeRun) return 0;
    return activeRun.messages.reduce((acc, m) => acc + estimateTokens(m.text), 0);
  }, [activeRun]);
  const attachmentTokens = useMemo(
    () =>
      attachments.reduce(
        (acc, a) => acc + (a.textContent ? estimateTokens(a.textContent) : a.kind === 'image' ? 258 : 800),
        0,
      ),
    [attachments],
  );
  const skillMetaTokens = useMemo(
    () => enabledSkills.reduce((acc, s) => acc + estimateTokens(`${s.name} ${s.description}`), 0),
    [enabledSkills],
  );
  const connectedToolsCount = useMemo(
    () =>
      connectors.filter(
        (c) =>
          c.enabled &&
          (c.kind === 'custom_http' ||
            c.builtInId === 'google_search' ||
            c.builtInId === 'url_context' ||
            c.builtInId === 'github'),
      ).length,
    [connectors],
  );
  const previewSrcDoc = useMemo(() => {
    const liveFiles = files.map((f) =>
      activeFile && f.path === activeFile.path && draft !== f.content
        ? { ...f, content: draft }
        : f,
    );
    return buildPreviewSrcDoc(liveFiles);
  }, [files, activeFile, draft]);

  const isDirty = Boolean(activeFile && draft !== activeFile.content);
  const lineCount = useMemo(() => Math.max(1, draft.split('\n').length), [draft]);
  const activeSnapshot = activeFile ? fileSnapshots[activeFile.path] : undefined;
  const diffLines = useMemo(() => {
    if (!activeFile || activeSnapshot === undefined) return [];
    return computeLineDiff(activeSnapshot, draft);
  }, [activeFile, activeSnapshot, draft]);

  const diffStats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const line of diffLines) {
      if (line.type === 'add') added++;
      if (line.type === 'remove') removed++;
    }
    return { added, removed };
  }, [diffLines]);

  const snapshotCount = Object.keys(fileSnapshots).length;

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const data = event.data as {
        source?: string;
        nonce?: string;
        level?: ConsoleEntry['level'];
        text?: string;
        done?: boolean;
      };
      if (!data || data.source !== 'ike-js-runner') return;
      if (data.nonce !== runnerNonceRef.current) return;
      if (data.done) {
        setRunnerSrcDoc(null);
        return;
      }
      if (data.level && typeof data.text === 'string') {
        setConsoleEntries((prev) => [
          ...prev,
          {
            id: `out-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            level: data.level!,
            text: data.text!,
          },
        ]);
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  useEffect(() => {
    if (panelTab === 'chat') {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [activeRun?.messages.length, isStreaming, panelTab]);

  const handleSave = useCallback(() => {
    if (!activeFile) return;
    onSaveFile(activeFile.path, draft, 'user');
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 1200);
  }, [activeFile, draft, onSaveFile]);

  const handleCreateFile = () => {
    const cleaned = newFilePath.trim().replace(/^\/+/, '');
    if (!cleaned) return;
    if (files.some((f) => f.path === cleaned)) {
      setActiveFilePath(cleaned);
      setNewFileOpen(false);
      setNewFilePath('');
      setCenterMode('editor');
      return;
    }
    onSaveFile(cleaned, '', 'user');
    setActiveFilePath(cleaned);
    setCenterMode('editor');
    setMobilePane('editor');
    setNewFilePath('');
    setNewFileOpen(false);
  };

  const handleUploadLocal = async (e: ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list || list.length === 0) return;
    let lastPath = '';
    for (const file of Array.from(list)) {
      const content = await file.text();
      onSaveFile(file.name, content, 'user');
      lastPath = file.name;
    }
    if (lastPath) {
      setActiveFilePath(lastPath);
      setCenterMode('editor');
      setMobilePane('editor');
    }
    e.target.value = '';
  };

  const handleCopy = async () => {
    if (!activeFile) return;
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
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

  const handleRunJs = () => {
    if (!activeFile || !isRunnableJs(activeFile.path)) return;
    if (isDirty) {
      onSaveFile(activeFile.path, draft, 'user');
    }
    const nonce = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    runnerNonceRef.current = nonce;
    setConsoleEntries([]);
    setCenterMode('output');
    setMobilePane('editor');
    setRunnerKey((k) => k + 1);
    setRunnerSrcDoc(buildRunnerSrcDoc(draft, nonce));
  };

  const handleRevertFile = (path: string) => {
    const previous = fileSnapshots[path];
    if (previous === undefined) return;
    onSaveFile(path, previous, 'user');
    setFileSnapshots((prev) => {
      const next = { ...prev };
      delete next[path];
      return next;
    });
    if (activeFilePath === path) {
      setDraft(previous);
      setCenterMode('editor');
    }
    onShowToast('ok', `Reverted ${path}.`);
  };

  const handleStopStream = () => {
    abortRef.current?.abort();
    setIsStreaming(false);
    setStreamingPhase('');
  };

  const handleNewSession = () => {
    if (isStreaming) {
      abortRef.current?.abort();
      setIsStreaming(false);
    }
    setActiveRunId(null);
    setPanelTab('chat');
    window.setTimeout(() => textareaRef.current?.focus(), 50);
  };

  const sendCodingPrompt = useCallback(
    async (
      rawPrompt: string,
      options?: {
        agentSlug?: string | null;
        skipActiveFileHint?: boolean;
        fresh?: boolean;
        resumeRun?: AgentRun;
      },
    ) => {
      const resumeTarget = options?.resumeRun;
      const resumeTaskId = resumeTarget?.taskId;
      const basePrompt = resumeTaskId
        ? rawPrompt.trim() || resumeTarget.title || 'Resume task'
        : rawPrompt.trim();
      if (!basePrompt || (!options?.fresh && isStreaming)) return;

      if (options?.fresh && isStreaming) {
        abortRef.current?.abort();
        abortRef.current = null;
      }

      const selectedSlug =
        options?.agentSlug !== undefined
          ? options.agentSlug
          : targetSlug === 'auto'
            ? null
            : targetSlug;
      const chosenAgent = selectedSlug
        ? enabledSubAgents.find((a) => a.slug === selectedSlug)
        : undefined;

      const promptParts: string[] = [];
      if (chosenAgent) {
        promptParts.push(`Delegate to ${chosenAgent.name} (${chosenAgent.slug}).`);
      }
      if (
        !options?.skipActiveFileHint &&
        includeActiveFile &&
        activeFile &&
        !basePrompt.includes(activeFile.path)
      ) {
        promptParts.push(`Focus on active file: ${activeFile.path}.`);
      }
      promptParts.push(basePrompt);
      const fullPrompt = promptParts.join('\n\n');

      const now = new Date().toISOString();
      const useFreshRun = !resumeTaskId && Boolean(options?.fresh);
      let runId = resumeTarget ? resumeTarget.id : useFreshRun ? null : activeRunId;
      let previousInteractionId = resumeTarget
        ? resumeTarget.lastInteractionId
        : useFreshRun
          ? undefined
          : activeRun?.lastInteractionId;

      const selectedAttachments = resumeTaskId ? [] : attachments;
      const effectiveBundled = resumeTaskId
        ? []
        : bundledPaths.length > 0
          ? bundledPaths
          : autoBundleRelevantFiles({
              files: filesRef.current,
              activeFilePath: includeActiveFile ? activeFile?.path : null,
              prompt: basePrompt,
              maxDepth: 1,
              maxFiles: 4,
            });
      const bundledContext = resumeTaskId ? '' : buildBundledContextBlock(filesRef.current, effectiveBundled);

      const userMsg: ChatMessage = {
        id: `cmsg-u-${Date.now()}`,
        role: 'user',
        text: basePrompt,
        timestamp: now,
        attachments: selectedAttachments.length > 0 ? selectedAttachments : undefined,
        personaName: activePersona?.name,
        bundledFiles: effectiveBundled.length > 0 ? effectiveBundled : undefined,
      };
      const assistantMsgId = `cmsg-a-${Date.now() + 1}`;
      const assistantMsg: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        text: '',
        timestamp: now,
        steps: [],
        modifiedFiles: [],
        activeSkills: enabledSkills.map((s) => s.name),
      };

      if (resumeTarget) {
        const targetId = resumeTarget.id;
        runId = targetId;
        onChangeRuns((prev) =>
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
      } else if (useFreshRun || !runId || !activeRun) {
        runId = `crun-${Date.now()}`;
        previousInteractionId = undefined;
        const newRun: AgentRun = {
          id: runId,
          title: basePrompt.slice(0, 60),
          createdAt: now,
          updatedAt: now,
          messages: [userMsg, assistantMsg],
        };
        onChangeRuns((prev) => [newRun, ...prev]);
        setActiveRunId(runId);
      } else {
        const targetId = runId;
        onChangeRuns((prev) =>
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

      setPanelTab('chat');
      setMobilePane('tools');
      if (!resumeTaskId) {
        setPromptInput('');
        setAttachments([]);
      }
      setIsStreaming(true);
      setStreamingPhase(resumeTaskId ? 'Resuming persisted task...' : 'Shadow Swarm coordinating...');

      const controller = new AbortController();
      abortRef.current = controller;

      const updateAssistantMessage = (
        updater: (msg: ChatMessage) => ChatMessage,
        runPatch?: Partial<AgentRun>,
      ) => {
        onChangeRuns((prev) =>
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

      const snapshotFiles = filesRef.current.map((f) =>
        activeFile && f.path === activeFile.path && isDirty
          ? { path: f.path, content: draft, language: f.language }
          : { path: f.path, content: f.content, language: f.language },
      );

      if (activeFile && isDirty) {
        onSaveFile(activeFile.path, draft, 'user');
      }

      const isEnabled = (builtInId: string) =>
        connectors.some((c) => c.builtInId === builtInId && c.enabled);

      const requestBody = resumeTaskId
        ? {
            taskSpace: 'coding',
            runId,
            resumeTaskId,
            modelConfig,
          }
        : {
            taskSpace: 'coding',
            runId,
            prompt: fullPrompt,
            previousInteractionId,
            modelConfig,
            persona: activePersona
              ? {
                  name: activePersona.name,
                  instructions: activePersona.instructions,
                  temperature: activePersona.temperature,
                  maxOutputTokens: activePersona.maxOutputTokens,
                  thinkingLevel: activePersona.thinkingLevel,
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
            projectFiles: snapshotFiles,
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
              hackerNews: false,
              github: isEnabled('github'),
              pdfExport: false,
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
        const res = await apiFetch('/api/agent/stream', {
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
              const writtenPath = String(payload.path ?? '');
              const writtenContent = String(payload.content ?? '');
              const existingFile = filesRef.current.find((f) => f.path === writtenPath);
              if (existingFile) {
                setFileSnapshots((prev) =>
                  prev[writtenPath] !== undefined
                    ? prev
                    : { ...prev, [writtenPath]: existingFile.content },
                );
                if (onPersistDiff && existingFile.content !== writtenContent) {
                  const lines = computeLineDiff(existingFile.content, writtenContent);
                  onPersistDiff({
                    id: `diff-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    space: 'coding',
                    filePath: writtenPath,
                    before: existingFile.content,
                    after: writtenContent,
                    added: lines.filter((l) => l.type === 'add').length,
                    removed: lines.filter((l) => l.type === 'remove').length,
                    runId: runId ?? undefined,
                    createdAt: new Date().toISOString(),
                  });
                }
              }
              onSaveFile(
                writtenPath,
                writtenContent,
                payload.source === 'github' ? 'github' : 'agent',
              );
              setActiveFilePath(writtenPath);
              updateAssistantMessage((m) => {
                const existing = m.modifiedFiles ?? [];
                return {
                  ...m,
                  modifiedFiles: existing.includes(writtenPath)
                    ? existing
                    : [...existing, writtenPath],
                };
              });
            } else if (eventName === 'file_delete') {
              const delPath = String(payload.path ?? '');
              onDeleteFile(delPath);
            } else if (eventName === 'task_state') {
              const summary = payload as unknown as WorkspaceTaskSummary;
              onChangeRuns((prev) =>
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
              onRecordUsage?.(modelMeta?.modelUsed ?? modelConfig.id, usage);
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
              const message = String(payload.message ?? 'Coding request failed.');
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
                      id: `cerr-${Date.now()}`,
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
      activeFile,
      activePersona,
      activeRun,
      activeRunId,
      attachments,
      bundledPaths,
      connectors,
      draft,
      dynamicMcpRouting,
      enabledSkills,
      enabledSubAgents,
      includeActiveFile,
      isDirty,
      isStreaming,
      modelConfig,
      onChangeRuns,
      onDeleteFile,
      onPersistDiff,
      onRecordUsage,
      onSaveFile,
      targetSlug,
    ],
  );

  useEffect(() => {
    if (!launchRequest) return;
    setPanelTab('chat');
    setMobilePane('tools');
    if (launchRequest.prompt && launchRequest.prompt.trim()) {
      void sendCodingPrompt(launchRequest.prompt, { fresh: true });
    } else {
      if (isStreaming) {
        abortRef.current?.abort();
        setIsStreaming(false);
        setStreamingPhase('');
      }
      setActiveRunId(null);
      window.setTimeout(() => textareaRef.current?.focus(), 50);
    }
    onConsumeLaunchRequest?.();
  }, [launchRequest, isStreaming, onConsumeLaunchRequest, sendCodingPrompt]);

  const handleQuickAction = (action: (typeof CODING_ACTIONS)[number]) => {
    if (!activeFile) {
      onShowToast('error', 'Create or select a file first.');
      return;
    }
    const slug =
      action.preferredSlug && enabledSubAgents.some((a) => a.slug === action.preferredSlug)
        ? action.preferredSlug
        : null;
    sendCodingPrompt(action.buildPrompt(activeFile.path), {
      agentSlug: slug,
      skipActiveFileHint: true,
    });
  };

  const handleImportRepoFiles = useCallback(
    (incoming: ProjectFile[], repoName: string) => {
      for (const f of incoming) {
        onSaveFile(f.path, f.content, 'github');
      }
      if (incoming[0]) {
        setActiveFilePath(incoming[0].path);
        setCenterMode('editor');
        setMobilePane('editor');
      }
      onShowToast('ok', `Imported ${incoming.length} files from ${repoName}.`);
    },
    [onSaveFile, onShowToast],
  );

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendCodingPrompt(promptInput);
    }
  };

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden bg-canvas">
      {runnerSrcDoc && (
        <iframe
          key={runnerKey}
          title="Sandboxed JavaScript runner"
          sandbox="allow-scripts"
          srcDoc={runnerSrcDoc}
          className="hidden"
        />
      )}

      <div className="flex flex-1 min-h-0 overflow-hidden flex-col lg:flex-row">
        <aside
          aria-label="Coding files"
          className={`${
            mobilePane === 'files' ? 'flex' : 'hidden'
          } lg:flex w-full lg:w-[220px] shrink-0 bg-panel flex-col justify-between min-h-0 lg:border-r border-hairline`}
        >
          <div className="flex flex-col min-h-0 flex-1 overflow-y-auto">
            <div className="h-12 px-4 border-b border-hairline flex items-center justify-between shrink-0">
              <span className="text-xs font-medium text-muted">Coding files</span>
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
                  aria-label="New coding file"
                  title="New file"
                  className="w-7 h-7 inline-flex items-center justify-center rounded text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
                >
                  <FilePlus2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => uploadInputRef.current?.click()}
                  aria-label="Upload coding file"
                  title="Upload file"
                  className="w-7 h-7 inline-flex items-center justify-center rounded text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
                >
                  <Upload className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onResetFiles();
                    setFileSnapshots({});
                    onShowToast('ok', 'Coding space reset.');
                  }}
                  aria-label="Reset coding files"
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
                  placeholder="src/parser.ts"
                  className="min-w-0 flex-1 h-8 px-2.5 text-xs font-mono rounded-md border border-hairline bg-panel text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                />
                <button
                  type="button"
                  onClick={handleCreateFile}
                  className="h-8 px-2.5 text-xs font-medium rounded-md bg-primary text-on-primary hover:opacity-90 cursor-pointer shrink-0"
                >
                  Add
                </button>
              </div>
            )}

            <ul className="p-2 flex flex-col gap-0.5">
              {sortedFiles.map((file) => {
                const selected = activeFile?.path === file.path;
                const dirty = selected && isDirty;
                const hasDiff = fileSnapshots[file.path] !== undefined;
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
                        setActiveFilePath(file.path);
                        setMobilePane('editor');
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
                    ) : hasDiff ? (
                      <button
                        type="button"
                        title="View AI diff"
                        onClick={() => {
                          setActiveFilePath(file.path);
                          setCenterMode('diff');
                          setMobilePane('editor');
                        }}
                        className="font-mono text-[10px] font-medium text-agent-active hover:underline shrink-0 cursor-pointer"
                      >
                        diff
                      </button>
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

          <div className="h-10 border-t border-hairline px-4 flex items-center justify-between gap-2 shrink-0">
            <span className="font-mono text-[11px] text-muted tabular-nums">
              {files.length} {files.length === 1 ? 'file' : 'files'}
            </span>
            {snapshotCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setFileSnapshots({});
                  if (centerMode === 'diff') setCenterMode('editor');
                }}
                className="text-[11px] font-medium text-muted hover:text-text cursor-pointer"
              >
                Accept diffs ({snapshotCount})
              </button>
            )}
          </div>
        </aside>

        <section
          aria-label="Code editor and output"
          className={`${
            mobilePane === 'editor' ? 'flex' : 'hidden'
          } lg:flex flex-1 min-w-0 min-h-0 flex-col bg-canvas`}
        >
          <div className="h-12 shrink-0 px-4 bg-panel border-b border-hairline flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div
                role="tablist"
                aria-label="Coding view mode"
                className="inline-flex items-center p-0.5 bg-canvas border border-hairline rounded-md shrink-0"
              >
                {(['editor', 'preview', 'diff', 'output'] as const).map((tab) => {
                  const active = centerMode === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setCenterMode(tab)}
                      className={`px-2.5 sm:px-3 py-1 rounded-[4px] text-xs font-medium capitalize transition-colors cursor-pointer ${
                        active ? 'bg-raised text-text' : 'text-muted hover:text-text'
                      }`}
                    >
                      {tab === 'diff' && activeSnapshot !== undefined
                        ? `Diff (${diffStats.added + diffStats.removed})`
                        : tab}
                    </button>
                  );
                })}
              </div>

              <div className="hidden sm:flex items-center gap-2 min-w-0">
                <span className="font-mono text-[13px] text-text truncate">
                  {activeFile?.path ?? 'No file'}
                </span>
                {isDirty && (
                  <span className="text-xs font-medium text-warning shrink-0">Unsaved</span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {activeFile && isRunnableJs(activeFile.path) && (
                <button
                  type="button"
                  onClick={handleRunJs}
                  title="Run JavaScript in sandbox"
                  className="h-8 px-2.5 rounded-md bg-primary text-on-primary text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Run JS</span>
                </button>
              )}
              {centerMode === 'diff' && activeFile && activeSnapshot !== undefined && (
                <button
                  type="button"
                  onClick={() => handleRevertFile(activeFile.path)}
                  className="h-8 px-2.5 rounded-md bg-raised border border-hairline text-xs font-medium text-error hover:border-error/60 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>Revert</span>
                </button>
              )}
              {centerMode === 'editor' && activeFile && (
                <>
                  <button
                    type="button"
                    onClick={handleSave}
                    className={`h-8 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                      isDirty
                        ? 'bg-raised text-warning border-warning/60 hover:bg-panel'
                        : 'bg-raised text-text border-hairline hover:bg-panel'
                    }`}
                  >
                    {savedFlash ? (
                      <Check className="w-3.5 h-3.5 text-success" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                    <span className="hidden sm:inline">{savedFlash ? 'Saved' : 'Save'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopy}
                    title="Copy file"
                    className="w-8 h-8 rounded-md text-muted hover:text-text hover:bg-raised inline-flex items-center justify-center transition-colors cursor-pointer"
                  >
                    {copied ? (
                      <Check className="w-3.5 h-3.5 text-success" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadProjectFile({ ...activeFile, content: draft })}
                    title="Download file"
                    className="w-8 h-8 rounded-md text-muted hover:text-text hover:bg-raised inline-flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              {centerMode === 'preview' && (
                <button
                  type="button"
                  onClick={() => setPreviewKey((k) => k + 1)}
                  title="Reload preview"
                  className="h-8 px-2.5 rounded-md bg-raised border border-hairline text-xs font-medium text-text hover:bg-panel inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Reload</span>
                </button>
              )}
              {centerMode === 'output' && consoleEntries.length > 0 && (
                <button
                  type="button"
                  onClick={() => setConsoleEntries([])}
                  className="h-8 px-2.5 rounded-md bg-raised border border-hairline text-xs font-medium text-muted hover:text-text transition-colors cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {centerMode === 'preview' ? (
            <iframe
              key={previewKey}
              title="Vibecode Live Preview"
              sandbox="allow-scripts allow-forms"
              srcDoc={previewSrcDoc}
              className="flex-1 w-full bg-white border-0"
            />
          ) : centerMode === 'diff' ? (
            !activeFile || activeSnapshot === undefined ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-code-bg text-code-muted text-xs gap-2">
                <p>No agent edit diff recorded for this file yet.</p>
                <p>Run Refactor, Optimize, or Add types to inspect line changes here.</p>
              </div>
            ) : (
              <div className="flex-1 min-h-0 overflow-auto bg-code-bg text-code-text font-mono text-xs leading-6">
                <div className="px-4 py-2 border-b border-code-hairline flex items-center justify-between text-[11px] bg-code-bg sticky top-0">
                  <span className="text-code-muted">{activeFile.path}</span>
                  <span className="tabular-nums flex items-center gap-3">
                    <span className="text-success">+{diffStats.added}</span>
                    <span className="text-error">-{diffStats.removed}</span>
                  </span>
                </div>
                <div className="py-2">
                  {diffLines.map((line, idx) => {
                    const rowClass =
                      line.type === 'add'
                        ? 'bg-success/15 text-success'
                        : line.type === 'remove'
                          ? 'bg-error/15 text-error'
                          : 'text-code-text';
                    const marker = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
                    return (
                      <div key={idx} className={`flex px-3 whitespace-pre ${rowClass}`}>
                        <span className="w-8 shrink-0 text-right pr-2 text-code-muted select-none tabular-nums">
                          {line.oldLine ?? ''}
                        </span>
                        <span className="w-8 shrink-0 text-right pr-2 text-code-muted select-none tabular-nums">
                          {line.newLine ?? ''}
                        </span>
                        <span className="w-4 shrink-0 select-none">{marker}</span>
                        <span>{line.text || ' '}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )
          ) : centerMode === 'output' ? (
            <div className="flex-1 min-h-0 overflow-auto bg-code-bg text-code-text font-mono text-xs p-4 space-y-1.5">
              <div className="flex items-center gap-2 text-code-muted pb-2 border-b border-code-hairline mb-3">
                <Terminal className="w-3.5 h-3.5" />
                <span>Sandboxed JavaScript console</span>
              </div>
              {consoleEntries.length === 0 ? (
                <p className="text-code-muted">
                  {activeFile && isRunnableJs(activeFile.path)
                    ? 'Click Run JS to execute the open script and capture console output.'
                    : 'Local execution runs JavaScript files safely in a sandboxed frame. Use the AI coding tools for TypeScript, Python, SQL, and other languages.'}
                </p>
              ) : (
                consoleEntries.map((entry) => (
                  <div
                    key={entry.id}
                    className={`whitespace-pre-wrap break-words py-0.5 ${
                      entry.level === 'error'
                        ? 'text-error'
                        : entry.level === 'warn'
                          ? 'text-warning'
                          : 'text-code-text'
                    }`}
                  >
                    <span className="text-code-muted mr-2 select-none">
                      {entry.level === 'log' ? '>' : `${entry.level}:`}
                    </span>
                    {entry.text}
                  </div>
                ))
              )}
            </div>
          ) : !activeFile ? (
            <div className="flex-1 flex items-center justify-center p-6 text-xs text-muted bg-code-bg">
              Create or upload a code file to start working.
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

        <section
          aria-label="AI coding tools panel"
          className={`${
            mobilePane === 'tools' ? 'flex' : 'hidden'
          } lg:flex w-full lg:w-[420px] shrink-0 flex-1 lg:flex-none flex-col min-h-0 bg-canvas border-l border-hairline`}
        >
          <div className="h-12 shrink-0 px-4 border-b border-hairline flex items-center justify-between gap-2 bg-panel">
            <div role="tablist" aria-label="Vibecode panel tabs" className="flex items-center h-full gap-4">
              {(['chat', 'tools', 'trace', 'history'] as const).map((tab) => {
                const active = panelTab === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setPanelTab(tab)}
                    className={`h-full relative inline-flex items-center text-xs font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'text-text border-primary'
                        : 'text-muted border-transparent hover:text-text'
                    }`}
                  >
                    {tab === 'tools'
                      ? `Tools (${connectedToolsCount})`
                      : tab === 'trace'
                        ? `Trace (${activeRunSteps.length})`
                        : tab === 'history'
                          ? `History (${runs.length})`
                          : 'Helium'}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={handleNewSession}
                title="New coding session"
                aria-label="New coding session"
                className="w-8 h-8 rounded-md inline-flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
              >
                <MessageSquarePlus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onOpenSettings}
                title="Model and workspace settings"
                aria-label="Model and workspace settings"
                className="w-8 h-8 rounded-md inline-flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
              >
                <SlidersHorizontal className="w-4 h-4" />
              </button>
            </div>
          </div>

          {panelTab === 'trace' && (
            <div className="flex-1 min-h-0">
              <ExecutionInspector
                steps={activeRunSteps}
                artifacts={[]}
                usage={activeRunUsage}
                isStreaming={isStreaming}
                streamingPhase={streamingPhase}
                onOpenArtifact={() => {}}
              />
            </div>
          )}

          {panelTab === 'history' && (
            <div className="flex-1 min-h-0 flex flex-col bg-canvas">
              <div className="p-3 border-b border-hairline bg-panel">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={runSearch}
                    onChange={(e) => setRunSearch(e.target.value)}
                    placeholder="Search coding sessions..."
                    className="w-full h-9 pl-8 pr-3 text-xs rounded-md border border-hairline bg-canvas text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                  />
                </div>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-hairline">
                {filteredRuns.length === 0 ? (
                  <p className="p-8 text-center text-xs text-muted">
                    No coding sessions saved yet.
                  </p>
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
                            setPanelTab('chat');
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
                            onChangeRuns((prev) => prev.filter((r) => r.id !== run.id));
                            if (activeRunId === run.id) setActiveRunId(null);
                          }}
                          title="Delete coding session"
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

          {panelTab === 'tools' && (
            <VibecodeToolsPanel
              files={files}
              skills={skills}
              subAgents={subAgents}
              connectors={connectors}
              toolLinks={toolLinks}
              onToggleConnector={onToggleConnector}
              onUpdateConnector={onUpdateConnector}
              onAddConnector={onAddConnector}
              onDeleteConnector={onDeleteConnector}
              onToggleSubAgent={onToggleSubAgent}
              onToggleSkill={onToggleSkill}
              onImportFiles={handleImportRepoFiles}
              onAddToolLink={onAddToolLink}
              onDeleteToolLink={onDeleteToolLink}
              onShowToast={onShowToast}
            />
          )}

          {panelTab === 'chat' && (
            <>
              <div className="p-3 border-b border-hairline bg-panel shrink-0 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-muted">AI coding actions</span>
                  <span className="font-mono text-muted truncate max-w-[180px]">
                    {activeFile?.path ?? 'No file'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {CODING_ACTIONS.map((action) => {
                    const Icon = action.icon;
                    return (
                      <button
                        key={action.id}
                        type="button"
                        disabled={!activeFile || isStreaming}
                        onClick={() => handleQuickAction(action)}
                        className="flex-1 min-w-[92px] h-8 px-2 rounded-md border border-hairline bg-canvas hover:bg-raised disabled:opacity-40 text-xs font-medium text-text inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <Icon className="w-3.5 h-3.5 text-muted shrink-0" />
                        <span>{action.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {!activeRun || activeRun.messages.length === 0 ? (
                  <div className="space-y-2 pt-2">
                    <h1 className="text-[15px] font-semibold text-text">
                      Vibecode with {modelConfig.id}
                    </h1>
                    <p className="text-xs text-muted leading-relaxed">
                      Build scripts, debug code, or vibecode web apps in an isolated space. Open the Tools tab to connect APIs, import GitHub repos, toggle skills, or hand off context to external editors.
                    </p>
                    <button
                      type="button"
                      onClick={() => setPanelTab('tools')}
                      className="text-xs font-medium text-agent-active hover:underline cursor-pointer"
                    >
                      Manage connected tools ({connectedToolsCount})
                    </button>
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

                    return (
                      <div key={msg.id} className="rounded border border-hairline bg-panel px-3.5 py-3 text-xs">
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
                              {msg.modifiedFiles.map((filePath) => {
                                const hasDiff = fileSnapshots[filePath] !== undefined;
                                return (
                                  <div
                                    key={filePath}
                                    className="inline-flex items-center rounded bg-canvas border border-hairline overflow-hidden"
                                  >
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setActiveFilePath(filePath);
                                        setCenterMode(hasDiff ? 'diff' : 'editor');
                                        setMobilePane('editor');
                                      }}
                                      className="inline-flex items-center gap-1.5 px-2 py-1 text-[11px] font-mono text-text hover:bg-raised transition-colors cursor-pointer"
                                    >
                                      <CheckCircle2 className="w-3 h-3 text-success shrink-0" />
                                      <span>{filePath}</span>
                                    </button>
                                    {hasDiff && (
                                      <button
                                        type="button"
                                        onClick={() => handleRevertFile(filePath)}
                                        title={`Revert ${filePath}`}
                                        className="px-1.5 py-1 border-l border-hairline text-muted hover:text-error hover:bg-raised transition-colors cursor-pointer"
                                      >
                                        <Undo2 className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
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
                        onClick={() => void sendCodingPrompt(activeRun.title, { resumeRun: activeRun })}
                        className="h-8 px-3 rounded-md bg-primary text-on-primary text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 shrink-0 cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>Resume</span>
                      </button>
                    </div>
                  )}
                <div ref={messagesEndRef} />
              </div>

              <div className="shrink-0 p-3 border-t border-hairline bg-panel space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <label className="inline-flex items-center gap-1.5 text-muted cursor-pointer select-none min-w-0">
                    <input
                      type="checkbox"
                      checked={includeActiveFile}
                      onChange={(e) => setIncludeActiveFile(e.target.checked)}
                      className="w-3.5 h-3.5 accent-agent-active shrink-0"
                    />
                    <span className="truncate">
                      Include {activeFile ? activeFile.path : 'active file'}
                    </span>
                  </label>
                  <span className="font-mono text-muted truncate shrink-0">
                    {activePersona ? `${activePersona.name} · ` : ''}
                    {targetSlug === 'auto' ? 'Shadow Swarm' : targetSlug}
                  </span>
                </div>

                {(attachments.length > 0 || bundledPaths.length > 0 || voice.interim || voice.error) && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {bundledPaths.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setFilePickerOpen(true)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-canvas border border-hairline font-mono text-text hover:border-muted cursor-pointer"
                      >
                        <span>{bundledPaths.length} bundled</span>
                      </button>
                    )}
                    {attachments.map((att) => (
                      <span
                        key={att.id}
                        className="inline-flex items-center gap-1 pl-1.5 pr-1 py-0.5 rounded-md bg-canvas border border-hairline text-text max-w-[160px]"
                      >
                        {att.kind === 'image' && att.dataUrl && (
                          <img src={att.dataUrl} alt={att.name} className="w-4 h-4 rounded-sm object-cover shrink-0" />
                        )}
                        <span className="truncate font-mono text-[10px]">{att.name}</span>
                        <button
                          type="button"
                          onClick={() => setAttachments((prev) => prev.filter((item) => item.id !== att.id))}
                          aria-label={`Remove ${att.name}`}
                          className="text-muted hover:text-error cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                    {voice.interim && (
                      <span className="text-agent-active font-mono truncate">{voice.interim}</span>
                    )}
                    {voice.error && <span className="text-error">{voice.error}</span>}
                  </div>
                )}

                <div className="rounded-md border border-hairline bg-canvas focus-within:border-focus-ring focus-within:ring-1 focus-within:ring-focus-ring">
                  <textarea
                    ref={textareaRef}
                    rows={2}
                    value={promptInput}
                    onChange={(e) => setPromptInput(e.target.value)}
                    onKeyDown={handleComposerKeyDown}
                    placeholder="Prompt Shadow Swarm & The Shadow 5, or use voice..."
                    className="w-full px-3 pt-2.5 pb-1.5 bg-transparent text-xs text-text/90 placeholder:text-muted/65 focus:outline-none resize-none leading-relaxed"
                  />
                  <div className="px-2 pb-2 pt-1.5 flex items-center justify-between gap-2 border-t border-hairline/50">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <ChatComposerPlusMenu
                        subAgents={subAgents}
                        skills={skills}
                        connectors={connectors}
                        personas={personas}
                        selectedAgentSlug={targetSlug}
                        selectedPersonaId={selectedPersonaId}
                        dynamicMcpRouting={dynamicMcpRouting}
                        bundledCount={bundledPaths.length}
                        onSelectAgent={setTargetSlug}
                        onSelectPersona={setSelectedPersonaId}
                        onToggleSkill={onToggleSkill}
                        onToggleConnector={onToggleConnector}
                        onAddConnector={onAddConnector}
                        onDeleteConnector={onDeleteConnector}
                        onToggleDynamicMcpRouting={() => onToggleDynamicMcpRouting?.()}
                        onAddAttachments={(added) => setAttachments((prev) => [...prev, ...added].slice(0, 8))}
                        onAddProjectFile={(f) => onSaveFile(f.path, f.content, 'user')}
                        onOpenFilePicker={() => setFilePickerOpen(true)}
                        onError={(msg) => onShowToast('error', msg)}
                      />
                      <ContextWindowMeter
                        modelId={modelConfig.id}
                        promptTokens={estimateTokens(promptInput)}
                        bundledTokens={bundledTokens}
                        historyTokens={historyTokens}
                        attachmentTokens={attachmentTokens}
                        skillMetaTokens={skillMetaTokens}
                        usageRecords={usageRecords}
                        quotaConfig={quotaConfig}
                        onOpenSettings={onOpenSettings}
                      />
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {voice.supported && (
                        <button
                          type="button"
                          onClick={voice.toggle}
                          title={voice.listening ? 'Stop voice input' : 'Voice prompt'}
                          aria-label={voice.listening ? 'Stop voice input' : 'Voice prompt'}
                          className={`w-8 h-8 rounded-md inline-flex items-center justify-center border transition-colors cursor-pointer ${
                            voice.listening
                              ? 'bg-error/15 border-error/50 text-error'
                              : 'bg-panel border-hairline text-muted hover:text-text hover:bg-raised'
                          }`}
                        >
                          {voice.listening ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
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
                          disabled={!promptInput.trim() && attachments.length === 0}
                          onClick={() => sendCodingPrompt(promptInput || 'Analyze the attached content.')}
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
              {filePickerOpen && (
                <FileContextPicker
                  files={files}
                  selectedPaths={bundledPaths}
                  activeFilePath={activeFile?.path}
                  promptHint={promptInput}
                  onChange={setBundledPaths}
                  onClose={() => setFilePickerOpen(false)}
                />
              )}
            </>
          )}
        </section>
      </div>

      <div
        role="tablist"
        aria-label="Coding space panes"
        className="lg:hidden grid grid-cols-3 border-t border-hairline bg-panel shrink-0"
      >
        {(['files', 'editor', 'tools'] as const).map((pane) => {
          const active = mobilePane === pane;
          const label = pane === 'tools' ? 'Helium' : pane;
          return (
            <button
              key={pane}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setMobilePane(pane)}
              className={`min-h-[44px] text-xs font-medium capitalize border-t-2 transition-colors cursor-pointer ${
                active
                  ? 'text-text border-primary bg-raised'
                  : 'text-muted border-transparent hover:text-text'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
