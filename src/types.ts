export type WorkspaceTab = 'workspace' | 'coding' | 'agents' | 'skills' | 'connectors' | 'feed';

export type ArtifactKind = 'markdown' | 'json' | 'text' | 'pdf';

export interface WorkspaceArtifact {
  id: string;
  filename: string;
  title: string;
  kind: ArtifactKind;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  runId?: string;
  content?: string;
  base64Data?: string;
  pdfSections?: PdfSection[];
  subtitle?: string;
  subAgentName?: string;
}

export interface PdfSection {
  heading: string;
  body: string;
  bullets?: string[];
  link?: string;
  meta?: string;
}

export interface ProjectFile {
  path: string;
  content: string;
  language: string;
  updatedAt: string;
  source?: 'user' | 'agent' | 'github';
}

export interface WorkspaceSkill {
  id: string;
  name: string;
  description: string;
  triggers: string[];
  instructions: string;
  enabled: boolean;
  builtIn?: boolean;
  updatedAt: string;
}

export type SubAgentToolPermission =
  | 'project_read'
  | 'project_write'
  | 'web_search'
  | 'hacker_news'
  | 'github'
  | 'custom_http'
  | 'pdf_export';

export interface WorkspaceSubAgent {
  id: string;
  slug: string;
  name: string;
  description: string;
  instructions: string;
  modelId?: string;
  thinkingLevel?: ThinkingLevel;
  toolPermissions: SubAgentToolPermission[];
  enabled: boolean;
  builtIn?: boolean;
  role?: 'orchestrator' | 'specialist';
  updatedAt: string;
}

export interface PersonaPreset {
  id: string;
  name: string;
  description: string;
  instructions: string;
  temperature: number;
  maxOutputTokens: number;
  thinkingLevel: ThinkingLevel;
  builtIn?: boolean;
  updatedAt: string;
}

export type BuiltInConnectorId =
  | 'google_search'
  | 'url_context'
  | 'hacker_news'
  | 'github'
  | 'pdf_export';

export interface WorkspaceConnector {
  id: string;
  name: string;
  description: string;
  kind: 'builtin' | 'custom_http';
  builtInId?: BuiltInConnectorId;
  enabled: boolean;
  endpointUrl?: string;
  lastTestedAt?: string;
  lastStatus?: 'ok' | 'error';
  lastMessage?: string;
}

export type ExecutionStepType =
  | 'thought'
  | 'google_search_call'
  | 'google_search_result'
  | 'url_context_call'
  | 'url_context_result'
  | 'function_call'
  | 'function_result'
  | 'subagent_start'
  | 'subagent_done'
  | 'skill_load'
  | 'mcp_route'
  | 'escalation'
  | 'task_state'
  | 'model_output'
  | 'error';

export interface ExecutionStep {
  id: string;
  type: ExecutionStepType;
  title: string;
  summary?: string;
  detail?: string;
  args?: Record<string, unknown>;
  resultPreview?: string;
  timestamp: string;
  turn?: number;
  subAgentId?: string;
  subAgentName?: string;
  subAgentModel?: string;
  durationMs?: number;
  tokens?: number;
}

export interface UsageStats {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface UsageRecord {
  id: string;
  date: string;
  weekKey: string;
  source: 'ai_studio' | 'antigravity' | 'gemini_app';
  modelId: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  updatedAt: string;
}

export interface UsageQuotaConfig {
  aiStudioDailyRequests: number;
  aiStudioDailyTokens: number;
  antigravityWeeklyRequests: number;
  antigravityWeeklyTokens: number;
  antigravityExternalRequests: number;
  antigravityExternalTokens: number;
  geminiAppDailyRequests: number;
  geminiAppDailyTokens: number;
  geminiAppExternalRequests: number;
  geminiAppExternalTokens: number;
}

export interface SavedDiffRecord {
  id: string;
  space: 'coding' | 'workspace';
  filePath: string;
  before: string;
  after: string;
  added: number;
  removed: number;
  runId?: string;
  createdAt: string;
}

export interface ChatAttachment {
  id: string;
  kind: 'image' | 'document' | 'file';
  name: string;
  mimeType: string;
  sizeBytes: number;
  dataUrl?: string;
  base64Data?: string;
  textContent?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  timestamp: string;
  interactionId?: string;
  steps?: ExecutionStep[];
  artifactIds?: string[];
  modifiedFiles?: string[];
  activeSkills?: string[];
  attachments?: ChatAttachment[];
  personaName?: string;
  bundledFiles?: string[];
  usage?: UsageStats;
  modelMeta?: {
    requestedModel: string;
    modelUsed: string;
    provider?: string;
    modelClassLabel?: string;
    substituted: boolean;
    fallbackReason?: string;
    succeeded: boolean;
  };
}

export type TaskStatus =
  | 'running'
  | 'waiting_for_provider'
  | 'recoverable'
  | 'completed'
  | 'failed';

export interface WorkspaceTaskSummary {
  id: string;
  space: 'workspace' | 'coding';
  runId?: string;
  title: string;
  status: TaskStatus;
  stage: string;
  currentRound: number;
  requestedModel: string;
  modelUsed?: string;
  waitUntil?: string;
  retryAfterSec?: number;
  errorMessage?: string;
  completedToolCount: number;
  pendingToolCount: number;
  modifiedFiles: string[];
  lastSuccessfulResult?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentRun {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  lastInteractionId?: string;
  taskId?: string;
  taskStatus?: TaskStatus;
  taskStage?: string;
  taskWaitUntil?: string;
  taskError?: string;
  messages: ChatMessage[];
}

export type HNFeedCategory = 'top' | 'best' | 'new' | 'show' | 'ask';

export interface HNStory {
  id: number;
  title: string;
  url?: string;
  domain?: string;
  by: string;
  score: number;
  descendants: number;
  time: number;
  text?: string;
  hnUrl: string;
}

export type EngineMode = 'model' | 'agent';

export type ThinkingLevel = 'auto' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export type ModelProvider = 'google' | 'openrouter' | 'openai_compat';

export type ModelStrength =
  | 'orchestrator'
  | 'coding'
  | 'review'
  | 'research'
  | 'writing'
  | 'fast';

export interface BackendAvailability {
  google: boolean;
  openrouter: boolean;
  openaiCompat: boolean;
  openaiCompatModel?: string;
}

export interface DiscoveredModel {
  id: string;
  name: string;
  contextLength: number;
  openWeight: boolean;
  provider: 'openrouter' | 'openai_compat';
}

export interface ModelDiscoveryResponse {
  availability: BackendAvailability;
  openrouterFree: DiscoveredModel[];
  openaiCompat: DiscoveredModel[];
  fetchedAt: string;
  cached: boolean;
  warnings: string[];
}

export type CapabilityCheckStatus = 'passed' | 'failed' | 'not_tested' | 'expired';

export interface ModelVerificationRecord {
  modelId: string;
  provider: ModelProvider;
  inferenceOk: boolean;
  toolCallOk: boolean;
  latencyMs?: number;
  verifiedAt: string;
  expiresAt?: string;
  stale: boolean;
  checks?: {
    inference: CapabilityCheckStatus;
    structuredToolCall: CapabilityCheckStatus;
    toolExecution: CapabilityCheckStatus;
    multiRoundToolCall: CapabilityCheckStatus;
    invalidArgRecovery: CapabilityCheckStatus;
    contextRetention: CapabilityCheckStatus;
    streaming: CapabilityCheckStatus;
    errorRecovery: CapabilityCheckStatus;
  };
  latencyBreakdown?: {
    inferenceMs?: number;
    toolCallMs?: number;
    multiRoundMs?: number;
    invalidArgMs?: number;
    streamingMs?: number;
  };
  error?: string;
  note?: string;
}

export interface ModelCapabilityEntry {
  id: string;
  provider: ModelProvider;
  costTier: 'free_tier' | 'free_rotating' | 'local' | 'paid';
  contextWindow: number;
  supportsTools: boolean;
  supportsMultimodal: boolean;
  capabilitySource: 'tested' | 'estimated';
  scores: {
    reasoning: number;
    coding: number;
    research: number;
    writing: number;
    speed: number;
  };
  available: boolean;
  retired: boolean;
  quotaExhausted?: boolean;
  cooldownRemainingSec: number;
  health?: {
    lastOkAt?: string;
    lastToolCallOkAt?: string;
    lastErrorAt?: string;
    avgLatencyMs?: number;
    lastLatencyMs?: number;
    successCount: number;
    failureCount: number;
    consecutiveFailures: number;
    quotaReason?: string;
  };
  verification?: ModelVerificationRecord;
}

export interface ModelRoutingStatusResponse {
  availability: BackendAvailability;
  models: ModelCapabilityEntry[];
  updatedAt: string;
}

export interface ModelConfig {
  id: string;
  label: string;
  mode: EngineMode;
  thinkingLevel: ThinkingLevel;
  autoRouteEnabled?: boolean;
  freeOnlyRouting?: boolean;
}

export interface ModelPreset {
  id: string;
  label: string;
  mode: EngineMode;
  tier: 'free' | 'paid';
  provider: ModelProvider;
  openSource?: boolean;
  strengths: ModelStrength[];
  requiresEnv?: string;
  contextWindow: number;
  maxOutputTokens: number;
  description: string;
}

export interface VibecodeToolLink {
  id: string;
  name: string;
  url: string;
  category: string;
}

export interface WorkspaceExportBundle {
  version: number;
  exportedAt: string;
  runs: AgentRun[];
  artifacts: WorkspaceArtifact[];
  projectFiles?: ProjectFile[];
  codingFiles?: ProjectFile[];
  codingRuns?: AgentRun[];
  toolLinks?: VibecodeToolLink[];
  skills?: WorkspaceSkill[];
  subAgents?: WorkspaceSubAgent[];
  personas?: PersonaPreset[];
  connectors?: WorkspaceConnector[];
  modelConfig?: ModelConfig;
  savedDiffs?: SavedDiffRecord[];
  usageRecords?: UsageRecord[];
  quotaConfig?: UsageQuotaConfig;
  dynamicMcpRouting?: boolean;
}
