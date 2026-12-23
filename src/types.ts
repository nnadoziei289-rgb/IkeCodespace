export type WorkspaceTab = 'workspace' | 'agents' | 'skills' | 'connectors' | 'feed';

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
  toolPermissions: SubAgentToolPermission[];
  enabled: boolean;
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
  usage?: UsageStats;
}

export interface AgentRun {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  lastInteractionId?: string;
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

export interface ModelConfig {
  id: string;
  label: string;
  mode: EngineMode;
  thinkingLevel: ThinkingLevel;
}

export interface ModelPreset {
  id: string;
  label: string;
  mode: EngineMode;
  tier: 'free' | 'paid';
  description: string;
}

export interface WorkspaceExportBundle {
  version: number;
  exportedAt: string;
  runs: AgentRun[];
  artifacts: WorkspaceArtifact[];
  projectFiles?: ProjectFile[];
  skills?: WorkspaceSkill[];
  subAgents?: WorkspaceSubAgent[];
  connectors?: WorkspaceConnector[];
  modelConfig?: ModelConfig;
}
