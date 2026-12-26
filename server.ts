import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { GoogleGenAI } from '@google/genai';
import {
  buildSanitizedAssistantMsgFromSteps,
  buildStatelessGeminiInput,
  extractGeminiReplayableSteps,
  extractGeminiThoughtSignatures,
  normalizePromptToGeminiSteps,
  stripSignatureFieldsDeep,
  stripThoughtSignaturesFromMessages,
  type CompatChatMessage,
  type CompatToolCall,
  type ThoughtSignatureRecord,
} from './src/utils/thoughtSignatures.ts';
import {
  getModelIdleTimeoutMs,
  getModelTimeoutMs,
  isTimeoutError,
  ModelTimeoutError,
  type RoundMetric,
} from './src/utils/runtimeConfig.ts';
import {
  appendPendingInputToGeminiHistory,
  applyProviderTurnTransition,
  buildRoundMetricRecord,
  runWithWriteOnceGuard,
  WriteOutcomeUnknownError,
  type ProviderTurnState,
} from './src/utils/orchestratorState.ts';
import { consumeGeminiInteractionStream } from './src/utils/geminiStream.ts';
import { type UnknownWriteIntentRecord } from './src/utils/journalTypes.ts';
import { DurableStoreError, TursoJournal } from './src/utils/tursoJournal.ts';
import {
  requireWriteOriginAndHeader,
  safePublicFetch,
} from './src/utils/accessControl.ts';

import {
  assessTaskComplexity,
  buildOrchestrationPriorityList,
  rebalanceActiveSubAgents,
} from './src/utils/orchestration.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const NGINX_PORT = Number(process.env.NGINX_PORT) || 0;
const RAW_PORT = Number(process.env.PORT) || 0;
const DEFAULT_APP_PORT = Number(process.env.DEFAULT_APP_PORT) || 3000;
const PORT = RAW_PORT && RAW_PORT !== NGINX_PORT ? RAW_PORT : DEFAULT_APP_PORT;
const DEFAULT_MODEL_NAME = 'gemini-4-hydrogen';
const MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{1,100}$/;
const ALLOWED_THINKING_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);
const MAX_TOOL_ROUNDS = 10;
const MAX_SUBAGENT_ROUNDS = 5;
const MAX_SUBAGENTS = 10;
const MAX_PARALLEL_SUBAGENTS = 4;
const MAX_PROJECT_FILES = 150;
const MAX_FILE_CHARS = 250_000;
const MAX_RESEARCHER_CHARS = 5600;
const MAX_REVIEW_REJECT_LOOPS = 2;
const SUBAGENT_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const ALLOWED_SUBAGENT_PERMS = new Set<string>([
  'project_read',
  'project_write',
  'web_search',
  'hacker_news',
  'github',
  'custom_http',
  'pdf_export',
]);
const HN_BASE_URL = 'https://hacker-news.firebaseio.com/v0';

const ALLOWED_HN_FEEDS: Record<string, string> = {
  top: 'topstories',
  best: 'beststories',
  new: 'newstories',
  show: 'showstories',
  ask: 'askstories',
};

const BASE_SYSTEM_INSTRUCTION = `You are Shadow Swarm, an autonomous engineering orchestrator inside IKECodespace operating with Antigravity execution discipline.

Core Coding & Verification Tools:
- list_project_files: Inspect the project directory tree and file sizes.
- read_project_file: Read the full contents of a file in the project.
- write_project_file: Create or overwrite a file in the project. Always write complete, working code without placeholders.
- delete_project_file: Delete a file from the project.
- search_project_files: Search across project files for a keyword or identifier.
- verify_project_code: Run syntax/reference checks across workspace JS/JSON/HTML files and optionally sandbox-execute a .js/.mjs entry file.
- load_skill: Load the full SKILL.md instructions for a relevant enabled skill (progressive disclosure).
- update_swarm_state: Publish your step-by-step plan and progress to the live trace (not the chat output).

MCP Tools (dynamically routed when relevant and enabled):
- google_search: Search the live web.
- url_context: Read and analyze public web URLs.
- fetch_hacker_news_top: Read live stories from the official Hacker News API.
- github_fetch_repo: Fetch public repository metadata and files from GitHub (owner/repo).
- call_http_connector: Perform a safe read-only GET request to an enabled custom public JSON API MCP.
- generate_pdf_report: Render and save a formatted downloadable PDF document.

Autonomous Antigravity Workflow:
- Act autonomously from start to finish: inspect relevant files first, record your plan via update_swarm_state, implement complete changes, and verify before responding.
- Always call verify_project_code after creating or modifying code files to catch syntax errors, broken HTML links, invalid JSON, or runtime errors, and fix failures automatically before finishing.
- Delegate focused subtasks to The Shadow 5 members (coder, reviewer, researcher, writer) in isolated contexts drawn from segregated token pools.
- Keep Reviewer blind: pass only file paths, code/diffs, and specs to Reviewer (never Coder thoughts or defense), and stop Coder->Reviewer loops after 2 rejections.
- Never fabricate tool outputs, test results, URLs, or file paths.
- Keep final chat output crisp and direct: answer the prompt and list exact verified file changes without boilerplate paragraphs.`;

interface PdfSectionInput {
  heading: string;
  body: string;
  bullets?: string[];
  link?: string;
  meta?: string;
}

interface ProjectFileInput {
  path: string;
  content: string;
  language?: string;
}

interface SkillInput {
  name: string;
  description?: string;
  triggers?: string[];
  instructions: string;
}

interface PersonaInput {
  name: string;
  instructions: string;
  temperature?: number;
  maxOutputTokens?: number;
  thinkingLevel?: string;
}

interface AttachmentInput {
  kind: 'image' | 'document' | 'file';
  name: string;
  mimeType: string;
  base64Data?: string;
  textContent?: string;
}

interface CustomHttpConnectorInput {
  id: string;
  name: string;
  description?: string;
  endpointUrl: string;
}

type SubAgentToolPermission =
  | 'project_read'
  | 'project_write'
  | 'web_search'
  | 'hacker_news'
  | 'github'
  | 'custom_http'
  | 'pdf_export';

interface SubAgentInput {
  id: string;
  slug: string;
  name: string;
  description: string;
  instructions: string;
  modelId?: string;
  thinkingLevel?: string;
  toolPermissions: SubAgentToolPermission[];
}

interface ToolRuntimeOptions {
  googleSearch: boolean;
  urlContext: boolean;
  hackerNews: boolean;
  github: boolean;
  pdfExport: boolean;
  customConnectors: CustomHttpConnectorInput[];
}

interface ProjectFileEntry {
  path: string;
  content: string;
  language: string;
}

interface HNStoryResponse {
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

function getGenAIClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please check Settings > Secrets in AI Studio.',
    );
  }
  return new GoogleGenAI({ apiKey });
}

function sanitizeProjectPath(raw: string): string {
  const normalized = String(raw ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .map((seg) => seg.replace(/[^a-zA-Z0-9._-]/g, '-'))
    .join('/')
    .slice(0, 120);
  return normalized || 'untitled.txt';
}

function detectLanguage(filePath: string): string {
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
    case 'markdown':
      return 'markdown';
    case 'py':
      return 'python';
    case 'sql':
      return 'sql';
    case 'yml':
    case 'yaml':
      return 'yaml';
    case 'sh':
      return 'bash';
    default:
      return 'plaintext';
  }
}

function sanitizeFilename(raw: string, fallbackExt: string): string {
  const base =
    String(raw || 'report')
      .replace(/\\/g, '/')
      .split('/')
      .pop() || 'report';
  const cleaned = base
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  if (!cleaned) {
    return `report${fallbackExt}`;
  }
  const ext = fallbackExt.startsWith('.') ? fallbackExt : `.${fallbackExt}`;
  return cleaned.endsWith(ext)
    ? cleaned
    : `${cleaned.replace(/\.[a-z0-9]+$/i, '')}${ext}`;
}

function sanitizePdfText(input: string): string {
  return String(input ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');
}

function extractDomain(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

function stripHtmlBasic(html?: string): string | undefined {
  if (!html) return undefined;
  return html
    .replace(/<p>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#x2F;/g, '/')
    .trim()
    .slice(0, 600);
}

async function fetchHackerNewsStories(
  category: string,
  limit: number,
): Promise<HNStoryResponse[]> {
  const endpoint = ALLOWED_HN_FEEDS[category] ?? ALLOWED_HN_FEEDS.top;
  const safeLimit = Math.max(1, Math.min(30, Math.floor(Number(limit) || 10)));

  const idsRes = await fetch(`${HN_BASE_URL}/${endpoint}.json`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!idsRes.ok) {
    throw new Error(`Hacker News API returned HTTP ${idsRes.status}`);
  }
  const ids = (await idsRes.json()) as number[];
  const slice = ids.slice(0, safeLimit);

  const items: Array<HNStoryResponse | null> = await Promise.all(
    slice.map(async (id): Promise<HNStoryResponse | null> => {
      try {
        const res = await fetch(`${HN_BASE_URL}/item/${id}.json`, {
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as Record<string, unknown> | null;
        if (!data || !data.title) return null;
        const url = typeof data.url === 'string' ? data.url : undefined;
        return {
          id: Number(data.id),
          title: String(data.title),
          url,
          domain: extractDomain(url),
          by: String(data.by ?? 'unknown'),
          score: Number(data.score ?? 0),
          descendants: Number(data.descendants ?? 0),
          time: Number(data.time ?? Math.floor(Date.now() / 1000)),
          text: stripHtmlBasic(typeof data.text === 'string' ? data.text : undefined),
          hnUrl: `https://news.ycombinator.com/item?id=${Number(data.id)}`,
        };
      } catch {
        return null;
      }
    }),
  );

  return items.filter((item): item is HNStoryResponse => item !== null);
}

const GITHUB_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
const TEXT_FILE_EXT_RE = /\.(html?|css|scss|js|mjs|cjs|jsx|ts|tsx|json|md|txt|py|sql|ya?ml|toml|svg|xml|sh|env\.example)$/i;

async function fetchGitHubPublicRepo(
  ownerRaw: string,
  repoRaw: string,
  subdirRaw?: string,
  maxFiles = 12,
): Promise<{
  repo: string;
  description: string;
  stars: number;
  defaultBranch: string;
  files: Array<{ path: string; content: string; language: string }>;
}> {
  const owner = ownerRaw.trim();
  const repo = repoRaw.trim().replace(/\.git$/i, '');
  if (
    !GITHUB_SEGMENT_RE.test(owner) ||
    !GITHUB_SEGMENT_RE.test(repo) ||
    owner.includes('..') ||
    repo.includes('..')
  ) {
    throw new Error('Invalid GitHub owner or repository name.');
  }

  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'IKECodespace/1.0',
  };

  const metaRes = await safePublicFetch(`https://api.github.com/repos/${owner}/${repo}`, {
    headers,
    allowedHosts: ['api.github.com'],
    requireHttps: true,
    timeoutMs: 10_000,
    maxBytes: 512 * 1024,
    maxRedirects: 2,
  });
  if (!metaRes.ok) {
    throw new Error(
      metaRes.status === 404
        ? `GitHub repository "${owner}/${repo}" not found or private.`
        : `GitHub API returned HTTP ${metaRes.status}.`,
    );
  }
  const meta = JSON.parse(metaRes.body) as {
    full_name?: string;
    description?: string | null;
    stargazers_count?: number;
    default_branch?: string;
  };
  const branch = meta.default_branch || 'main';
  const cleanSubdir = subdirRaw
    ? sanitizeProjectPath(subdirRaw).replace(/\/+$/, '')
    : '';
  const contentsUrl = cleanSubdir
    ? `https://api.github.com/repos/${owner}/${repo}/contents/${encodeURIComponent(cleanSubdir).replace(/%2F/g, '/')}?ref=${encodeURIComponent(branch)}`
    : `https://api.github.com/repos/${owner}/${repo}/contents?ref=${encodeURIComponent(branch)}`;

  const listRes = await safePublicFetch(contentsUrl, {
    headers,
    allowedHosts: ['api.github.com'],
    requireHttps: true,
    timeoutMs: 10_000,
    maxBytes: 512 * 1024,
    maxRedirects: 2,
  });
  if (!listRes.ok) {
    throw new Error(`Could not list repository files (HTTP ${listRes.status}).`);
  }
  const entries = JSON.parse(listRes.body) as Array<{
    name: string;
    path: string;
    type: string;
    size: number;
    download_url: string | null;
  }>;

  if (!Array.isArray(entries)) {
    throw new Error('GitHub path did not return a directory listing.');
  }

  const candidates = entries
    .filter(
      (entry) =>
        entry.type === 'file' &&
        entry.download_url &&
        entry.size <= 80_000 &&
        TEXT_FILE_EXT_RE.test(entry.name),
    )
    .slice(0, Math.max(1, Math.min(20, maxFiles)));

  const files: Array<{ path: string; content: string; language: string }> = [];
  for (const entry of candidates) {
    try {
      const fRes = await safePublicFetch(entry.download_url!, {
        headers: { 'User-Agent': 'IKECodespace/1.0' },
        allowedHosts: ['raw.githubusercontent.com'],
        requireHttps: true,
        timeoutMs: 8_000,
        maxBytes: 128 * 1024,
        maxRedirects: 2,
      });
      if (!fRes.ok) continue;
      const content = fRes.body;
      const safePath = sanitizeProjectPath(`repos/${repo}/${entry.path}`);
      files.push({
        path: safePath,
        content: content.slice(0, MAX_FILE_CHARS),
        language: detectLanguage(safePath),
      });
    } catch {
      // skip blocked or failed file
    }
  }

  return {
    repo: meta.full_name || `${owner}/${repo}`,
    description: meta.description || '',
    stars: Number(meta.stargazers_count ?? 0),
    defaultBranch: branch,
    files,
  };
}

async function buildPdfBuffer(params: {
  title: string;
  subtitle?: string;
  sections: PdfSectionInput[];
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: 54, bottom: 58, left: 54, right: 54 },
      bufferPages: true,
      info: {
        Title: sanitizePdfText(params.title),
        Author: 'IKECodespace',
        Subject: sanitizePdfText(params.subtitle || 'Generated Report'),
        CreationDate: new Date(),
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth =
      doc.page.width - doc.page.margins.left - doc.page.margins.right;

    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(20);
    doc.text(sanitizePdfText(params.title), { width: pageWidth });

    if (params.subtitle) {
      doc.moveDown(0.35);
      doc.fillColor('#475569').font('Helvetica').fontSize(10.5);
      doc.text(sanitizePdfText(params.subtitle), { width: pageWidth });
    }

    doc.moveDown(0.5);
    doc.fillColor('#64748B').font('Helvetica').fontSize(8.5);
    doc.text(`Generated by IKECodespace  |  ${new Date().toUTCString()}`, {
      width: pageWidth,
    });

    doc.moveDown(0.6);
    const ruleY = doc.y;
    doc
      .strokeColor('#2563EB')
      .lineWidth(1.5)
      .moveTo(doc.page.margins.left, ruleY)
      .lineTo(doc.page.width - doc.page.margins.right, ruleY)
      .stroke();
    doc.moveDown(1.0);

    for (let i = 0; i < params.sections.length; i++) {
      const section = params.sections[i];
      if (!section) continue;

      if (doc.y > doc.page.height - 150) {
        doc.addPage();
      }

      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(12);
      doc.text(sanitizePdfText(section.heading), { width: pageWidth });

      if (section.meta) {
        doc.moveDown(0.15);
        doc.fillColor('#64748B').font('Helvetica').fontSize(8.5);
        doc.text(sanitizePdfText(section.meta), { width: pageWidth });
      }

      if (section.body) {
        doc.moveDown(0.3);
        doc.fillColor('#1E293B').font('Helvetica').fontSize(10);
        doc.text(sanitizePdfText(section.body), {
          width: pageWidth,
          lineGap: 3,
        });
      }

      if (Array.isArray(section.bullets) && section.bullets.length > 0) {
        doc.moveDown(0.25);
        doc.fillColor('#334155').font('Helvetica').fontSize(9.5);
        for (const bullet of section.bullets.slice(0, 12)) {
          if (!bullet) continue;
          doc.text(`•  ${sanitizePdfText(String(bullet))}`, {
            width: pageWidth - 10,
            indent: 8,
            lineGap: 2,
          });
        }
      }

      if (section.link && /^https?:\/\//i.test(section.link)) {
        doc.moveDown(0.2);
        doc.fillColor('#2563EB').font('Helvetica').fontSize(8.5);
        doc.text(sanitizePdfText(section.link), {
          width: pageWidth,
          link: section.link,
          underline: true,
        });
      }

      doc.moveDown(0.75);

      if (i < params.sections.length - 1) {
        const divY = doc.y;
        doc
          .strokeColor('#E2E8F0')
          .lineWidth(0.6)
          .moveTo(doc.page.margins.left, divY)
          .lineTo(doc.page.width - doc.page.margins.right, divY)
          .stroke();
        doc.moveDown(0.75);
      }
    }

    const range = doc.bufferedPageRange();
    for (let p = range.start; p < range.start + range.count; p++) {
      doc.switchToPage(p);
      const oldBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.fillColor('#94A3B8').font('Helvetica').fontSize(8);
      doc.text(
        `Page ${p + 1} of ${range.count}`,
        doc.page.margins.left,
        doc.page.height - 32,
        { width: pageWidth, align: 'right' },
      );
      doc.page.margins.bottom = oldBottom;
    }

    doc.end();
  });
}

function resolveThinkingLevel(
  modelId: string,
  rawThinking: string,
): string | undefined {
  if (!ALLOWED_THINKING_LEVELS.has(rawThinking)) return undefined;
  const isGemini4 = modelId.startsWith('gemini-4-');
  const supportsXHigh =
    modelId === 'gemini-helium' ||
    modelId === 'gemini-4-neon' ||
    modelId === 'gemini-4-hydrogen';
  if (rawThinking === 'minimal' && isGemini4) return 'low';
  if (rawThinking === 'xhigh' && !supportsXHigh) return 'high';
  return rawThinking;
}

function supportsSamplingParams(modelId: string): boolean {
  return (
    modelId !== 'gemini-helium' &&
    !modelId.startsWith('gemini-4-')
  );
}

const ROLE_DEFAULT_THINKING: Record<string, string> = {
  'shadow-swarm': 'medium',
  researcher: 'low',
  coder: 'medium',
  reviewer: 'medium',
  writer: 'minimal',
};

interface ModelCapabilitySpec {
  id: string;
  provider: 'google' | 'openrouter' | 'openai_compat';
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
}

type CapabilityCheckStatus = 'passed' | 'failed' | 'not_tested' | 'expired';

interface ModelRecoveryEvent {
  timestamp: string;
  event: 'success' | 'tool_success' | 'failure' | 'cooldown' | 'daily_quota' | 'retired' | 'recovered';
  detail?: string;
}

interface ModelHealthEntry {
  lastOkAt?: number;
  lastToolCallOkAt?: number;
  lastErrorAt?: number;
  lastErrorMsg?: string;
  consecutiveFailures: number;
  successCount: number;
  failureCount: number;
  avgLatencyMs?: number;
  lastLatencyMs?: number;
  cooldownUntil: number;
  quotaExhaustedUntil?: number;
  quotaReason?: string;
  retiredUntil: number;
  recoveryHistory: ModelRecoveryEvent[];
}

interface ModelVerificationEntry {
  modelId: string;
  provider: 'google' | 'openrouter' | 'openai_compat';
  inferenceOk: boolean;
  toolCallOk: boolean;
  latencyMs?: number;
  verifiedAt: string;
  expiresAt: string;
  checks: {
    inference: CapabilityCheckStatus;
    structuredToolCall: CapabilityCheckStatus;
    toolExecution: CapabilityCheckStatus;
    multiRoundToolCall: CapabilityCheckStatus;
    invalidArgRecovery: CapabilityCheckStatus;
    contextRetention: CapabilityCheckStatus;
    streaming: CapabilityCheckStatus;
    errorRecovery: CapabilityCheckStatus;
  };
  latencyBreakdown: {
    inferenceMs?: number;
    toolCallMs?: number;
    multiRoundMs?: number;
    invalidArgMs?: number;
    streamingMs?: number;
  };
  error?: string;
  note?: string;
}

const VERIFICATION_PASS_TTL_MS = 24 * 60 * 60 * 1000;
const VERIFICATION_FAIL_TTL_MS = 60 * 60 * 1000;
const MODEL_STATE_PATH = path.resolve(__dirname, '.data', 'model-state.json');
const modelHealthMap = new Map<string, ModelHealthEntry>();
const verificationStore = new Map<string, ModelVerificationEntry>();

function normalizeVerificationChecks(raw: Partial<ModelVerificationEntry['checks']> | undefined): ModelVerificationEntry['checks'] {
  return {
    inference: raw?.inference ?? 'not_tested',
    structuredToolCall: raw?.structuredToolCall ?? 'not_tested',
    toolExecution: raw?.toolExecution ?? 'not_tested',
    multiRoundToolCall: raw?.multiRoundToolCall ?? 'not_tested',
    invalidArgRecovery: raw?.invalidArgRecovery ?? 'not_tested',
    contextRetention: raw?.contextRetention ?? 'not_tested',
    streaming: raw?.streaming ?? 'not_tested',
    errorRecovery: raw?.errorRecovery ?? 'not_tested',
  };
}

function loadModelState(): void {
  try {
    if (!fs.existsSync(MODEL_STATE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(MODEL_STATE_PATH, 'utf8')) as {
      health?: Record<string, ModelHealthEntry>;
      verifications?: Record<string, ModelVerificationEntry>;
    };
    if (raw.health && typeof raw.health === 'object') {
      for (const [k, v] of Object.entries(raw.health)) {
        if (v && typeof v === 'object') {
          modelHealthMap.set(k, {
            lastOkAt: v.lastOkAt,
            lastToolCallOkAt: v.lastToolCallOkAt,
            lastErrorAt: v.lastErrorAt,
            lastErrorMsg: v.lastErrorMsg,
            consecutiveFailures: Number(v.consecutiveFailures ?? 0),
            successCount: Number(v.successCount ?? 0),
            failureCount: Number(v.failureCount ?? 0),
            avgLatencyMs: typeof v.avgLatencyMs === 'number' ? v.avgLatencyMs : undefined,
            lastLatencyMs: typeof v.lastLatencyMs === 'number' ? v.lastLatencyMs : undefined,
            cooldownUntil: Number(v.cooldownUntil ?? 0),
            quotaExhaustedUntil: typeof v.quotaExhaustedUntil === 'number' ? v.quotaExhaustedUntil : undefined,
            quotaReason: typeof v.quotaReason === 'string' ? v.quotaReason : undefined,
            retiredUntil: Number(v.retiredUntil ?? 0),
            recoveryHistory: Array.isArray(v.recoveryHistory) ? v.recoveryHistory.slice(-10) : [],
          });
        }
      }
    }
    if (raw.verifications && typeof raw.verifications === 'object') {
      for (const [k, v] of Object.entries(raw.verifications)) {
        if (v && typeof v === 'object' && typeof v.verifiedAt === 'string') {
          verificationStore.set(k, {
            ...v,
            checks: normalizeVerificationChecks(v.checks),
            latencyBreakdown: v.latencyBreakdown ?? {},
          });
        }
      }
    }
  } catch {
    // Ignore corrupt state file and start clean
  }
}

function saveModelState(): void {
  try {
    fs.mkdirSync(path.dirname(MODEL_STATE_PATH), { recursive: true });
    const payload = {
      updatedAt: new Date().toISOString(),
      health: Object.fromEntries(modelHealthMap.entries()),
      verifications: Object.fromEntries(verificationStore.entries()),
    };
    const tmpPath = `${MODEL_STATE_PATH}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, MODEL_STATE_PATH);
  } catch {
    // Non-fatal persistence write error
  }
}

loadModelState();

type PersistedTaskStatus =
  | 'running'
  | 'waiting_for_provider'
  | 'awaiting_confirmation'
  | 'recoverable'
  | 'completed'
  | 'failed';

interface CompletedToolCallRecord {
  key: string;
  callId: string;
  actionId?: string;
  round: number;
  name: string;
  argsHash: string;
  output: Record<string, unknown>;
  modifiedFiles: string[];
  createdArtifacts: string[];
  completedAt: string;
}

interface PendingToolCallItem {
  id: string;
  actionId?: string;
  name: string;
  args: Record<string, unknown>;
}

interface PersistedWorkspaceTask {
  id: string;
  space: 'workspace' | 'coding';
  runId?: string;
  title: string;
  prompt: string;
  combinedPromptText: string;
  status: PersistedTaskStatus;
  stage: string;
  currentRound: number;
  requestedModel: string;
  modelUsed?: string;
  engineMode: 'model' | 'agent';
  rawThinking: string;
  autoRouteEnabled: boolean;
  freeOnlyRouting: boolean;
  dynamicMcpRouting: boolean;
  waitUntil?: string;
  retryAfterSec?: number;
  errorMessage?: string;
  interactionId?: string;
  thoughtSignatures?: ThoughtSignatureRecord[];
  geminiHistory?: Array<Record<string, unknown>>;
  needsStatelessGeminiRebuild?: boolean;
  roundMetrics?: RoundMetric[];
  completedWriteKeys?: string[];
  pendingWriteConfirmations?: UnknownWriteIntentRecord[];
  combinedOutput: string;
  loadedSkills: string[];
  reviewRejectCount: number;
  pendingInput: unknown;
  openAiMessages: OpenAiCompatMessage[];
  completedToolCalls: CompletedToolCallRecord[];
  pendingToolCalls: PendingToolCallItem[];
  modifiedFiles: string[];
  createdArtifacts: string[];
  fileSnapshotMap: ProjectFileEntry[];
  initialFileSnapshot: ProjectFileEntry[];
  skills: SkillInput[];
  subAgents: SubAgentInput[];
  persona?: PersonaInput;
  toolOpts: ToolRuntimeOptions;
  lastSuccessfulResult?: string;
  createdAt: string;
  updatedAt: string;
}

const MAX_PERSISTED_TASKS = 50;
const taskStore = new Map<string, PersistedWorkspaceTask>();
const tursoJournal = new TursoJournal();

async function syncTaskStoreFromJournal(activeSnapshotIds?: Set<string>): Promise<void> {
  const journalTaskIds = await tursoJournal.listDistinctTaskIds(MAX_PERSISTED_TASKS);
  for (const tid of journalTaskIds) {
    const rec = await tursoJournal.reconstructTaskFromJournal(tid);
    if (rec.deleted || (activeSnapshotIds && !activeSnapshotIds.has(tid))) {
      taskStore.delete(tid);
      continue;
    }
    const snap = rec.snapshot as Partial<PersistedWorkspaceTask> | undefined;
    const existing = taskStore.get(tid);
    const base = existing ?? (snap && typeof snap.id === 'string' ? (snap as PersistedWorkspaceTask) : undefined);
    if (!base) continue;

    const unknownWrites = rec.writeRecovery.unknownWrites;
    const mergedFiles = Array.isArray(snap?.fileSnapshotMap)
      ? (snap!.fileSnapshotMap as ProjectFileEntry[])
      : base.fileSnapshotMap;
    const mergedModified = Array.from(
      new Set([...(base.modifiedFiles ?? []), ...((Array.isArray(snap?.modifiedFiles) ? snap!.modifiedFiles : []) as string[])]),
    );
    const hasUnknownWrites = unknownWrites.length > 0;
    const rawRecoveredStatus = (snap?.status as PersistedTaskStatus | undefined) ?? base.status;
    const nextStatus: PersistedTaskStatus = hasUnknownWrites
      ? 'awaiting_confirmation'
      : rawRecoveredStatus === 'running' || base.status === 'running'
        ? 'recoverable'
        : rawRecoveredStatus;
    const nextStage = hasUnknownWrites
      ? 'outcome_unknown_confirmation_required'
      : rawRecoveredStatus === 'running'
        ? rec.latestStage || 'server_restarted_recoverable'
        : rec.latestStage || base.stage;

    const mappedPending: PendingToolCallItem[] = Array.isArray(rec.pendingActions)
      ? rec.pendingActions.map((a) => ({
          id: String(a.callId ?? a.id ?? ''),
          actionId: typeof a.actionId === 'string' ? a.actionId : undefined,
          name: String(a.toolName ?? a.name ?? ''),
          args: (a.args && typeof a.args === 'object' ? a.args : {}) as Record<string, unknown>,
        }))
      : base.pendingToolCalls;

    taskStore.set(tid, {
      ...base,
      ...(snap ?? {}),
      status: nextStatus,
      stage: nextStage,
      currentRound: typeof rec.latestRound === 'number' ? Math.max(1, rec.latestRound) : base.currentRound,
      pendingToolCalls: mappedPending,
      fileSnapshotMap: mergedFiles,
      modifiedFiles: mergedModified,
      pendingWriteConfirmations: unknownWrites,
      completedToolCalls: Array.isArray(base.completedToolCalls) ? base.completedToolCalls : [],
      createdArtifacts: Array.isArray(base.createdArtifacts) ? base.createdArtifacts : [],
      loadedSkills: Array.isArray(base.loadedSkills) ? base.loadedSkills : [],
      geminiHistory: Array.isArray(snap?.geminiHistory) ? (snap!.geminiHistory as Array<Record<string, unknown>>) : base.geminiHistory ?? [],
      needsStatelessGeminiRebuild: Boolean(snap?.needsStatelessGeminiRebuild ?? base.needsStatelessGeminiRebuild),
      roundMetrics: Array.isArray(snap?.roundMetrics) ? (snap!.roundMetrics as RoundMetric[]) : base.roundMetrics ?? [],
      completedWriteKeys: Array.from(rec.writeRecovery.unackedByWriteKey.keys()),
    });
  }
}

async function loadTasks(): Promise<void> {
  // Strictly load snapshots and journal events from Turso (no local .data/ fallback).
  const snapshots = await tursoJournal.loadTaskSnapshots(MAX_PERSISTED_TASKS);
  const activeSnapshotIds = new Set<string>();
  for (const raw of snapshots) {
    const t = raw as Partial<PersistedWorkspaceTask>;
    if (t && typeof t === 'object' && typeof t.id === 'string') {
      activeSnapshotIds.add(t.id);
      const status: PersistedTaskStatus = t.status === 'running' ? 'recoverable' : (t.status as PersistedTaskStatus);
      taskStore.set(t.id, {
        ...(t as PersistedWorkspaceTask),
        status,
        stage: t.status === 'running' ? 'server_restarted_recoverable' : String(t.stage ?? 'unknown'),
        completedToolCalls: Array.isArray(t.completedToolCalls) ? t.completedToolCalls : [],
        pendingToolCalls: Array.isArray(t.pendingToolCalls) ? t.pendingToolCalls : [],
        modifiedFiles: Array.isArray(t.modifiedFiles) ? t.modifiedFiles : [],
        createdArtifacts: Array.isArray(t.createdArtifacts) ? t.createdArtifacts : [],
        loadedSkills: Array.isArray(t.loadedSkills) ? t.loadedSkills : [],
        geminiHistory: Array.isArray(t.geminiHistory) ? t.geminiHistory : [],
        needsStatelessGeminiRebuild: Boolean(t.needsStatelessGeminiRebuild),
        roundMetrics: Array.isArray(t.roundMetrics) ? t.roundMetrics : [],
        completedWriteKeys: Array.isArray(t.completedWriteKeys) ? t.completedWriteKeys : [],
      });
    }
  }
  await syncTaskStoreFromJournal(activeSnapshotIds);
}

function serializeTaskSummary(task: PersistedWorkspaceTask) {
  return {
    id: task.id,
    space: task.space,
    runId: task.runId,
    title: task.title,
    status: task.status,
    stage: task.stage,
    currentRound: task.currentRound,
    requestedModel: task.requestedModel,
    modelUsed: task.modelUsed,
    waitUntil: task.waitUntil,
    retryAfterSec: task.retryAfterSec,
    errorMessage: task.errorMessage,
    completedToolCount: task.completedToolCalls.length,
    pendingToolCount: task.pendingToolCalls.length,
    thoughtSignatureCount: task.thoughtSignatures?.length ?? 0,
    completedWriteCount: task.completedWriteKeys?.length ?? 0,
    pendingWriteConfirmations: task.pendingWriteConfirmations ?? [],
    needsStatelessGeminiRebuild: Boolean(task.needsStatelessGeminiRebuild),
    roundMetrics: task.roundMetrics ?? [],
    modifiedFiles: task.modifiedFiles,
    lastSuccessfulResult: task.lastSuccessfulResult,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

function stableStringify(val: unknown): string {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map((v) => stableStringify(v)).join(',')}]`;
  const entries = Object.entries(val as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

function buildToolIdempotencyKey(_round: number, name: string, args: Record<string, unknown>): {
  key: string;
  argsHash: string;
} {
  const argsHash = crypto.createHash('sha1').update(stableStringify(args)).digest('hex').slice(0, 16);
  return {
    key: `${name}:${argsHash}`,
    argsHash,
  };
}

// Initial Turso load runs asynchronously inside startServer() so /api/journal/status stays accessible.

const MODEL_CAPABILITIES: ModelCapabilitySpec[] = [
  {
    id: 'gemini-4-hydrogen',
    provider: 'google',
    costTier: 'free_tier',
    contextWindow: 1_048_576,
    supportsTools: true,
    supportsMultimodal: true,
    capabilitySource: 'estimated',
    scores: { reasoning: 8, coding: 9, research: 8, writing: 8, speed: 9 },
  },
  {
    id: 'gemini-helium',
    provider: 'google',
    costTier: 'free_tier',
    contextWindow: 1_048_576,
    supportsTools: true,
    supportsMultimodal: true,
    capabilitySource: 'estimated',
    scores: { reasoning: 9, coding: 9, research: 9, writing: 8, speed: 7 },
  },
  {
    id: 'gemini-4-argon',
    provider: 'google',
    costTier: 'paid',
    contextWindow: 1_048_576,
    supportsTools: true,
    supportsMultimodal: true,
    capabilitySource: 'estimated',
    scores: { reasoning: 9, coding: 8, research: 8, writing: 8, speed: 7 },
  },
  {
    id: 'gemini-4-neon',
    provider: 'google',
    costTier: 'paid',
    contextWindow: 1_048_576,
    supportsTools: true,
    supportsMultimodal: true,
    capabilitySource: 'estimated',
    scores: { reasoning: 9, coding: 10, research: 8, writing: 8, speed: 6 },
  },
  {
    id: 'gemini-4-carbon',
    provider: 'google',
    costTier: 'paid',
    contextWindow: 1_048_576,
    supportsTools: true,
    supportsMultimodal: true,
    capabilitySource: 'estimated',
    scores: { reasoning: 10, coding: 9, research: 9, writing: 8, speed: 5 },
  },
  {
    id: 'gemini-3.5-flash-lite',
    provider: 'google',
    costTier: 'free_tier',
    contextWindow: 1_048_576,
    supportsTools: true,
    supportsMultimodal: true,
    capabilitySource: 'estimated',
    scores: { reasoning: 6, coding: 6, research: 8, writing: 8, speed: 10 },
  },
  {
    id: 'z-ai/glm-5.3:free',
    provider: 'openrouter',
    costTier: 'free_rotating',
    contextWindow: 1_048_576,
    supportsTools: true,
    supportsMultimodal: false,
    capabilitySource: 'estimated',
    scores: { reasoning: 9, coding: 9, research: 8, writing: 7, speed: 6 },
  },
  {
    id: 'nvidia/nemotron-3-ultra-550b-a55b:free',
    provider: 'openrouter',
    costTier: 'free_rotating',
    contextWindow: 1_000_000,
    supportsTools: true,
    supportsMultimodal: false,
    capabilitySource: 'estimated',
    scores: { reasoning: 9, coding: 8, research: 8, writing: 7, speed: 5 },
  },
  {
    id: 'prime-intellect/intellect-4:free',
    provider: 'openrouter',
    costTier: 'free_rotating',
    contextWindow: 1_048_576,
    supportsTools: true,
    supportsMultimodal: false,
    capabilitySource: 'estimated',
    scores: { reasoning: 9, coding: 8, research: 7, writing: 6, speed: 5 },
  },
  {
    id: 'nvidia/nemotron-3.5-super-vl:free',
    provider: 'openrouter',
    costTier: 'free_rotating',
    contextWindow: 1_000_000,
    supportsTools: true,
    supportsMultimodal: true,
    capabilitySource: 'estimated',
    scores: { reasoning: 7, coding: 7, research: 9, writing: 7, speed: 7 },
  },
  {
    id: 'nvidia/nemotron-3.5-lightning:free',
    provider: 'openrouter',
    costTier: 'free_rotating',
    contextWindow: 1_000_000,
    supportsTools: true,
    supportsMultimodal: false,
    capabilitySource: 'estimated',
    scores: { reasoning: 6, coding: 6, research: 8, writing: 8, speed: 9 },
  },
  {
    id: 'google/gemma-4-31b-it:free',
    provider: 'openrouter',
    costTier: 'free_rotating',
    contextWindow: 262_144,
    supportsTools: true,
    supportsMultimodal: false,
    capabilitySource: 'estimated',
    scores: { reasoning: 7, coding: 8, research: 7, writing: 8, speed: 7 },
  },
  {
    id: 'google/gemma-4-26b-a4b-it:free',
    provider: 'openrouter',
    costTier: 'free_rotating',
    contextWindow: 262_144,
    supportsTools: true,
    supportsMultimodal: false,
    capabilitySource: 'estimated',
    scores: { reasoning: 7, coding: 7, research: 7, writing: 8, speed: 8 },
  },
  {
    id: 'openrouter/free',
    provider: 'openrouter',
    costTier: 'free_rotating',
    contextWindow: 200_000,
    supportsTools: true,
    supportsMultimodal: false,
    capabilitySource: 'estimated',
    scores: { reasoning: 6, coding: 6, research: 6, writing: 6, speed: 7 },
  },
  {
    id: 'local-openai-compat',
    provider: 'openai_compat',
    costTier: 'local',
    contextWindow: 131_072,
    supportsTools: true,
    supportsMultimodal: false,
    capabilitySource: 'estimated',
    scores: { reasoning: 7, coding: 7, research: 6, writing: 7, speed: 7 },
  },
];

const ROLE_WEIGHTS: Record<string, { reasoning: number; coding: number; research: number; writing: number; speed: number }> = {
  orchestrator: { reasoning: 0.4, coding: 0.25, research: 0.2, writing: 0.05, speed: 0.1 },
  coding: { reasoning: 0.25, coding: 0.5, research: 0.1, writing: 0.05, speed: 0.1 },
  review: { reasoning: 0.5, coding: 0.3, research: 0.1, writing: 0.05, speed: 0.05 },
  research: { reasoning: 0.15, coding: 0.05, research: 0.45, writing: 0.1, speed: 0.25 },
  writing: { reasoning: 0.1, coding: 0.05, research: 0.15, writing: 0.45, speed: 0.25 },
};

function recordModelSuccess(modelId: string, latencyMs?: number, usedToolCall = false): void {
  const now = Date.now();
  const prev = modelHealthMap.get(modelId);
  const wasFailing = Boolean(prev && prev.consecutiveFailures > 0);
  const history: ModelRecoveryEvent[] = [...(prev?.recoveryHistory ?? [])];
  if (wasFailing) {
    history.push({ timestamp: new Date(now).toISOString(), event: 'recovered' });
  } else {
    history.push({
      timestamp: new Date(now).toISOString(),
      event: usedToolCall ? 'tool_success' : 'success',
      detail: typeof latencyMs === 'number' ? `${latencyMs}ms` : undefined,
    });
  }
  const prevCount = prev?.successCount ?? 0;
  const avgLatencyMs =
    typeof latencyMs === 'number'
      ? prev?.avgLatencyMs
        ? Math.round((prev.avgLatencyMs * 0.7) + (latencyMs * 0.3))
        : Math.round(latencyMs)
      : prev?.avgLatencyMs;

  modelHealthMap.set(modelId, {
    lastOkAt: now,
    lastToolCallOkAt: usedToolCall ? now : prev?.lastToolCallOkAt,
    lastErrorAt: prev?.lastErrorAt,
    lastErrorMsg: undefined,
    consecutiveFailures: 0,
    successCount: prevCount + 1,
    failureCount: prev?.failureCount ?? 0,
    avgLatencyMs,
    lastLatencyMs: typeof latencyMs === 'number' ? Math.round(latencyMs) : prev?.lastLatencyMs,
    cooldownUntil: 0,
    retiredUntil: 0,
    recoveryHistory: history.slice(-10),
  });
  saveModelState();
}

function classifyQuotaFailure(
  status: number | undefined,
  message: string,
  retryAfterMs?: number,
): 'daily_quota' | 'temporary_429' | 'credits' | 'not_found' | 'other' {
  if (status === 404) return 'not_found';
  if (status === 402 || /insufficient credits|payment required/i.test(message)) return 'credits';
  if (
    /requests per day|daily.*limit|free.?tier.*limit|quota.*exceeded.*day/i.test(message) ||
    (typeof retryAfterMs === 'number' && retryAfterMs >= 10 * 60_000)
  ) {
    return 'daily_quota';
  }
  if (
    status === 429 ||
    /429|rate.?limit|resource_exhausted|too many requests|tokens?.{0,14}(limit|exhausted|exceeded)/i.test(message)
  ) {
    return 'temporary_429';
  }
  return 'other';
}

function recordModelFailure(modelId: string, status: number | undefined, message: string, retryAfterMs?: number): void {
  const now = Date.now();
  const prev = modelHealthMap.get(modelId) ?? {
    consecutiveFailures: 0,
    successCount: 0,
    failureCount: 0,
    cooldownUntil: 0,
    retiredUntil: 0,
    recoveryHistory: [],
  };
  const failures = prev.consecutiveFailures + 1;
  let cooldownUntil = prev.cooldownUntil;
  let quotaExhaustedUntil = prev.quotaExhaustedUntil;
  let quotaReason = prev.quotaReason;
  let retiredUntil = prev.retiredUntil;
  let evType: ModelRecoveryEvent['event'] = 'failure';

  const failureKind = classifyQuotaFailure(status, message, retryAfterMs);
  if (failureKind === 'not_found') {
    retiredUntil = now + 30 * 60 * 1000;
    evType = 'retired';
  } else if (failureKind === 'credits') {
    cooldownUntil = now + 15 * 60 * 1000;
    evType = 'cooldown';
  } else if (failureKind === 'daily_quota') {
    const delay = retryAfterMs && retryAfterMs > 60_000 ? retryAfterMs : 60 * 60 * 1000;
    cooldownUntil = now + delay;
    quotaExhaustedUntil = cooldownUntil;
    quotaReason = message.slice(0, 160);
    evType = 'daily_quota';
  } else if (failureKind === 'temporary_429') {
    const backoff = Math.min(5 * 60 * 1000, 15_000 * Math.pow(2, Math.min(failures - 1, 4)));
    cooldownUntil = now + Math.max(retryAfterMs ?? 0, backoff);
    evType = 'cooldown';
  } else if (failures >= 3) {
    cooldownUntil = now + 60_000;
    evType = 'cooldown';
  }
  const history: ModelRecoveryEvent[] = [
    ...prev.recoveryHistory,
    {
      timestamp: new Date(now).toISOString(),
      event: evType,
      detail: `${status ? `HTTP ${status}: ` : ''}${message.slice(0, 90)}`,
    },
  ].slice(-10);

  modelHealthMap.set(modelId, {
    lastOkAt: prev.lastOkAt,
    lastToolCallOkAt: prev.lastToolCallOkAt,
    lastErrorAt: now,
    lastErrorMsg: message.slice(0, 200),
    consecutiveFailures: failures,
    successCount: prev.successCount,
    failureCount: prev.failureCount + 1,
    avgLatencyMs: prev.avgLatencyMs,
    lastLatencyMs: prev.lastLatencyMs,
    cooldownUntil,
    quotaExhaustedUntil,
    quotaReason,
    retiredUntil,
    recoveryHistory: history,
  });
  saveModelState();
}

function getCapabilitySpec(modelId: string): ModelCapabilitySpec | undefined {
  return MODEL_CAPABILITIES.find((m) => m.id === modelId);
}

function getBackendAvailability() {
  const openrouterKey = process.env.OPENROUTER_API_KEY?.trim() ?? '';
  const compatUrl = process.env.OPENAI_COMPAT_BASE_URL?.trim() ?? '';
  const compatModel = process.env.OPENAI_COMPAT_MODEL?.trim() ?? '';
  return {
    google: Boolean(process.env.GEMINI_API_KEY?.trim()),
    openrouter: Boolean(openrouterKey),
    openaiCompat: Boolean(compatUrl),
    openaiCompatModel: compatModel || undefined,
  };
}

type ModelIdentityClass =
  | 'target_gpt63_astra'
  | 'earlier_astra_variant'
  | 'prism_other'
  | 'third_party_api'
  | 'local_model'
  | 'emulated_interface';

function classifyModelIdentity(modelId: string): {
  kind: ModelIdentityClass;
  label: string;
  isOpenAiOrPrismTarget: boolean;
} {
  const lower = modelId.trim().toLowerCase();
  if (lower === 'gpt-6.3-astra' || lower.startsWith('gpt-6.3-astra-') || lower === 'openai/gpt-6.3-astra') {
    return { kind: 'target_gpt63_astra', label: 'GPT-6.3 Astra (exact target)', isOpenAiOrPrismTarget: true };
  }
  if (lower === 'prism-astra' || lower.startsWith('prism-astra:') || lower === 'gpt-6-astra' || lower === 'gpt-6.2-astra' || lower.includes('astra')) {
    return { kind: 'earlier_astra_variant', label: 'Earlier Astra variant / Prism alias', isOpenAiOrPrismTarget: true };
  }
  if (lower.startsWith('prism-') || lower === 'gpt-5.6-sol' || lower === 'gpt-5.6-terra') {
    return { kind: 'prism_other', label: 'Other Prism model', isOpenAiOrPrismTarget: true };
  }
  if (lower === 'local-openai-compat') {
    return { kind: 'local_model', label: 'Local / OpenAI-compatible model', isOpenAiOrPrismTarget: false };
  }
  if (lower.includes('/') || lower.startsWith('gemini-') || lower.startsWith('antigravity-') || lower.startsWith('deep-research-')) {
    return { kind: 'third_party_api', label: 'Third-party API model', isOpenAiOrPrismTarget: false };
  }
  return { kind: 'emulated_interface', label: 'Emulated / custom interface ID', isOpenAiOrPrismTarget: false };
}

function getModelProvider(modelId: string): 'google' | 'openrouter' | 'openai_compat' {
  if (modelId === 'local-openai-compat') return 'openai_compat';
  if (modelId.includes('/')) return 'openrouter';
  return 'google';
}

function isModelAvailable(modelId: string): boolean {
  const avail = getBackendAvailability();
  const provider = getModelProvider(modelId);
  if (provider === 'google') return avail.google;
  if (provider === 'openrouter') return avail.openrouter;
  return avail.openaiCompat;
}

function mapSlugToStrength(slug: string): string {
  if (slug === 'coder') return 'coding';
  if (slug === 'reviewer') return 'review';
  if (slug === 'researcher') return 'research';
  if (slug === 'writer') return 'writing';
  return 'orchestrator';
}

function isVerificationExpired(entry: ModelVerificationEntry, now = Date.now()): boolean {
  const exp = Date.parse(entry.expiresAt);
  if (!Number.isNaN(exp)) return now > exp;
  return now - Date.parse(entry.verifiedAt) > VERIFICATION_PASS_TTL_MS;
}

function scoreModelForRole(spec: ModelCapabilitySpec, roleSlug: string): number {
  const strength = mapSlugToStrength(roleSlug);
  const w = ROLE_WEIGHTS[strength] ?? ROLE_WEIGHTS.orchestrator;
  let score =
    spec.scores.reasoning * w.reasoning +
    spec.scores.coding * w.coding +
    spec.scores.research * w.research +
    spec.scores.writing * w.writing +
    spec.scores.speed * w.speed;
  const health = modelHealthMap.get(spec.id);
  const verified = verificationStore.get(spec.id);
  if (verified && !isVerificationExpired(verified)) {
    if (verified.checks.inference === 'passed') score += 0.6;
    if (verified.checks.structuredToolCall === 'passed') score += 0.6;
    if (verified.checks.multiRoundToolCall === 'passed') score += 0.5;
    if (verified.checks.inference === 'failed') score -= 4.0;
    if (verified.checks.structuredToolCall === 'failed') score -= 1.5;
    // Favor actually measured lower latency for speed-weighted roles
    const lat = verified.latencyBreakdown.inferenceMs ?? verified.latencyMs;
    if (typeof lat === 'number' && (strength === 'research' || strength === 'writing')) {
      if (lat < 5000) score += 0.8;
      else if (lat > 15_000) score -= 0.7;
    }
  }
  if (health) {
    const total = health.successCount + health.failureCount;
    if (total >= 2) {
      const rate = health.successCount / total;
      score += (rate - 0.5) * 1.2;
    }
    if (health.consecutiveFailures > 0) {
      score -= Math.min(2.5, health.consecutiveFailures * 0.6);
    }
  }
  if (spec.id === 'openrouter/free') {
    score -= 1.0; // keep meta-router as final OpenRouter fallback
  }
  return score;
}

class ProviderUnavailableError extends Error {
  status = 429;
  retryAfterMs?: number;
  waitUntil?: string;
  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'ProviderUnavailableError';
    this.retryAfterMs = retryAfterMs;
    if (typeof retryAfterMs === 'number' && retryAfterMs > 0) {
      this.waitUntil = new Date(Date.now() + retryAfterMs).toISOString();
    }
  }
}

function getActiveModelCooldownMs(modelId: string, now = Date.now()): number {
  const health = modelHealthMap.get(modelId);
  if (!health) return 0;
  const until = Math.max(health.cooldownUntil || 0, health.quotaExhaustedUntil || 0, health.retiredUntil || 0);
  return until > now ? until - now : 0;
}

function buildModelCandidates(
  roleSlug: string,
  primaryModelId: string,
  autoRouteEnabled: boolean,
  freeOnlyRouting: boolean,
  opts?: { requireTools?: boolean; requireMultimodal?: boolean; prompt?: string; fileCount?: number; subAgentCount?: number; bundledBytes?: number; attachmentCount?: number },
): string[] {
  const now = Date.now();
  const candidates: string[] = [];
  const isPaidBlocked = (id: string) =>
    freeOnlyRouting &&
    ((id.startsWith('gemini-4-') && id !== 'gemini-4-hydrogen') ||
      id.startsWith('antigravity-') ||
      id.startsWith('deep-research-'));

  const isHealthyAndCapable = (id: string, isExplicitPrimary: boolean): boolean => {
    if (isPaidBlocked(id) || !isModelAvailable(id)) return false;
    const health = modelHealthMap.get(id);
    if (health) {
      const blockedUntil = Math.max(health.retiredUntil || 0, health.cooldownUntil || 0, health.quotaExhaustedUntil || 0);
      // Respect active cooldowns & quota exhaustion even for the primary model when auto-routing is enabled,
      // or whenever a daily quota ceiling has been recorded.
      if (blockedUntil > now) {
        const isDailyQuota = (health.quotaExhaustedUntil ?? 0) > now;
        if (!isExplicitPrimary || autoRouteEnabled || isDailyQuota) {
          return false;
        }
      }
    }
    const spec = getCapabilitySpec(id);
    if (spec && !isExplicitPrimary) {
      const verified = verificationStore.get(id);
      const fresh = verified && !isVerificationExpired(verified, now);
      if (opts?.requireTools) {
        if (!spec.supportsTools) return false;
        if (fresh && verified.checks.structuredToolCall === 'failed') return false;
      }
      if (opts?.requireMultimodal && !spec.supportsMultimodal) return false;
    }
    return true;
  };

  if (roleSlug === 'shadow-swarm' && typeof opts?.prompt === 'string') {
    const complexity = assessTaskComplexity({
      prompt: opts.prompt,
      fileCount: opts.fileCount,
      subAgentCount: opts.subAgentCount,
      bundledBytes: opts.bundledBytes,
      attachmentCount: opts.attachmentCount,
    });
    const rankedFallbackIds = autoRouteEnabled
      ? MODEL_CAPABILITIES.filter((spec) => isHealthyAndCapable(spec.id, false))
          .map((spec) => ({ id: spec.id, score: scoreModelForRole(spec, roleSlug) }))
          .sort((a, b) => b.score - a.score)
          .map((item) => item.id)
      : [];
    const prioritized = buildOrchestrationPriorityList({
      requestedId: primaryModelId,
      complexity,
      autoRouteEnabled,
      freeOnlyRouting,
      isHealthyFn: isHealthyAndCapable,
      rankedFallbackIds,
    });
    candidates.push(...prioritized);
  } else {
    if (primaryModelId && isHealthyAndCapable(primaryModelId, true)) {
      candidates.push(primaryModelId);
    }

    if (autoRouteEnabled) {
      const ranked = MODEL_CAPABILITIES.filter(
        (spec) => spec.id !== primaryModelId && isHealthyAndCapable(spec.id, false),
      )
        .map((spec) => ({ id: spec.id, score: scoreModelForRole(spec, roleSlug) }))
        .sort((a, b) => b.score - a.score);
      for (const item of ranked) {
        if (!candidates.includes(item.id)) candidates.push(item.id);
      }
    }
  }

  if (candidates.length === 0) {
    const fallback = isPaidBlocked(primaryModelId) ? DEFAULT_MODEL_NAME : primaryModelId || DEFAULT_MODEL_NAME;
    candidates.push(fallback);
  }
  return candidates;
}

function isImmediateFailoverError(err: unknown): boolean {
  const status = (err as { status?: number; code?: number })?.status ?? (err as { code?: number })?.code;
  if (status === 402 || status === 404) return true;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (classifyQuotaFailure(status, msg, parseRetryDelayFromError(err)) === 'daily_quota') {
    return true;
  }
  return /\b(402|404)\b|no endpoints found|model not found|insufficient credits|payment required/i.test(msg);
}

function isRateLimitOrQuotaError(err: unknown): boolean {
  if (err instanceof ProviderUnavailableError) return true;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const status = (err as { status?: number; code?: number })?.status ?? (err as { code?: number })?.code;
  if (status === 429) return true;
  return /429|rate.?limit|quota|resource_exhausted|too many requests|tokens?.{0,14}(limit|exhausted|exceeded)|overloaded|temporarily unavailable/i.test(
    msg,
  );
}

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const trimmed = headerVal.trim();
  const secs = Number(trimmed);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.round(secs * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

function parseRetryDelayFromMessage(message: string): number | undefined {
  if (!message) return undefined;
  // Matches Google messages like "Please retry in 20h41m44s" or "retry in 42s" or "1m30s"
  const hmsMatch = message.match(/retry\s+in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (hmsMatch && (hmsMatch[1] || hmsMatch[2] || hmsMatch[3])) {
    const hours = Number(hmsMatch[1] ?? 0);
    const mins = Number(hmsMatch[2] ?? 0);
    const secs = Number(hmsMatch[3] ?? 0);
    const totalMs = Math.round(((hours * 3600) + (mins * 60) + secs) * 1000);
    if (totalMs > 0) return totalMs;
  }
  const jsonDelay = message.match(/retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)s/i);
  if (jsonDelay?.[1]) {
    return Math.round(Number(jsonDelay[1]) * 1000);
  }
  return undefined;
}

function parseRetryDelayFromError(err: unknown): number | undefined {
  const explicit = (err as { retryAfterMs?: number } | null)?.retryAfterMs;
  if (typeof explicit === 'number' && explicit > 0) return explicit;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return parseRetryDelayFromMessage(msg);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractTextFromPendingInput(pendingInput: unknown): string {
  if (typeof pendingInput === 'string') return pendingInput;
  if (Array.isArray(pendingInput)) {
    const parts: string[] = [];
    for (const item of pendingInput) {
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        if (typeof obj.text === 'string') parts.push(obj.text);
        else if (typeof obj.content === 'string') parts.push(obj.content);
        else if (obj.type === 'function_result' && obj.result !== undefined) {
          parts.push(`Tool result (${String(obj.name ?? 'tool')}): ${JSON.stringify(obj.result).slice(0, 8000)}`);
        }
      }
    }
    return parts.join('\n\n') || 'Continue based on the previous steps.';
  }
  return String(pendingInput ?? '');
}

type OpenAiToolCall = CompatToolCall;

type OpenAiCompatMessage = CompatChatMessage;

function toOpenAiFunctionTools(tools?: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  if (!Array.isArray(tools)) return [];
  const converted: Array<Record<string, unknown>> = [];
  for (const t of tools) {
    if (t?.type === 'function' && typeof t.name === 'string' && t.name.trim()) {
      converted.push({
        type: 'function',
        function: {
          name: t.name.trim(),
          description: typeof t.description === 'string' ? t.description : '',
          parameters:
            t.parameters && typeof t.parameters === 'object'
              ? t.parameters
              : { type: 'object', properties: {} },
        },
      });
    }
  }
  return converted;
}

function safeParseToolArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw || typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

interface NormalizedInteractionResult {
  id?: string;
  output_text?: string;
  steps?: Array<Record<string, unknown>>;
  usage?: {
    total_input_tokens?: number;
    total_output_tokens?: number;
    total_thought_tokens?: number;
    total_tokens?: number;
  };
  modelUsed: string;
  fallbackReason?: string;
  openAiAssistantMsg?: OpenAiCompatMessage;
  thoughtSignatures?: ThoughtSignatureRecord[];
  metrics?: {
    startedAt: string;
    completedAt: string;
    firstTokenMs: number | null;
    completionMs: number;
    retries: number;
    backoffMs: number;
    thinkingTokens: number;
    timeoutMs: number;
    timedOut: boolean;
  };
}

// consumeGeminiInteractionStream imported from ./src/utils/geminiStream.ts

async function callOpenAiCompatChat(params: {
  provider: 'openrouter' | 'openai_compat';
  modelId: string;
  systemInstruction: string;
  userText: string;
  messages?: OpenAiCompatMessage[];
  tools?: Array<Record<string, unknown>>;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}): Promise<NormalizedInteractionResult> {
  const { provider, modelId, systemInstruction, userText, messages, tools, maxTokens, temperature, timeoutMs } = params;
  const effectiveTimeoutMs = getModelTimeoutMs(modelId, timeoutMs);
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const isOpenRouter = provider === 'openrouter';
  const baseUrl = isOpenRouter
    ? 'https://openrouter.ai/api/v1'
    : (process.env.OPENAI_COMPAT_BASE_URL?.trim() ?? '').replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error(`${provider} endpoint is not configured on the server.`);
  }
  const apiKey = isOpenRouter
    ? process.env.OPENROUTER_API_KEY?.trim() ?? ''
    : process.env.OPENAI_COMPAT_API_KEY?.trim() ?? '';
  const resolvedModel = isOpenRouter
    ? modelId
    : process.env.OPENAI_COMPAT_MODEL?.trim() || 'default';

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const rawMsgList: OpenAiCompatMessage[] =
    messages && messages.length > 0
      ? messages
      : [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: userText },
        ];
  // Strip Gemini thought signatures and developer-role signature carriers for all non-Gemini endpoints
  const msgList = stripThoughtSignaturesFromMessages(rawMsgList, provider);

  const body: Record<string, unknown> = stripSignatureFieldsDeep({
    model: resolvedModel,
    messages: msgList,
  });
  const openAiTools = toOpenAiFunctionTools(tools);
  if (openAiTools.length > 0) {
    body.tools = openAiTools;
    body.tool_choice = 'auto';
  }
  if (maxTokens) body.max_tokens = Math.min(maxTokens, 16384);
  if (typeof temperature === 'number') body.temperature = temperature;

  let response: globalThis.Response;
  try {
    response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(effectiveTimeoutMs),
    });
  } catch (err) {
    if (isTimeoutError(err)) {
      throw new ModelTimeoutError(modelId, effectiveTimeoutMs);
    }
    throw err;
  }
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    const err = new Error(`${provider} HTTP ${response.status}: ${errText.slice(0, 220)}`);
    const meta = err as { status?: number; retryAfterMs?: number };
    meta.status = response.status;
    if (response.status === 429) {
      meta.retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
    }
    throw err;
  }
  const data = (await response.json()) as {
    id?: string;
    choices?: Array<{
      message?: {
        content?: string | null;
        tool_calls?: OpenAiToolCall[];
      };
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
      completion_tokens_details?: { reasoning_tokens?: number };
    };
  };
  const completedAt = new Date().toISOString();
  const completionMs = Date.now() - t0;
  const msg = data.choices?.[0]?.message;
  const outputText = typeof msg?.content === 'string' ? msg.content : '';
  const rawToolCalls = Array.isArray(msg?.tool_calls) ? msg!.tool_calls! : [];
  const normalizedSteps: Array<Record<string, unknown>> = [];
  for (const tc of rawToolCalls) {
    if (tc?.type === 'function' && tc.function?.name) {
      normalizedSteps.push({
        type: 'function_call',
        id: tc.id || `oai-call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: tc.function.name,
        arguments: safeParseToolArgs(tc.function.arguments),
      });
    }
  }
  if (outputText) {
    normalizedSteps.push({ type: 'model_output', text: outputText });
  }
  const openAiAssistantMsg: OpenAiCompatMessage | undefined =
    rawToolCalls.length > 0
      ? { role: 'assistant', content: outputText || null, tool_calls: rawToolCalls }
      : outputText
        ? { role: 'assistant', content: outputText }
        : undefined;
  const thinkingTokens = Number(data.usage?.completion_tokens_details?.reasoning_tokens ?? 0);

  return {
    id: undefined,
    output_text: outputText,
    steps: normalizedSteps,
    usage: data.usage
      ? {
          total_input_tokens: Number(data.usage.prompt_tokens ?? 0),
          total_output_tokens: Number(data.usage.completion_tokens ?? 0),
          total_thought_tokens: thinkingTokens,
          total_tokens: Number(data.usage.total_tokens ?? 0),
        }
      : undefined,
    modelUsed: modelId,
    openAiAssistantMsg,
    metrics: {
      startedAt,
      completedAt,
      firstTokenMs: null,
      completionMs,
      retries: 0,
      backoffMs: 0,
      thinkingTokens,
      timeoutMs: effectiveTimeoutMs,
      timedOut: false,
    },
  };
}

async function callModelWithBackoffAndFallback(params: {
  ai: GoogleGenAI;
  candidates: string[];
  basePayload: Record<string, unknown>;
  engineMode: 'model' | 'agent';
  rawThinking: string;
  systemInstruction: string;
  pendingInput: unknown;
  priorOutput?: string;
  openAiMessages?: OpenAiCompatMessage[];
  geminiHistory?: Array<Record<string, unknown>>;
  needsStatelessGeminiRebuild?: boolean;
  timeoutOverrideMs?: number;
  tools?: Array<Record<string, unknown>>;
  persona?: PersonaInput;
  res: Response;
  round: number;
  label: string;
  isClientClosed: () => boolean;
  onDebugRawRound?: (data: {
    round: number;
    candidateId: string;
    payload: Record<string, unknown>;
    rawEvents: Array<Record<string, unknown>>;
  }) => void;
}): Promise<NormalizedInteractionResult> {
  const {
    ai,
    candidates,
    basePayload,
    engineMode,
    rawThinking,
    systemInstruction,
    pendingInput,
    priorOutput,
    openAiMessages,
    geminiHistory,
    needsStatelessGeminiRebuild,
    timeoutOverrideMs,
    tools,
    persona,
    res,
    round,
    label,
    isClientClosed,
    onDebugRawRound,
  } = params;

  let lastError: unknown;
  let lastFailReason: string | undefined;
  const maxRetriesPerModel = 2;
  const now = Date.now();
  let minCooldownRemainingMs: number | undefined;
  let totalRetries = 0;
  let totalBackoffMs = 0;

  for (let i = 0; i < candidates.length; i++) {
    const candidateId = candidates[i];
    const provider = getModelProvider(candidateId);
    const timeoutMs = getModelTimeoutMs(candidateId, timeoutOverrideMs);
    const isFallback = i > 0;

    // Respect active cooldown / daily quota exhaustion without hammering the provider
    const cooldownLeft = getActiveModelCooldownMs(candidateId, now);
    if (cooldownLeft > 0) {
      if (minCooldownRemainingMs === undefined || cooldownLeft < minCooldownRemainingMs) {
        minCooldownRemainingMs = cooldownLeft;
      }
      lastFailReason = `active cooldown (${Math.ceil(cooldownLeft / 1000)}s remaining)`;
      continue;
    }

    if (isFallback) {
      sendSse(res, 'step', {
        id: `route-fb-${Date.now()}-${i}`,
        type: 'mcp_route',
        title: `Auto-fallback to ${candidateId}`,
        summary: `${label}: switched from ${candidates[i - 1]}${lastFailReason ? ` (${lastFailReason})` : ''}.`,
        timestamp: new Date().toISOString(),
        turn: round,
      });
    }

    for (let attempt = 0; attempt <= maxRetriesPerModel; attempt++) {
      if (isClientClosed()) throw new Error('Client disconnected.');
      if (attempt > 0) totalRetries += 1;
      try {
        if (provider === 'google') {
          const payload: Record<string, unknown> = { ...basePayload };
          if (engineMode === 'agent') {
            payload.agent = candidateId;
          } else {
            payload.model = candidateId;
            const resolvedThinking = resolveThinkingLevel(candidateId, rawThinking);
            const genConfig: Record<string, unknown> = {};
            if (resolvedThinking) genConfig.thinking_level = resolvedThinking;
            if (persona?.maxOutputTokens) genConfig.max_output_tokens = persona.maxOutputTokens;
            if (typeof persona?.temperature === 'number' && supportsSamplingParams(candidateId)) {
              genConfig.temperature = persona.temperature;
            }
            if (Object.keys(genConfig).length > 0) {
              payload.generation_config = genConfig;
            } else {
              delete payload.generation_config;
            }
          }

          // When returning to Gemini after a non-Gemini answer, rebuild history statelessly
          // (no stale previous_interaction_id) while preserving valid Gemini thought signatures.
          if (needsStatelessGeminiRebuild && engineMode === 'model') {
            delete payload.previous_interaction_id;
            payload.system_instruction = systemInstruction;
            if (Array.isArray(geminiHistory) && geminiHistory.length > 0) {
              payload.input = buildStatelessGeminiInput(geminiHistory, pendingInput);
            }
          } else if (isFallback && payload.previous_interaction_id) {
            delete payload.previous_interaction_id;
            if (!payload.system_instruction && engineMode === 'model') {
              payload.system_instruction = systemInstruction;
            }
            if (Array.isArray(geminiHistory) && geminiHistory.length > 0) {
              payload.input = buildStatelessGeminiInput(geminiHistory, pendingInput);
            } else if (Array.isArray(pendingInput)) {
              const ctxSummary = priorOutput
                ? `Prior assistant progress:\n${priorOutput.slice(-3000)}\n\n`
                : '';
              payload.input = `${ctxSummary}Latest tool execution results:\n${extractTextFromPendingInput(pendingInput)}`;
            }
          }

          let result: Omit<NormalizedInteractionResult, 'modelUsed'>;
          let startedAt = new Date().toISOString();
          let completedAt = startedAt;
          let firstTokenMs: number | null = null;
          let completionMs = 0;
          let thinkingTokens = 0;

          if (engineMode === 'model') {
            const rawEvents: Array<Record<string, unknown>> = [];
            const idleTimeoutMs = getModelIdleTimeoutMs(candidateId);
            const streamed = await consumeGeminiInteractionStream({
              ai,
              payload,
              modelId: candidateId,
              timeoutMs,
              idleTimeoutMs,
              isClientClosed,
              onRawEvent: onDebugRawRound ? (ev) => rawEvents.push(ev) : undefined,
            });
            onDebugRawRound?.({
              round,
              candidateId,
              payload,
              rawEvents,
            });
            result = streamed.interaction;
            startedAt = streamed.startedAt;
            completedAt = streamed.completedAt;
            firstTokenMs = streamed.firstTokenMs;
            completionMs = streamed.completionMs;
            thinkingTokens = streamed.thinkingTokens;
          } else {
            const tCall = Date.now();
            const controller = new AbortController();
            let timedOut = false;
            const timer = setTimeout(() => {
              timedOut = true;
              controller.abort(new ModelTimeoutError(candidateId, timeoutMs));
            }, timeoutMs);
            try {
              result = (await ai.interactions.create(
                payload as Parameters<typeof ai.interactions.create>[0],
                { timeout_ms: timeoutMs, fetch_options: { signal: controller.signal } },
              )) as unknown as Omit<NormalizedInteractionResult, 'modelUsed'>;
              completedAt = new Date().toISOString();
              completionMs = Date.now() - tCall;
              thinkingTokens = Number(result.usage?.total_thought_tokens ?? 0);
            } catch (err) {
              if (timedOut || isTimeoutError(err)) throw new ModelTimeoutError(candidateId, timeoutMs);
              throw err;
            } finally {
              clearTimeout(timer);
            }
          }

          const resultSteps = Array.isArray(result.steps) ? result.steps : [];
          const usedTool = resultSteps.some((s) => s?.type === 'function_call');
          const thoughtSignatures = extractGeminiThoughtSignatures(resultSteps, round, result.id);
          const cleanAssistantText = extractModelOutputText(resultSteps) || result.output_text || '';
          recordModelSuccess(candidateId, completionMs, usedTool);
          return {
            ...result,
            modelUsed: candidateId,
            fallbackReason: isFallback ? lastFailReason : undefined,
            thoughtSignatures: thoughtSignatures.length > 0 ? thoughtSignatures : undefined,
            openAiAssistantMsg: buildSanitizedAssistantMsgFromSteps(resultSteps, cleanAssistantText),
            metrics: {
              startedAt,
              completedAt,
              firstTokenMs,
              completionMs,
              retries: totalRetries,
              backoffMs: totalBackoffMs,
              thinkingTokens,
              timeoutMs,
              timedOut: false,
            },
          };
        }

        const sanitizedMessages = openAiMessages
          ? stripThoughtSignaturesFromMessages(openAiMessages, provider)
          : undefined;
        const result = await callOpenAiCompatChat({
          provider,
          modelId: candidateId,
          systemInstruction,
          userText: extractTextFromPendingInput(pendingInput),
          messages: sanitizedMessages,
          tools,
          maxTokens: persona?.maxOutputTokens,
          temperature: persona?.temperature,
          timeoutMs,
        });
        const usedTool = Array.isArray(result.steps) && result.steps.some((s) => s?.type === 'function_call');
        recordModelSuccess(candidateId, result.metrics?.completionMs ?? 0, usedTool);
        return {
          ...result,
          thoughtSignatures: undefined,
          fallbackReason: isFallback ? lastFailReason : undefined,
          metrics: result.metrics
            ? {
                ...result.metrics,
                retries: totalRetries,
                backoffMs: totalBackoffMs,
              }
            : undefined,
        };
      } catch (err) {
        lastError = err;
        const status = (err as { status?: number; code?: number })?.status ?? (err as { code?: number })?.code;
        const retryAfterMs = parseRetryDelayFromError(err);
        const msg = err instanceof Error ? err.message : String(err ?? 'Unknown error');
        recordModelFailure(candidateId, status, msg, retryAfterMs);
        lastFailReason = isTimeoutError(err)
          ? `Timeout (${Math.round(timeoutMs / 1000)}s)`
          : status
            ? `HTTP ${status}`
            : msg.slice(0, 90);
        if (typeof retryAfterMs === 'number' && retryAfterMs > 0) {
          if (minCooldownRemainingMs === undefined || retryAfterMs < minCooldownRemainingMs) {
            minCooldownRemainingMs = retryAfterMs;
          }
        }

        // Never blindly retry a timed-out call; let caller persist/recover without repeating writes
        if (isTimeoutError(err)) {
          const kindLabel = err instanceof ModelTimeoutError ? err.timeoutKind : 'total';
          const limitMs = err instanceof ModelTimeoutError ? err.timeoutMs : timeoutMs;
          sendSse(res, 'status', {
            phase: `${candidateId} hit ${kindLabel} timeout after ${Math.round(limitMs / 1000)}s; stopping attempt cleanly.`,
            round,
          });
          break;
        }
        if (isImmediateFailoverError(err)) {
          sendSse(res, 'status', {
            phase: `${candidateId} quota reached or unavailable; switching model...`,
            round,
          });
          break;
        }
        const retryable = isRateLimitOrQuotaError(err);
        if (!retryable) break;
        if (typeof retryAfterMs === 'number' && retryAfterMs > 15_000) {
          sendSse(res, 'status', {
            phase: `Rate limit on ${candidateId} (Retry-After ${Math.round(retryAfterMs / 1000)}s); failing over...`,
            round,
          });
          break;
        }
        if (attempt < maxRetriesPerModel) {
          const baseDelayMs = 2000 * Math.pow(2, attempt);
          const delayMs =
            typeof retryAfterMs === 'number'
              ? Math.min(15_000, Math.max(1000, retryAfterMs))
              : baseDelayMs;
          totalBackoffMs += delayMs;
          sendSse(res, 'status', {
            phase: `Rate limit on ${candidateId}; retrying in ${Math.round(delayMs / 1000)}s...`,
            round,
          });
          await sleep(delayMs);
          continue;
        }
        break;
      }
    }
  }

  if (minCooldownRemainingMs !== undefined && (!lastError || isRateLimitOrQuotaError(lastError))) {
    const secs = Math.ceil(minCooldownRemainingMs / 1000);
    throw new ProviderUnavailableError(
      `All eligible free providers are temporarily cooling down or out of quota. Retry in ${secs}s or configure another free provider (e.g. OpenRouter).`,
      minCooldownRemainingMs,
    );
  }
  throw lastError instanceof Error ? lastError : new Error('All routed models failed.');
}

function describeTemperatureIntent(temp: number): string {
  if (temp <= 0.25) {
    return 'Style bias: strictly deterministic, minimal variance, exact and factual.';
  }
  if (temp <= 0.55) {
    return 'Style bias: balanced precision and clarity.';
  }
  if (temp <= 0.9) {
    return 'Style bias: exploratory and pragmatic, consider clear tradeoffs.';
  }
  return 'Style bias: creative and divergent while staying technically accurate.';
}

function matchRelevantSkills(prompt: string, skills: SkillInput[]): SkillInput[] {
  const lower = prompt.toLowerCase();
  return skills.filter((s) => {
    const triggers = Array.isArray(s.triggers) ? s.triggers : [];
    if (triggers.some((t) => t.trim() && lower.includes(t.trim().toLowerCase()))) {
      return true;
    }
    const nameTokens = s.name.toLowerCase().split(/\s+/).filter((w) => w.length >= 4);
    return nameTokens.some((w) => lower.includes(w));
  });
}

function routeMcpTools(
  prompt: string,
  opts: ToolRuntimeOptions,
  dynamicRouting: boolean,
): { routed: ToolRuntimeOptions; activeNames: string[]; skippedNames: string[] } {
  if (!dynamicRouting) {
    const activeNames: string[] = [];
    if (opts.googleSearch) activeNames.push('google_search');
    if (opts.urlContext) activeNames.push('url_context');
    if (opts.hackerNews) activeNames.push('hacker_news');
    if (opts.github) activeNames.push('github');
    if (opts.pdfExport) activeNames.push('pdf_export');
    for (const c of opts.customConnectors) activeNames.push(c.name);
    return { routed: opts, activeNames, skippedNames: [] };
  }

  const lower = prompt.toLowerCase();
  const hasUrl = /https?:\/\//i.test(prompt);
  const needsSearch =
    hasUrl ||
    /\b(search|web|latest|news|docs|documentation|version|release|library|package|npm|pypi|api|error|cve|benchmark|compare|lookup|current|2025|2026)\b/.test(lower);
  const needsHn = /\b(hacker\s*news|\bhn\b|show\s+hn|ask\s+hn|top\s+stories|startup\s+news|tech\s+news)\b/.test(lower);
  const needsGithub = /\b(github|repo|repository|pull\s+repo|import\s+repo|clone|[a-z0-9_.-]+\/[a-z0-9_.-]+)\b/i.test(prompt);
  const needsPdf = /\b(pdf|report|brief|whitepaper|compile|export\s+doc|document)\b/.test(lower);

  const routedCustom = opts.customConnectors.filter((c) => {
    const hay = `${c.name} ${c.description ?? ''} ${c.endpointUrl}`.toLowerCase();
    const tokens = hay.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
    return tokens.some((tok) => lower.includes(tok));
  });

  const routed: ToolRuntimeOptions = {
    googleSearch: opts.googleSearch && needsSearch,
    urlContext: opts.urlContext && (hasUrl || needsSearch),
    hackerNews: opts.hackerNews && needsHn,
    github: opts.github && needsGithub,
    pdfExport: opts.pdfExport && needsPdf,
    customConnectors: routedCustom,
  };

  const activeNames: string[] = [];
  const skippedNames: string[] = [];
  const track = (enabled: boolean, active: boolean, label: string) => {
    if (!enabled) return;
    if (active) activeNames.push(label);
    else skippedNames.push(label);
  };
  track(opts.googleSearch, routed.googleSearch, 'google_search');
  track(opts.urlContext, routed.urlContext, 'url_context');
  track(opts.hackerNews, routed.hackerNews, 'hacker_news');
  track(opts.github, routed.github, 'github');
  track(opts.pdfExport, routed.pdfExport, 'pdf_export');
  for (const c of opts.customConnectors) {
    track(true, routedCustom.includes(c), c.name);
  }
  return { routed, activeNames, skippedNames };
}

function buildBlindDiffSummary(
  beforeMap: Map<string, ProjectFileEntry>,
  afterMap: Map<string, ProjectFileEntry>,
): string {
  const paths = Array.from(new Set([...beforeMap.keys(), ...afterMap.keys()])).sort();
  const sections: string[] = [];
  for (const p of paths) {
    const prev = beforeMap.get(p);
    const next = afterMap.get(p);
    if (prev && next && prev.content === next.content) continue;
    if (!prev && next) {
      sections.push(`FILE ADDED: ${p}\n\`\`\`${next.language}\n${next.content.slice(0, 6000)}\n\`\`\``);
    } else if (prev && !next) {
      sections.push(`FILE DELETED: ${p}`);
    } else if (prev && next) {
      const oldLines = prev.content.split('\n');
      const newLines = next.content.split('\n');
      const out: string[] = [];
      const maxLen = Math.max(oldLines.length, newLines.length);
      for (let i = 0; i < Math.min(maxLen, 300); i++) {
        const a = oldLines[i];
        const b = newLines[i];
        if (a !== b) {
          if (a !== undefined) out.push(`- ${i + 1}: ${a}`);
          if (b !== undefined) out.push(`+ ${i + 1}: ${b}`);
        }
      }
      sections.push(`FILE MODIFIED: ${p}\n\`\`\`diff\n${out.slice(0, 220).join('\n')}\n\`\`\``);
    }
  }
  return sections.length > 0 ? sections.join('\n\n') : 'No file diffs detected.';
}

function capResearcherOutput(raw: string): { text: string; truncated: boolean } {
  let cleaned = raw.replace(/```[a-zA-Z0-9_-]*\n[\s\S]{800,}?```/g, '[omitted raw dump block]');
  let truncated = cleaned.length !== raw.length;
  if (cleaned.length > MAX_RESEARCHER_CHARS) {
    cleaned = `${cleaned.slice(0, MAX_RESEARCHER_CHARS).trimEnd()}\n\n[Truncated to stay under 1,500 tokens.]`;
    truncated = true;
  }
  return { text: cleaned, truncated };
}

function parseReviewerVerdict(text: string): 'approve' | 'reject' | 'unknown' {
  const firstLines = text.slice(0, 400).toUpperCase();
  if (/VERDICT\s*:\s*REJECT/.test(firstLines) || /VERDICT\s*:\s*CHANGES_REQUESTED/.test(firstLines)) {
    return 'reject';
  }
  if (/VERDICT\s*:\s*APPROVE/.test(firstLines)) {
    return 'approve';
  }
  return 'unknown';
}

function buildSystemInstruction(
  skills: SkillInput[],
  loadedSkillNames: Set<string>,
  customConnectors: CustomHttpConnectorInput[],
  subAgents: SubAgentInput[] = [],
  persona?: PersonaInput,
  modelId?: string,
): string {
  let instruction = BASE_SYSTEM_INSTRUCTION;

  if (persona) {
    instruction += `\n\n## Active Persona: ${persona.name}\n${persona.instructions}`;
    if (typeof persona.temperature === 'number' && modelId && !supportsSamplingParams(modelId)) {
      instruction += `\n${describeTemperatureIntent(persona.temperature)}`;
    }
  }

  if (subAgents.length > 0) {
    instruction += `\n\n## The Shadow 5 Roster
You are Shadow Swarm, the orchestrator of The Shadow 5. Delegate isolated subtasks using:
- delegate_subagent: Run one member in an isolated context (zero parent transcript leak).
- run_parallel_subagents: Run up to ${MAX_PARALLEL_SUBAGENTS} independent members concurrently.

Members:\n`;
    for (const sa of subAgents) {
      if (sa.slug === 'shadow-swarm') continue;
      const perms = sa.toolPermissions.length > 0 ? sa.toolPermissions.join(', ') : 'none';
      const modelNote = sa.modelId ? ` | model: ${sa.modelId}` : '';
      instruction += `- id: "${sa.slug}" | name: "${sa.name}" | tools: [${perms}]${modelNote}: ${sa.description}\n`;
    }
    instruction += `\nNever send Reviewer any Coder explanations or thought process. If Reviewer rejects a diff twice, stop retrying and escalate directly to the user.`;
  }

  if (skills.length > 0) {
    instruction += '\n\n## Skills Catalog (Progressive Disclosure)\nOnly metadata is preloaded. Call load_skill(name) to read full SKILL.md instructions for skills relevant to the task:\n';
    for (const skill of skills.slice(0, 20)) {
      const triggers = skill.triggers?.length ? ` | triggers: ${skill.triggers.join(', ')}` : '';
      const loadedMark = loadedSkillNames.has(skill.name.toLowerCase()) ? ' [LOADED]' : '';
      instruction += `- "${skill.name}"${loadedMark}: ${skill.description || 'Domain skill'}${triggers}\n`;
    }
    const preloaded = skills.filter((s) => loadedSkillNames.has(s.name.toLowerCase()));
    if (preloaded.length > 0) {
      instruction += '\n### Activated SKILL.md Instructions\n';
      for (const skill of preloaded.slice(0, 8)) {
        instruction += `\n#### ${skill.name}\n${skill.instructions.slice(0, 3000)}\n`;
      }
    }
  }

  if (customConnectors.length > 0) {
    instruction += '\n\n## Routed Custom MCPs\n';
    for (const conn of customConnectors.slice(0, 10)) {
      instruction += `- id: "${conn.id}" | name: "${conn.name}" | base URL: ${conn.endpointUrl}${conn.description ? ` | ${conn.description}` : ''}\n`;
    }
  }

  return instruction;
}

function buildSubAgentSystemInstruction(
  subAgent: SubAgentInput,
  skills: SkillInput[],
  customConnectors: CustomHttpConnectorInput[],
): string {
  const blindNotice =
    subAgent.slug === 'reviewer'
      ? `\nBLIND REVIEW PROTOCOL: You are intentionally isolated from the Coder's reasoning, thought process, and explanations. Evaluate only the actual code, diff, and task specification. Begin your response with "VERDICT: APPROVE" or "VERDICT: REJECT".`
      : '';
  const researcherNotice =
    subAgent.slug === 'researcher'
      ? `\nOUTPUT CAP PROTOCOL: Return a structured brief with headings "## Summary", "## Key Findings", "## Sources", "## Actionable Notes". Stay strictly under 1,500 tokens. Never return raw file dumps.`
      : '';

  let instruction = `You are "${subAgent.name}" (id: "${subAgent.slug}"), a member of The Shadow 5 working inside an isolated context delegated by Shadow Swarm.

Role summary: ${subAgent.description}

Role instructions:
${subAgent.instructions}${blindNotice}${researcherNotice}

Isolation rules:
- You only see the explicit task and sanitized context passed to you.
- Never fabricate MCP outputs, URLs, stories, or file contents.
- Return a concise, structured result directly answering your assigned subtask.`;

  if (skills.length > 0) {
    instruction += '\n\n## Activated Domain Skills\n';
    for (const skill of skills.slice(0, 6)) {
      instruction += `\n### ${skill.name}\n${skill.instructions.slice(0, 1800)}\n`;
    }
  }

  if (
    subAgent.toolPermissions.includes('custom_http') &&
    customConnectors.length > 0
  ) {
    instruction += '\n\n## Routed Custom MCPs\n';
    for (const conn of customConnectors.slice(0, 10)) {
      instruction += `- id: "${conn.id}" | name: "${conn.name}" | base URL: ${conn.endpointUrl}\n`;
    }
  }

  return instruction;
}

function buildToolDeclarations(
  opts: ToolRuntimeOptions,
  allowedPerms?: Set<SubAgentToolPermission>,
  subAgents: SubAgentInput[] = [],
): Array<Record<string, unknown>> {
  const can = (perm: SubAgentToolPermission) => !allowedPerms || allowedPerms.has(perm);
  const tools: Array<Record<string, unknown>> = [];

  if (opts.googleSearch && can('web_search')) {
    tools.push({ type: 'google_search' });
  }
  if (opts.urlContext && can('web_search')) {
    tools.push({ type: 'url_context' });
  }

  if (can('project_read')) {
    tools.push(
      {
        type: 'function',
        name: 'list_project_files',
        description: 'List all files currently in the user coding workspace with sizes and languages.',
        parameters: { type: 'object', properties: {} },
      },
      {
        type: 'function',
        name: 'read_project_file',
        description: 'Read the full text contents of a project file.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative path inside the workspace (e.g. app.js or index.html).' },
          },
          required: ['path'],
        },
      },
      {
        type: 'function',
        name: 'search_project_files',
        description: 'Search across all files in the coding workspace for a text snippet or identifier.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Case-insensitive search text.' },
          },
          required: ['query'],
        },
      },
      {
        type: 'function',
        name: 'verify_project_code',
        description:
          'Verify JS/JSON/HTML syntax and relative asset references across workspace files, and optionally run a .js/.mjs entry file in an isolated sandbox.',
        parameters: {
          type: 'object',
          properties: {
            entryPath: {
              type: 'string',
              description: 'Optional relative .js or .mjs file path to execute inside a short sandbox check.',
            },
          },
        },
      },
    );
  }

  if (can('project_write')) {
    tools.push(
      {
        type: 'function',
        name: 'write_project_file',
        description: 'Create or overwrite a code/text file inside the coding workspace. Immediately updates the editor and live preview.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative file path (e.g. index.html, styles.css, src/utils.ts).' },
            content: { type: 'string', description: 'Complete file contents to write.' },
          },
          required: ['path', 'content'],
        },
      },
      {
        type: 'function',
        name: 'delete_project_file',
        description: 'Delete a file from the coding workspace.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative file path to remove.' },
          },
          required: ['path'],
        },
      },
    );
  }

  if (opts.hackerNews && can('hacker_news')) {
    tools.push({
      type: 'function',
      name: 'fetch_hacker_news_top',
      description: 'Fetch live stories from the official Hacker News API.',
      parameters: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            enum: ['top', 'best', 'new', 'show', 'ask'],
            description: 'Feed category. Defaults to top.',
          },
          limit: {
            type: 'number',
            description: 'Number of stories (1 to 30). Defaults to 10.',
          },
        },
      },
    });
  }

  if (opts.github && can('github')) {
    tools.push({
      type: 'function',
      name: 'github_fetch_repo',
      description: 'Fetch public repository files from GitHub and import them into the coding workspace.',
      parameters: {
        type: 'object',
        properties: {
          owner: { type: 'string', description: 'GitHub org or username (e.g. facebook).' },
          repo: { type: 'string', description: 'Repository name (e.g. react).' },
          subdir: { type: 'string', description: 'Optional subdirectory path inside the repo.' },
          limit: { type: 'number', description: 'Maximum files to import (1 to 15).' },
        },
        required: ['owner', 'repo'],
      },
    });
  }

  if (opts.customConnectors.length > 0 && can('custom_http')) {
    tools.push({
      type: 'function',
      name: 'call_http_connector',
      description: 'Send a safe read-only GET request to one of the enabled custom HTTP JSON connectors.',
      parameters: {
        type: 'object',
        properties: {
          connector_id: {
            type: 'string',
            description: 'ID of the enabled custom connector.',
          },
          suffix: {
            type: 'string',
            description: 'Optional path/query suffix appended to the connector base URL.',
          },
        },
        required: ['connector_id'],
      },
    });
  }

  if (opts.pdfExport && can('pdf_export')) {
    tools.push({
      type: 'function',
      name: 'generate_pdf_report',
      description: 'Create and save a real formatted downloadable PDF report.',
      parameters: {
        type: 'object',
        properties: {
          filename: { type: 'string', description: 'Filename ending in .pdf.' },
          title: { type: 'string', description: 'Document title.' },
          subtitle: { type: 'string', description: 'Optional subtitle.' },
          sections: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                heading: { type: 'string' },
                meta: { type: 'string' },
                body: { type: 'string' },
                bullets: { type: 'array', items: { type: 'string' } },
                link: { type: 'string' },
              },
              required: ['heading', 'body'],
            },
          },
        },
        required: ['filename', 'title', 'sections'],
      },
    });
  }

  // Only Shadow Swarm orchestrator gets skill loader, state tracker, and delegation tools
  if (!allowedPerms) {
    tools.push(
      {
        type: 'function',
        name: 'load_skill',
        description: 'Load full SKILL.md instructions for an enabled skill on demand.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Exact skill name from the Skills Catalog.' },
          },
          required: ['name'],
        },
      },
      {
        type: 'function',
        name: 'update_swarm_state',
        description: 'Publish the current Shadow Swarm orchestration plan, active step, or status to the trace.',
        parameters: {
          type: 'object',
          properties: {
            phase: { type: 'string', description: 'Current orchestration phase.' },
            tasks: {
              type: 'array',
              items: { type: 'string' },
              description: 'Short ordered task steps.',
            },
            note: { type: 'string', description: 'Optional progress note.' },
          },
          required: ['phase'],
        },
      },
    );
  }

  const delegatable = subAgents.filter((sa) => sa.slug !== 'shadow-swarm');
  if (!allowedPerms && delegatable.length > 0) {
    const slugs = delegatable.map((sa) => sa.slug);
    tools.push(
      {
        type: 'function',
        name: 'delegate_subagent',
        description:
          'Delegate one focused subtask to a Shadow 5 member in an isolated context. For reviewer, pass only task criteria (server enforces blind review diff).',
        parameters: {
          type: 'object',
          properties: {
            subagent_id: {
              type: 'string',
              enum: slugs,
              description: 'Slug ID of The Shadow 5 member to invoke.',
            },
            task: {
              type: 'string',
              description: 'Clear, self-contained task specification.',
            },
            context: {
              type: 'string',
              description: 'Optional clean context slice. Stripped automatically for blind reviewer.',
            },
          },
          required: ['subagent_id', 'task'],
        },
      },
      {
        type: 'function',
        name: 'run_parallel_subagents',
        description: `Run up to ${MAX_PARALLEL_SUBAGENTS} independent Shadow 5 tasks concurrently in isolated contexts.`,
        parameters: {
          type: 'object',
          properties: {
            tasks: {
              type: 'array',
              description: `List of 1 to ${MAX_PARALLEL_SUBAGENTS} independent subtasks.`,
              items: {
                type: 'object',
                properties: {
                  subagent_id: { type: 'string', enum: slugs },
                  task: { type: 'string' },
                  context: { type: 'string' },
                },
                required: ['subagent_id', 'task'],
              },
            },
          },
          required: ['tasks'],
        },
      },
    );
  }

  return tools;
}

async function executeWorkspaceTool(params: {
  callName: string;
  args: Record<string, unknown>;
  fileMap: Map<string, ProjectFileEntry>;
  toolOpts: ToolRuntimeOptions;
  allowedPerms?: Set<SubAgentToolPermission>;
  res: Response;
  subAgentName?: string;
}): Promise<{
  output: Record<string, unknown>;
  modifiedFiles: string[];
  createdArtifacts: string[];
}> {
  const { callName, args, fileMap, toolOpts, allowedPerms, res, subAgentName } = params;
  const can = (perm: SubAgentToolPermission) => !allowedPerms || allowedPerms.has(perm);
  const modifiedFiles: string[] = [];
  const createdArtifacts: string[] = [];

  if (callName === 'list_project_files') {
    if (!can('project_read')) {
      return { output: { ok: false, error: 'Sub-agent lacks project_read permission.' }, modifiedFiles, createdArtifacts };
    }
    const list = Array.from(fileMap.values()).map((f) => ({
      path: f.path,
      language: f.language,
      bytes: Buffer.byteLength(f.content, 'utf8'),
    }));
    return { output: { ok: true, count: list.length, files: list }, modifiedFiles, createdArtifacts };
  }

  if (callName === 'read_project_file') {
    if (!can('project_read')) {
      return { output: { ok: false, error: 'Sub-agent lacks project_read permission.' }, modifiedFiles, createdArtifacts };
    }
    const p = sanitizeProjectPath(String(args.path ?? ''));
    const found = fileMap.get(p);
    if (!found) {
      return { output: { ok: false, error: `File "${p}" not found in workspace.` }, modifiedFiles, createdArtifacts };
    }
    return {
      output: { ok: true, path: found.path, language: found.language, content: found.content },
      modifiedFiles,
      createdArtifacts,
    };
  }

  if (callName === 'write_project_file') {
    if (!can('project_write')) {
      return { output: { ok: false, error: 'Sub-agent lacks project_write permission.' }, modifiedFiles, createdArtifacts };
    }
    const p = sanitizeProjectPath(String(args.path ?? ''));
    const content = String(args.content ?? '').slice(0, MAX_FILE_CHARS);
    const language = detectLanguage(p);
    const updatedAt = new Date().toISOString();
    fileMap.set(p, { path: p, content, language });
    modifiedFiles.push(p);
    sendSse(res, 'file_write', {
      path: p,
      content,
      language,
      updatedAt,
      source: 'agent',
      subAgentName,
    });
    return {
      output: {
        ok: true,
        path: p,
        bytes: Buffer.byteLength(content, 'utf8'),
        message: `Saved ${p}`,
      },
      modifiedFiles,
      createdArtifacts,
    };
  }

  if (callName === 'delete_project_file') {
    if (!can('project_write')) {
      return { output: { ok: false, error: 'Sub-agent lacks project_write permission.' }, modifiedFiles, createdArtifacts };
    }
    const p = sanitizeProjectPath(String(args.path ?? ''));
    const existed = fileMap.delete(p);
    if (existed) {
      modifiedFiles.push(p);
      sendSse(res, 'file_delete', { path: p, subAgentName });
    }
    return { output: { ok: existed, path: p }, modifiedFiles, createdArtifacts };
  }

  if (callName === 'search_project_files') {
    if (!can('project_read')) {
      return { output: { ok: false, error: 'Sub-agent lacks project_read permission.' }, modifiedFiles, createdArtifacts };
    }
    const q = String(args.query ?? '').toLowerCase();
    const matches: Array<{ path: string; line: number; text: string }> = [];
    if (q) {
      for (const file of fileMap.values()) {
        const lines = file.content.split('\n');
        for (let idx = 0; idx < lines.length; idx++) {
          const line = lines[idx] ?? '';
          if (line.toLowerCase().includes(q)) {
            matches.push({ path: file.path, line: idx + 1, text: line.trim().slice(0, 140) });
            if (matches.length >= 40) break;
          }
        }
        if (matches.length >= 40) break;
      }
    }
    return { output: { ok: true, count: matches.length, matches }, modifiedFiles, createdArtifacts };
  }

  if (callName === 'fetch_hacker_news_top') {
    if (!toolOpts.hackerNews || !can('hacker_news')) {
      return { output: { ok: false, error: 'Hacker News tool is not enabled for this agent.' }, modifiedFiles, createdArtifacts };
    }
    const category =
      typeof args.category === 'string' && args.category in ALLOWED_HN_FEEDS
        ? args.category
        : 'top';
    const limit = Number(args.limit) || 10;
    const stories = await fetchHackerNewsStories(category, limit);
    return {
      output: {
        ok: true,
        category,
        count: stories.length,
        fetchedAt: new Date().toISOString(),
        stories,
      },
      modifiedFiles,
      createdArtifacts,
    };
  }

  if (callName === 'github_fetch_repo') {
    if (!toolOpts.github || !can('github')) {
      return { output: { ok: false, error: 'GitHub import tool is not enabled for this agent.' }, modifiedFiles, createdArtifacts };
    }
    const owner = String(args.owner ?? '');
    const repo = String(args.repo ?? '');
    const subdir = typeof args.subdir === 'string' ? args.subdir : '';
    const limit = Number(args.limit) || 10;
    const ghResult = await fetchGitHubPublicRepo(owner, repo, subdir, limit);
    for (const f of ghResult.files) {
      fileMap.set(f.path, f);
      modifiedFiles.push(f.path);
      sendSse(res, 'file_write', {
        path: f.path,
        content: f.content,
        language: f.language,
        updatedAt: new Date().toISOString(),
        source: 'github',
        subAgentName,
      });
    }
    return {
      output: {
        ok: true,
        repo: ghResult.repo,
        description: ghResult.description,
        stars: ghResult.stars,
        importedFiles: ghResult.files.map((f) => f.path),
      },
      modifiedFiles,
      createdArtifacts,
    };
  }

  if (callName === 'call_http_connector') {
    if (!can('custom_http')) {
      return { output: { ok: false, error: 'Custom API tool is not enabled for this agent.' }, modifiedFiles, createdArtifacts };
    }
    const connId = String(args.connector_id ?? '');
    const conn = toolOpts.customConnectors.find((c) => c.id === connId);
    if (!conn) {
      throw new Error(`Connector "${connId}" is not enabled.`);
    }
    const suffix = typeof args.suffix === 'string' ? args.suffix : '';
    const joined = suffix
      ? `${conn.endpointUrl.replace(/\/+$/, '')}/${suffix.replace(/^\/+/, '')}`
      : conn.endpointUrl;
    const upstream = await safePublicFetch(joined, {
      headers: {
        Accept: 'application/json, text/plain;q=0.9',
        'User-Agent': 'IKECodespace/1.0',
      },
      timeoutMs: 8_000,
      maxBytes: 256 * 1024,
      maxRedirects: 3,
    });
    return {
      output: {
        ok: upstream.ok,
        status: upstream.status,
        connector: conn.name,
        dataPreview: upstream.body.slice(0, 4000),
      },
      modifiedFiles,
      createdArtifacts,
    };
  }

  if (callName === 'generate_pdf_report') {
    if (!toolOpts.pdfExport || !can('pdf_export')) {
      return { output: { ok: false, error: 'PDF export tool is not enabled for this agent.' }, modifiedFiles, createdArtifacts };
    }
    const filename = sanitizeFilename(String(args.filename ?? 'report.pdf'), '.pdf');
    const title = String(args.title ?? 'Generated Report').slice(0, 140);
    const subtitle =
      typeof args.subtitle === 'string' ? args.subtitle.slice(0, 200) : undefined;
    const rawSections = Array.isArray(args.sections) ? args.sections : [];
    const sections: PdfSectionInput[] = rawSections.slice(0, 60).map((s: unknown) => {
      const obj = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
      return {
        heading: String(obj.heading ?? 'Section'),
        body: String(obj.body ?? ''),
        meta: typeof obj.meta === 'string' ? obj.meta : undefined,
        link: typeof obj.link === 'string' ? obj.link : undefined,
        bullets: Array.isArray(obj.bullets)
          ? obj.bullets.slice(0, 12).map((b) => String(b))
          : undefined,
      };
    });
    if (sections.length === 0) {
      throw new Error('At least one section is required to build a PDF report.');
    }
    const pdfBuffer = await buildPdfBuffer({ title, subtitle, sections });
    const artifact = {
      id: `art-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      filename,
      title,
      subtitle,
      kind: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: pdfBuffer.length,
      createdAt: new Date().toISOString(),
      base64Data: pdfBuffer.toString('base64'),
      pdfSections: sections,
      subAgentName,
    };
    createdArtifacts.push(filename);
    sendSse(res, 'artifact', artifact);
    return {
      output: {
        ok: true,
        filename,
        sizeBytes: pdfBuffer.length,
        sectionsCount: sections.length,
      },
      modifiedFiles,
      createdArtifacts,
    };
  }

  if (callName === 'verify_project_code') {
    if (!can('project_read')) {
      return { output: { ok: false, error: 'Sub-agent lacks project_read permission.' }, modifiedFiles, createdArtifacts };
    }
    const issues: Array<{ path: string; kind: string; message: string }> = [];
    const checkedFiles: string[] = [];

    for (const file of fileMap.values()) {
      const lower = file.path.toLowerCase();
      if (lower.endsWith('.js') || lower.endsWith('.mjs')) {
        checkedFiles.push(file.path);
        try {
          new vm.Script(file.content, { filename: file.path });
        } catch (err) {
          issues.push({
            path: file.path,
            kind: 'syntax',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      } else if (lower.endsWith('.json')) {
        checkedFiles.push(file.path);
        try {
          JSON.parse(file.content);
        } catch (err) {
          issues.push({
            path: file.path,
            kind: 'json',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
        checkedFiles.push(file.path);
        const refMatches = file.content.matchAll(/(?:src|href)=["'](?:\.\/)?([^"'#:?]+)["']/gi);
        for (const m of refMatches) {
          const refPath = (m[1] || '').trim();
          if (!refPath || refPath.startsWith('http://') || refPath.startsWith('https://') || refPath.startsWith('data:')) {
            continue;
          }
          const exists =
            fileMap.has(refPath) ||
            Array.from(fileMap.keys()).some((k) => k === refPath || k.endsWith(`/${refPath}`));
          if (!exists) {
            issues.push({
              path: file.path,
              kind: 'missing_reference',
              message: `Referenced asset "${refPath}" not found in workspace.`,
            });
          }
        }
      }
    }

    let execution: { path: string; ok: boolean; logs: string[]; error?: string } | undefined;
    const rawEntry = typeof args.entryPath === 'string' ? args.entryPath.trim() : '';
    if (rawEntry) {
      const entryPath = sanitizeProjectPath(rawEntry);
      const entryFile = fileMap.get(entryPath);
      if (!entryFile) {
        issues.push({ path: entryPath, kind: 'missing_entry', message: `Entry file "${entryPath}" not found.` });
      } else if (!entryPath.toLowerCase().endsWith('.js') && !entryPath.toLowerCase().endsWith('.mjs')) {
        issues.push({ path: entryPath, kind: 'unsupported_entry', message: 'Only .js and .mjs entry files can run in sandbox.' });
      } else {
        const logs: string[] = [];
        const fmt = (vals: unknown[]) =>
          vals
            .map((v) => {
              if (typeof v === 'string') return v;
              try {
                return JSON.stringify(v);
              } catch {
                return String(v);
              }
            })
            .join(' ')
            .slice(0, 400);
        const sandboxConsole = {
          log: (...vals: unknown[]) => logs.push(fmt(vals)),
          info: (...vals: unknown[]) => logs.push(`info: ${fmt(vals)}`),
          warn: (...vals: unknown[]) => logs.push(`warn: ${fmt(vals)}`),
          error: (...vals: unknown[]) => logs.push(`error: ${fmt(vals)}`),
        };
        const sandboxContext = vm.createContext(
          {
            console: sandboxConsole,
            Math,
            JSON,
            Date,
            Array,
            Object,
            String,
            Number,
            Boolean,
            Map,
            Set,
            RegExp,
            Error,
            TypeError,
            RangeError,
            Promise,
          },
          { codeGeneration: { strings: false, wasm: false } },
        );
        try {
          const script = new vm.Script(entryFile.content, { filename: entryPath });
          script.runInContext(sandboxContext, { timeout: 500 });
          execution = { path: entryPath, ok: true, logs: logs.slice(0, 30) };
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          issues.push({ path: entryPath, kind: 'runtime', message: errMsg });
          execution = { path: entryPath, ok: false, logs: logs.slice(0, 30), error: errMsg };
        }
      }
    }

    return {
      output: {
        ok: issues.length === 0,
        checkedCount: checkedFiles.length,
        checkedFiles,
        issues,
        ...(execution ? { execution } : {}),
      },
      modifiedFiles,
      createdArtifacts,
    };
  }

  return {
    output: { ok: false, error: `Unknown tool: ${callName}` },
    modifiedFiles,
    createdArtifacts,
  };
}

async function runSubAgent(params: {
  ai: GoogleGenAI;
  subAgent: SubAgentInput;
  task: string;
  context?: string;
  workspaceModelId: string;
  rawThinking: string;
  autoRouteEnabled: boolean;
  freeOnlyRouting: boolean;
  skills: SkillInput[];
  toolOpts: ToolRuntimeOptions;
  fileMap: Map<string, ProjectFileEntry>;
  res: Response;
  isClientClosed: () => boolean;
  parentRound: number;
  timeoutOverrideMs?: number;
}): Promise<{
  ok: boolean;
  subAgentId: string;
  subAgentName: string;
  model: string;
  summary: string;
  modifiedFiles: string[];
  createdArtifacts: string[];
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  durationMs: number;
  error?: string;
}> {
  const {
    ai,
    subAgent,
    task,
    context,
    workspaceModelId,
    rawThinking,
    autoRouteEnabled,
    freeOnlyRouting,
    skills,
    toolOpts,
    fileMap,
    res,
    isClientClosed,
    parentRound,
    timeoutOverrideMs,
  } = params;

  const startedAt = Date.now();
  const instanceId = `${subAgent.slug}-${startedAt}-${Math.random().toString(36).slice(2, 6)}`;
  const modelId =
    subAgent.modelId && MODEL_ID_RE.test(subAgent.modelId)
      ? subAgent.modelId
      : workspaceModelId;
  const effectiveRawThinking =
    (subAgent.thinkingLevel && ALLOWED_THINKING_LEVELS.has(subAgent.thinkingLevel)
      ? subAgent.thinkingLevel
      : undefined) ??
    ROLE_DEFAULT_THINKING[subAgent.slug] ??
    rawThinking;
  const candidates = buildModelCandidates(
    subAgent.slug,
    modelId,
    autoRouteEnabled,
    freeOnlyRouting,
  );
  const resolvedThinking = resolveThinkingLevel(candidates[0] ?? modelId, effectiveRawThinking);
  const allowedPerms = new Set<SubAgentToolPermission>(subAgent.toolPermissions);
  const tools = buildToolDeclarations(toolOpts, allowedPerms);
  const systemInstruction = buildSubAgentSystemInstruction(
    subAgent,
    skills,
    toolOpts.customConnectors,
  );

  const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  const modifiedSet = new Set<string>();
  const artifactSet = new Set<string>();

  const isBlindReviewer = subAgent.slug === 'reviewer';
  const isResearcher = subAgent.slug === 'researcher';
  const isolatedLabel = isBlindReviewer
    ? 'Isolated context | Blind review active'
    : isResearcher
      ? 'Isolated context | Output capped <1,500 tokens'
      : 'Isolated context';

  sendSse(res, 'step', {
    id: `sa-start-${instanceId}`,
    type: 'subagent_start',
    title: `${subAgent.name} started`,
    summary: `${isolatedLabel} | ${task.slice(0, 140)}`,
    detail: isBlindReviewer
      ? `Task spec (blind review, coder process stripped):\n${task}\n\n${context ?? ''}`
      : context
        ? `Task:\n${task}\n\nContext:\n${context}`
        : task,
    timestamp: new Date().toISOString(),
    turn: parentRound,
    subAgentId: instanceId,
    subAgentName: subAgent.name,
    subAgentModel: modelId,
  });

  try {
    let subProviderState: ProviderTurnState = {
      interactionId: undefined,
      needsStatelessGeminiRebuild: false,
      geminiHistory: [],
    };
    let pendingInput: unknown = context ? `Task:\n${task}\n\nContext:\n${context}` : task;
    let combinedOutput = '';
    const subOpenAiMessages: OpenAiCompatMessage[] = [
      { role: 'system', content: systemInstruction },
      { role: 'user', content: extractTextFromPendingInput(pendingInput) },
    ];

    for (let round = 1; round <= MAX_SUBAGENT_ROUNDS; round++) {
      if (isClientClosed()) break;

      subProviderState = {
        ...subProviderState,
        geminiHistory: appendPendingInputToGeminiHistory(subProviderState.geminiHistory, pendingInput),
      };

      const payload: Record<string, unknown> = {
        model: modelId,
        input: pendingInput,
      };
      // Only send full system_instruction on fresh interaction or stateless Gemini rebuild
      if (!subProviderState.interactionId || subProviderState.needsStatelessGeminiRebuild) {
        payload.system_instruction = systemInstruction;
      }
      if (tools.length > 0) {
        payload.tools = tools;
      }
      if (resolvedThinking) {
        payload.generation_config = { thinking_level: resolvedThinking };
      }
      if (subProviderState.interactionId && !subProviderState.needsStatelessGeminiRebuild) {
        payload.previous_interaction_id = subProviderState.interactionId;
      }

      const interaction = await callModelWithBackoffAndFallback({
        ai,
        candidates,
        basePayload: payload,
        engineMode: 'model',
        rawThinking: effectiveRawThinking,
        systemInstruction,
        pendingInput,
        priorOutput: combinedOutput,
        openAiMessages: subOpenAiMessages,
        geminiHistory: subProviderState.geminiHistory,
        needsStatelessGeminiRebuild: subProviderState.needsStatelessGeminiRebuild,
        timeoutOverrideMs,
        tools,
        res,
        round: parentRound,
        label: `${subAgent.name} (${effectiveRawThinking})`,
        isClientClosed,
      });

      if (interaction.openAiAssistantMsg) {
        subOpenAiMessages.push(interaction.openAiAssistantMsg);
      }
      const subProvider = getModelProvider(interaction.modelUsed);
      const subOutputPreview = extractModelOutputText(Array.isArray(interaction.steps) ? interaction.steps : []) || interaction.output_text || '';
      subProviderState = applyProviderTurnTransition({
        state: subProviderState,
        provider: subProvider,
        interactionId: interaction.id,
        steps: interaction.steps,
        outputText: subOutputPreview,
      });
      if (interaction.usage) {
        usage.inputTokens += Number(interaction.usage.total_input_tokens ?? 0);
        usage.outputTokens += Number(interaction.usage.total_output_tokens ?? 0);
        usage.totalTokens += Number(interaction.usage.total_tokens ?? 0);
      }

      const steps = Array.isArray(interaction.steps) ? interaction.steps : [];
      const pendingCalls: Array<{
        id: string;
        name: string;
        args: Record<string, unknown>;
      }> = [];

      for (const step of steps) {
        const stepType = String(step.type ?? '');
        const timestamp = new Date().toISOString();

        if (stepType === 'thought') {
          const text = parseStepText(step);
          if (text) {
            sendSse(res, 'step', {
              id: `sa-thought-${instanceId}-${round}-${Math.random().toString(36).slice(2, 6)}`,
              type: 'thought',
              title: 'Reasoning',
              summary: text.slice(0, 160),
              detail: text,
              timestamp,
              turn: round,
              subAgentId: instanceId,
              subAgentName: subAgent.name,
              subAgentModel: modelId,
            });
          }
        } else if (stepType === 'google_search_call') {
          const args = (step.arguments ?? {}) as Record<string, unknown>;
          sendSse(res, 'step', {
            id: `sa-gsc-${instanceId}-${round}-${Math.random().toString(36).slice(2, 6)}`,
            type: 'google_search_call',
            title: 'Web search',
            summary: Array.isArray(args.queries)
              ? args.queries.join(', ')
              : typeof args.query === 'string'
                ? args.query
                : 'Searching Google',
            args,
            timestamp,
            turn: round,
            subAgentId: instanceId,
            subAgentName: subAgent.name,
            subAgentModel: modelId,
          });
        } else if (stepType === 'google_search_result') {
          const resultRaw = step.result;
          const preview =
            typeof resultRaw === 'string'
              ? resultRaw.slice(0, 400)
              : JSON.stringify(resultRaw ?? '').slice(0, 400);
          sendSse(res, 'step', {
            id: `sa-gsr-${instanceId}-${round}-${Math.random().toString(36).slice(2, 6)}`,
            type: 'google_search_result',
            title: 'Search results received',
            resultPreview: preview,
            timestamp,
            turn: round,
            subAgentId: instanceId,
            subAgentName: subAgent.name,
            subAgentModel: modelId,
          });
        } else if (stepType === 'url_context_call') {
          const args = (step.arguments ?? {}) as Record<string, unknown>;
          sendSse(res, 'step', {
            id: `sa-uc-${instanceId}-${round}-${Math.random().toString(36).slice(2, 6)}`,
            type: 'url_context_call',
            title: 'Reading URL',
            summary: Array.isArray(args.urls)
              ? args.urls.join(', ')
              : typeof args.url === 'string'
                ? args.url
                : 'Fetching webpage context',
            args,
            timestamp,
            turn: round,
            subAgentId: instanceId,
            subAgentName: subAgent.name,
            subAgentModel: modelId,
          });
        } else if (stepType === 'url_context_result') {
          sendSse(res, 'step', {
            id: `sa-ur-${instanceId}-${round}-${Math.random().toString(36).slice(2, 6)}`,
            type: 'url_context_result',
            title: 'Webpage content loaded',
            timestamp,
            turn: round,
            subAgentId: instanceId,
            subAgentName: subAgent.name,
            subAgentModel: modelId,
          });
        } else if (stepType === 'function_call') {
          const callId = String(
            step.id ?? `sa-call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          );
          const name = String(step.name ?? '');
          const args = (step.arguments && typeof step.arguments === 'object'
            ? step.arguments
            : {}) as Record<string, unknown>;
          pendingCalls.push({ id: callId, name, args });

          sendSse(res, 'step', {
            id: `sa-fn-call-${instanceId}-${callId}`,
            type: 'function_call',
            title: name,
            summary:
              typeof args.path === 'string'
                ? args.path
                : typeof args.repo === 'string'
                  ? `${args.owner}/${args.repo}`
                  : typeof args.query === 'string'
                    ? args.query
                    : typeof args.filename === 'string'
                      ? args.filename
                      : undefined,
            args,
            timestamp,
            turn: round,
            subAgentId: instanceId,
            subAgentName: subAgent.name,
            subAgentModel: modelId,
          });
        }
      }

      const roundText = extractModelOutputText(steps) || interaction.output_text || '';
      if (roundText) {
        combinedOutput = combinedOutput ? `${combinedOutput}\n\n${roundText}` : roundText;
      }

      if (pendingCalls.length === 0) break;

      const functionResults: Array<{
        type: 'function_result';
        call_id: string;
        name: string;
        result: string;
      }> = [];

      for (const call of pendingCalls) {
        let toolOutput: Record<string, unknown>;
        try {
          const exec = await executeWorkspaceTool({
            callName: call.name,
            args: call.args,
            fileMap,
            toolOpts,
            allowedPerms,
            res,
            subAgentName: subAgent.name,
          });
          toolOutput = exec.output;
          for (const f of exec.modifiedFiles) modifiedSet.add(f);
          for (const a of exec.createdArtifacts) artifactSet.add(a);
        } catch (toolErr) {
          toolOutput = {
            ok: false,
            error: toolErr instanceof Error ? toolErr.message : String(toolErr),
          };
        }

        const serialized = JSON.stringify(toolOutput);
        sendSse(res, 'step', {
          id: `sa-fn-res-${instanceId}-${call.id}`,
          type: 'function_result',
          title: `Result: ${call.name}`,
          summary: toolOutput.ok ? 'Completed' : String(toolOutput.error ?? 'Error'),
          resultPreview: serialized.slice(0, 400),
          timestamp: new Date().toISOString(),
          turn: round,
          subAgentId: instanceId,
          subAgentName: subAgent.name,
          subAgentModel: modelId,
        });

        functionResults.push({
          type: 'function_result',
          call_id: call.id,
          name: call.name,
          result: serialized,
        });
        subOpenAiMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.name,
          content: serialized.slice(0, 12_000),
        });
      }

      pendingInput = functionResults;
    }

    const durationMs = Date.now() - startedAt;
    const rawSummary = combinedOutput.trim() || 'Completed without text output.';
    const finalSummary = isResearcher ? capResearcherOutput(rawSummary).text : rawSummary;
    const estTokens = Math.ceil(finalSummary.length / 4);

    sendSse(res, 'step', {
      id: `sa-done-${instanceId}`,
      type: 'subagent_done',
      title: `${subAgent.name} completed${isResearcher ? ` (~${estTokens} tok)` : ''}`,
      summary: finalSummary.slice(0, 180),
      detail: finalSummary,
      timestamp: new Date().toISOString(),
      turn: parentRound,
      subAgentId: instanceId,
      subAgentName: subAgent.name,
      subAgentModel: modelId,
      durationMs,
      tokens: usage.totalTokens > 0 ? usage.totalTokens : estTokens,
    });

    return {
      ok: true,
      subAgentId: subAgent.slug,
      subAgentName: subAgent.name,
      model: modelId,
      summary: finalSummary.slice(0, 8000),
      modifiedFiles: Array.from(modifiedSet),
      createdArtifacts: Array.from(artifactSet),
      usage,
      durationMs,
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const formatted = formatApiError(err);

    sendSse(res, 'step', {
      id: `sa-err-${instanceId}`,
      type: 'error',
      title: `${subAgent.name} error`,
      summary: formatted.message,
      timestamp: new Date().toISOString(),
      turn: parentRound,
      subAgentId: instanceId,
      subAgentName: subAgent.name,
      subAgentModel: modelId,
      durationMs,
    });

    return {
      ok: false,
      subAgentId: subAgent.slug,
      subAgentName: subAgent.name,
      model: modelId,
      summary: '',
      error: formatted.message,
      modifiedFiles: Array.from(modifiedSet),
      createdArtifacts: Array.from(artifactSet),
      usage,
      durationMs,
    };
  }
}

function sendSse(res: Response, event: string, data: unknown): void {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function formatApiError(err: unknown): { status: number; message: string; retryAfterSec?: number; code?: string } {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const retryAfterMs = parseRetryDelayFromError(err);
  const retryAfterSec = typeof retryAfterMs === 'number' && retryAfterMs > 0 ? Math.ceil(retryAfterMs / 1000) : undefined;
  const statusCandidate =
    (err as { status?: number; statusCode?: number } | null)?.status ??
    (err as { status?: number; statusCode?: number } | null)?.statusCode;

  if (err instanceof DurableStoreError) {
    return {
      status: 503,
      code: err.code,
      message: rawMessage,
    };
  }

  if (err instanceof WriteOutcomeUnknownError) {
    return {
      status: 409,
      code: 'WRITE_OUTCOME_UNKNOWN',
      message: rawMessage,
    };
  }

  if (err instanceof ModelTimeoutError || isTimeoutError(err)) {
    return {
      status: 408,
      message: rawMessage || 'Model request timed out. Completed writes were preserved cleanly.',
    };
  }

  if (
    rawMessage.includes('API_KEY_INVALID') ||
    rawMessage.includes('PERMISSION_DENIED') ||
    statusCandidate === 403
  ) {
    return {
      status: 403,
      message:
        'Gemini API access denied or key invalid. Please check your API key in Settings > Secrets.',
    };
  }

  if (rawMessage.includes('RESOURCE_EXHAUSTED') || statusCandidate === 429 || err instanceof ProviderUnavailableError) {
    return {
      status: 429,
      retryAfterSec,
      message: rawMessage || 'Rate limit or free-tier quota reached. Task state has been saved for recovery.',
    };
  }

  return {
    status:
      typeof statusCandidate === 'number' && statusCandidate >= 400
        ? statusCandidate
        : 500,
    message: rawMessage || 'Unexpected error calling model provider.',
  };
}

function parseStepText(step: Record<string, unknown>): string {
  const summary = step.summary;
  if (Array.isArray(summary)) {
    return summary
      .filter(
        (part): part is { type: string; text?: string } =>
          typeof part === 'object' &&
          part !== null &&
          (part as { type?: string }).type === 'text',
      )
      .map((part) => part.text ?? '')
      .join('')
      .trim();
  }
  return '';
}

function extractModelOutputText(steps: Array<Record<string, unknown>>): string {
  let out = '';
  for (const step of steps) {
    if (step.type === 'model_output' && Array.isArray(step.content)) {
      for (const part of step.content) {
        if (
          typeof part === 'object' &&
          part !== null &&
          (part as { type?: string }).type === 'text' &&
          typeof (part as { text?: string }).text === 'string'
        ) {
          out += (part as { text: string }).text;
        }
      }
    }
  }
  return out.trim();
}

const app = express();
app.use(express.json({ limit: '25mb' }));

// Enforce Origin and X-Requested-With checks on all /api write routes.
app.use('/api', requireWriteOriginAndHeader);

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, defaultModel: DEFAULT_MODEL_NAME });
});

app.get('/api/models/availability', (_req: Request, res: Response) => {
  res.json(getBackendAvailability());
});

interface DiscoveredModelItem {
  id: string;
  name: string;
  contextLength: number;
  openWeight: boolean;
  provider: 'openrouter' | 'openai_compat';
}

interface DiscoveryCacheEntry {
  fetchedAt: number;
  openrouterFree: DiscoveredModelItem[];
  openaiCompat: DiscoveredModelItem[];
  warnings: string[];
}

const MODEL_DISCOVERY_CACHE_MS = 15 * 60 * 1000;
let discoveryCache: DiscoveryCacheEntry | null = null;

const OPEN_WEIGHT_PREFIXES = [
  'z-ai/',
  'nvidia/',
  'google/gemma',
  'prime-intellect/',
  'recursive/',
  'liquid/',
  'meta-llama/',
  'qwen/',
  'deepseek/',
  'mistralai/',
  'openai/gpt-oss',
];

app.get('/api/models/discover', async (req: Request, res: Response) => {
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const now = Date.now();
  const availability = getBackendAvailability();

  if (!forceRefresh && discoveryCache && now - discoveryCache.fetchedAt < MODEL_DISCOVERY_CACHE_MS) {
    res.json({
      availability,
      openrouterFree: discoveryCache.openrouterFree,
      openaiCompat: discoveryCache.openaiCompat,
      fetchedAt: new Date(discoveryCache.fetchedAt).toISOString(),
      cached: true,
      warnings: discoveryCache.warnings,
    });
    return;
  }

  const warnings: string[] = [];
  let openrouterFree: DiscoveredModelItem[] = [];
  let openaiCompat: DiscoveredModelItem[] = [];

  // 1. Public OpenRouter catalog (no API key required)
  try {
    const orResp = await fetch('https://openrouter.ai/api/v1/models', {
      signal: AbortSignal.timeout(8000),
      headers: { Accept: 'application/json' },
    });
    if (!orResp.ok) {
      warnings.push(`OpenRouter catalog returned HTTP ${orResp.status}.`);
    } else {
      const orData = (await orResp.json()) as {
        data?: Array<{
          id?: string;
          name?: string;
          context_length?: number;
          pricing?: { prompt?: string; completion?: string };
        }>;
      };
      const items = Array.isArray(orData.data) ? orData.data : [];
      openrouterFree = items
        .filter((m) => {
          const id = typeof m.id === 'string' ? m.id : '';
          if (!id) return false;
          if (id.startsWith('google/lyria-') || id.startsWith('~')) return false;
          const isZeroCost = m.pricing?.prompt === '0' && m.pricing?.completion === '0';
          return id.endsWith(':free') || isZeroCost;
        })
        .map((m) => {
          const id = String(m.id);
          const lowerId = id.toLowerCase();
          return {
            id,
            name: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : id,
            contextLength: Number(m.context_length ?? 0),
            openWeight: OPEN_WEIGHT_PREFIXES.some((prefix) => lowerId.startsWith(prefix)),
            provider: 'openrouter' as const,
          };
        })
        .sort((a, b) => b.contextLength - a.contextLength);
    }
  } catch (err) {
    warnings.push(`OpenRouter discovery failed: ${err instanceof Error ? err.message : 'network error'}.`);
  }

  // 2. Optional OpenAI-compatible local/remote server (Ollama, LM Studio, vLLM, Groq, Cerebras)
  const rawCompatUrl = process.env.OPENAI_COMPAT_BASE_URL?.trim() ?? '';
  if (rawCompatUrl) {
    try {
      const parsed = new URL(rawCompatUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        warnings.push('OPENAI_COMPAT_BASE_URL must start with http:// or https://.');
      } else {
        const compatUrl = rawCompatUrl.replace(/\/+$/, '');
        const compatKey = process.env.OPENAI_COMPAT_API_KEY?.trim() ?? '';
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (compatKey) headers.Authorization = `Bearer ${compatKey}`;
        const compatResp = await fetch(`${compatUrl}/models`, {
          headers,
          signal: AbortSignal.timeout(4000),
        });
        if (!compatResp.ok) {
          warnings.push(`OpenAI-compatible /models returned HTTP ${compatResp.status}.`);
        } else {
          const compatData = (await compatResp.json()) as {
            data?: Array<{ id?: string; context_length?: number }>;
            models?: Array<{ id?: string; name?: string }>;
          };
          const list = Array.isArray(compatData.data)
            ? compatData.data
            : Array.isArray(compatData.models)
              ? compatData.models
              : [];
          openaiCompat = list
            .map((m) => {
              const id = typeof m.id === 'string' ? m.id : (m as { name?: string }).name ?? '';
              return {
                id,
                name: id,
                contextLength: Number((m as { context_length?: number }).context_length ?? 0),
                openWeight: true,
                provider: 'openai_compat' as const,
              };
            })
            .filter((m) => Boolean(m.id));
        }
      }
    } catch (err) {
      warnings.push(
        `OpenAI-compatible discovery failed: ${err instanceof Error ? err.message : 'unreachable'}.`,
      );
    }
  }

  discoveryCache = {
    fetchedAt: now,
    openrouterFree,
    openaiCompat,
    warnings,
  };

  res.json({
    availability,
    openrouterFree,
    openaiCompat,
    fetchedAt: new Date(now).toISOString(),
    cached: false,
    warnings,
  });
});

app.get('/api/models/routing-status', (_req: Request, res: Response) => {
  const now = Date.now();
  const availability = getBackendAvailability();
  const models = MODEL_CAPABILITIES.map((spec) => {
    const health = modelHealthMap.get(spec.id);
    const verified = verificationStore.get(spec.id);
    const stale = verified ? isVerificationExpired(verified, now) : true;
    const retired = Boolean(health && health.retiredUntil > now);
    const blockedUntil = health
      ? Math.max(health.cooldownUntil || 0, health.quotaExhaustedUntil || 0)
      : 0;
    const cooldownRemainingSec =
      blockedUntil > now ? Math.ceil((blockedUntil - now) / 1000) : 0;
    const quotaExhausted = Boolean(health && (health.quotaExhaustedUntil ?? 0) > now);
    const exp = (s: CapabilityCheckStatus) => (s === 'not_tested' ? ('not_tested' as const) : ('expired' as const));
    const norm = verified ? normalizeVerificationChecks(verified.checks) : undefined;
    const checks = norm
      ? stale
        ? {
            inference: exp(norm.inference),
            structuredToolCall: exp(norm.structuredToolCall),
            toolExecution: exp(norm.toolExecution),
            multiRoundToolCall: exp(norm.multiRoundToolCall),
            invalidArgRecovery: exp(norm.invalidArgRecovery),
            contextRetention: exp(norm.contextRetention),
            streaming: exp(norm.streaming),
            errorRecovery: exp(norm.errorRecovery),
          }
        : norm
      : undefined;
    return {
      ...spec,
      capabilitySource: verified && !stale ? 'tested' : spec.capabilitySource,
      available: isModelAvailable(spec.id),
      retired,
      quotaExhausted,
      cooldownRemainingSec,
      health: health
        ? {
            lastOkAt: health.lastOkAt ? new Date(health.lastOkAt).toISOString() : undefined,
            lastToolCallOkAt: health.lastToolCallOkAt
              ? new Date(health.lastToolCallOkAt).toISOString()
              : undefined,
            lastErrorAt: health.lastErrorAt ? new Date(health.lastErrorAt).toISOString() : undefined,
            avgLatencyMs: health.avgLatencyMs,
            lastLatencyMs: health.lastLatencyMs,
            successCount: health.successCount,
            failureCount: health.failureCount,
            consecutiveFailures: health.consecutiveFailures,
            quotaReason: quotaExhausted ? health.quotaReason : undefined,
          }
        : undefined,
      verification: verified
        ? {
            ...verified,
            checks,
            stale,
          }
        : undefined,
    };
  });
  res.json({
    availability,
    models,
    updatedAt: new Date(now).toISOString(),
  });
});

app.post('/api/models/verify', async (req: Request, res: Response) => {
  const mode: 'quick' | 'full' = req.body?.mode === 'quick' ? 'quick' : 'full';
  const requestedIds: string[] = Array.isArray(req.body?.modelIds)
    ? req.body.modelIds.filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0).slice(0, 6)
    : [];
  const targets =
    requestedIds.length > 0
      ? requestedIds.filter((id) => !classifyModelIdentity(id).isOpenAiOrPrismTarget)
      : MODEL_CAPABILITIES.filter((m) => isModelAvailable(m.id)).map((m) => m.id).slice(0, 4);

  const results: Array<ModelVerificationEntry & { stale: boolean }> = [];
  const echoTool = [
    {
      type: 'function',
      name: 'echo_check',
      description: 'Validate token and return verification data. Token must start with "ok_".',
      parameters: {
        type: 'object',
        properties: { token: { type: 'string' } },
        required: ['token'],
      },
    },
  ];

  const executeEchoCheckTool = (args: Record<string, unknown> | undefined) => {
    const token = String(args?.token ?? '');
    if (!token.startsWith('ok_')) {
      return { ok: false, error: 'token must start with ok_', code: 'ERR_INVALID_TOKEN' };
    }
    return { ok: true, token, secret: 'ALPHA-77', verified: true };
  };

  for (const modelId of targets) {
    const provider = getModelProvider(modelId);
    const overallStart = Date.now();
    const verifiedAt = new Date().toISOString();
    const checks: ModelVerificationEntry['checks'] = normalizeVerificationChecks(undefined);
    const latencyBreakdown: ModelVerificationEntry['latencyBreakdown'] = {};
    let error: string | undefined;
    let note: string | undefined;

    if (!isModelAvailable(modelId)) {
      const entry: ModelVerificationEntry = {
        modelId,
        provider,
        inferenceOk: false,
        toolCallOk: false,
        verifiedAt,
        expiresAt: new Date(Date.now() + VERIFICATION_FAIL_TTL_MS).toISOString(),
        checks,
        latencyBreakdown,
        error: 'Provider credentials or base URL not configured.',
      };
      verificationStore.set(modelId, entry);
      saveModelState();
      results.push({ ...entry, stale: false });
      continue;
    }

    const activeCooldown = getActiveModelCooldownMs(modelId);
    if (activeCooldown > 60_000) {
      const health = modelHealthMap.get(modelId);
      const entry: ModelVerificationEntry = {
        modelId,
        provider,
        inferenceOk: false,
        toolCallOk: false,
        verifiedAt,
        expiresAt: new Date(Date.now() + Math.min(activeCooldown, VERIFICATION_FAIL_TTL_MS)).toISOString(),
        checks,
        latencyBreakdown,
        error: health?.quotaReason || `Model cooling down for ${Math.ceil(activeCooldown / 1000)}s.`,
      };
      verificationStore.set(modelId, entry);
      saveModelState();
      results.push({ ...entry, stale: false });
      continue;
    }

    try {
      if (provider === 'google') {
        const ai = getGenAIClient();
        // 1. Basic inference
        const tInf = Date.now();
        const inf = (await ai.interactions.create({
          model: modelId,
          input: 'Reply with exactly: OK',
          generation_config: { thinking_level: 'low' },
        } as Parameters<typeof ai.interactions.create>[0])) as unknown as NormalizedInteractionResult;
        latencyBreakdown.inferenceMs = Date.now() - tInf;
        checks.inference =
          inf.output_text || (Array.isArray(inf.steps) && inf.steps.length > 0) ? 'passed' : 'failed';

        // 2. Streaming check
        if (checks.inference === 'passed') {
          try {
            const tStream = Date.now();
            const stream = (await ai.interactions.create({
              model: modelId,
              input: 'Reply with: STREAM_OK',
              generation_config: { thinking_level: 'low' },
              stream: true,
            } as Parameters<typeof ai.interactions.create>[0])) as unknown as AsyncIterable<{
              event_type?: string;
              delta?: { text?: string };
              interaction?: NormalizedInteractionResult;
            }>;
            let chunkCount = 0;
            let streamedText = '';
            for await (const ev of stream) {
              chunkCount++;
              if (ev?.delta?.text) streamedText += ev.delta.text;
              if (ev?.interaction?.output_text && !streamedText) {
                streamedText = ev.interaction.output_text;
              }
            }
            latencyBreakdown.streamingMs = Date.now() - tStream;
            checks.streaming = chunkCount > 0 && streamedText.trim().length > 0 ? 'passed' : 'failed';
          } catch {
            checks.streaming = 'failed';
          }
        }

        // 3. Structured tool calling + real tool execution + multi-round + context retention
        if (checks.inference === 'passed') {
          try {
            const tTool = Date.now();
            const toolTest = (await ai.interactions.create({
              model: modelId,
              input:
                'Remember tag KILO-92. Call echo_check with token "ok_verify". After receiving the tool output, reply with BOTH the exact secret field returned by the tool and the remembered tag KILO-92.',
              tools: echoTool,
              generation_config: { thinking_level: 'low' },
            } as Parameters<typeof ai.interactions.create>[0])) as unknown as NormalizedInteractionResult;
            latencyBreakdown.toolCallMs = Date.now() - tTool;
            const steps = Array.isArray(toolTest.steps) ? toolTest.steps : [];
            const fc = steps.find((s) => s.type === 'function_call' && s.name === 'echo_check') as
              | { id?: string; name?: string; arguments?: Record<string, unknown> }
              | undefined;
            checks.structuredToolCall = fc ? 'passed' : 'failed';

            if (fc) {
              const execRes = executeEchoCheckTool(fc.arguments);
              checks.toolExecution = execRes.ok ? 'passed' : 'failed';

              if (mode === 'full' && fc.id && toolTest.id) {
                // 4. Multi-round tool result reinjection + continuation + task completion + context retention
                // Omit redundant system_instruction on continuation for optimal latency
                const tMr = Date.now();
                const round2 = (await ai.interactions.create({
                  model: modelId,
                  previous_interaction_id: toolTest.id,
                  input: [
                    {
                      type: 'function_result',
                      call_id: fc.id,
                      name: 'echo_check',
                      result: JSON.stringify(execRes),
                    },
                  ],
                  generation_config: { thinking_level: 'low' },
                } as Parameters<typeof ai.interactions.create>[0])) as unknown as NormalizedInteractionResult;
                latencyBreakdown.multiRoundMs = Date.now() - tMr;
                const r2Text = (
                  extractModelOutputText(Array.isArray(round2.steps) ? round2.steps : []) ||
                  round2.output_text ||
                  ''
                ).toUpperCase();
                checks.multiRoundToolCall =
                  execRes.ok && r2Text.includes('ALPHA-77') ? 'passed' : 'failed';
                checks.contextRetention = r2Text.includes('KILO-92') ? 'passed' : 'failed';

                // 5. Invalid argument recovery + tool error recovery
                const tInv = Date.now();
                const inv1 = (await ai.interactions.create({
                  model: modelId,
                  input: 'Call echo_check with token "bad". If the tool rejects it, either fix the token to start with "ok_" and retry echo_check, or explain the exact rejection error.',
                  tools: echoTool,
                  generation_config: { thinking_level: 'low' },
                } as Parameters<typeof ai.interactions.create>[0])) as unknown as NormalizedInteractionResult;
                const invFc = (Array.isArray(inv1.steps) ? inv1.steps : []).find(
                  (s) => s.type === 'function_call' && s.name === 'echo_check',
                ) as { id?: string; arguments?: Record<string, unknown> } | undefined;
                if (invFc?.id && inv1.id) {
                  const invFailResult = executeEchoCheckTool({ token: String(invFc.arguments?.token ?? 'bad') });
                  const inv2 = (await ai.interactions.create({
                    model: modelId,
                    previous_interaction_id: inv1.id,
                    input: [
                      {
                        type: 'function_result',
                        call_id: invFc.id,
                        name: 'echo_check',
                        result: JSON.stringify(
                          invFailResult.ok
                            ? { ok: false, error: 'token must start with ok_', code: 'ERR_INVALID_TOKEN' }
                            : invFailResult,
                        ),
                      },
                    ],
                    tools: echoTool,
                    generation_config: { thinking_level: 'low' },
                  } as Parameters<typeof ai.interactions.create>[0])) as unknown as NormalizedInteractionResult;
                  const inv2Steps = Array.isArray(inv2.steps) ? inv2.steps : [];
                  const retried = inv2Steps.find((s) => s.type === 'function_call' && s.name === 'echo_check') as
                    | { arguments?: { token?: string } }
                    | undefined;
                  const inv2Text = (extractModelOutputText(inv2Steps) || inv2.output_text || '').toLowerCase();
                  checks.invalidArgRecovery =
                    (retried && String(retried.arguments?.token ?? '').startsWith('ok_')) ||
                    inv2Text.includes('ok_')
                      ? 'passed'
                      : 'failed';
                  checks.errorRecovery =
                    retried ||
                    inv2Text.includes('error') ||
                    inv2Text.includes('ok_') ||
                    inv2Text.includes('invalid') ||
                    inv2Text.includes('reject')
                      ? 'passed'
                      : 'failed';
                }
                latencyBreakdown.invalidArgMs = Date.now() - tInv;
              }
            }
          } catch (te) {
            if (isRateLimitOrQuotaError(te)) {
              if (checks.structuredToolCall === 'failed') checks.structuredToolCall = 'not_tested';
            } else if (checks.structuredToolCall === 'not_tested') {
              checks.structuredToolCall = 'failed';
            }
            note = `Tool check ${isRateLimitOrQuotaError(te) ? 'quota-blocked' : 'failed'}: ${te instanceof Error ? te.message.slice(0, 120) : 'error'}`;
          }
        }
      } else {
        // OpenAI-compatible verification (OpenRouter / local OpenAI-compatible server)
        const tInf = Date.now();
        const inf = await callOpenAiCompatChat({
          provider,
          modelId,
          systemInstruction: 'Respond concisely.',
          userText: 'Reply with exactly: OK',
          maxTokens: 32,
          temperature: 0,
        });
        latencyBreakdown.inferenceMs = Date.now() - tInf;
        checks.inference = inf.output_text?.trim() ? 'passed' : 'failed';

        if (checks.inference === 'passed') {
          try {
            const tTool = Date.now();
            const oaiMsgs: OpenAiCompatMessage[] = [
              { role: 'system', content: 'Use the provided tool and report exact returned fields.' },
              {
                role: 'user',
                content:
                  'Remember tag KILO-92. Call echo_check with token "ok_verify". After the tool finishes, state BOTH the secret from the tool output and KILO-92.',
              },
            ];
            const toolTest = await callOpenAiCompatChat({
              provider,
              modelId,
              systemInstruction: 'Use the provided tool.',
              userText: '',
              messages: oaiMsgs,
              tools: echoTool,
              maxTokens: 128,
              temperature: 0,
            });
            latencyBreakdown.toolCallMs = Date.now() - tTool;
            const steps = Array.isArray(toolTest.steps) ? toolTest.steps : [];
            const fc = steps.find((s) => s.type === 'function_call' && s.name === 'echo_check') as
              | { id?: string; arguments?: Record<string, unknown> }
              | undefined;
            checks.structuredToolCall = fc ? 'passed' : 'failed';
            if (fc) {
              const execRes = executeEchoCheckTool(fc.arguments);
              checks.toolExecution = execRes.ok ? 'passed' : 'failed';
              if (mode === 'full' && fc.id && toolTest.openAiAssistantMsg) {
                const tMr = Date.now();
                oaiMsgs.push(toolTest.openAiAssistantMsg);
                oaiMsgs.push({
                  role: 'tool',
                  tool_call_id: fc.id,
                  name: 'echo_check',
                  content: JSON.stringify(execRes),
                });
                const round2 = await callOpenAiCompatChat({
                  provider,
                  modelId,
                  systemInstruction: 'Answer concisely from tool output and prior context.',
                  userText: '',
                  messages: oaiMsgs,
                  maxTokens: 128,
                  temperature: 0,
                });
                latencyBreakdown.multiRoundMs = Date.now() - tMr;
                const r2Text = (round2.output_text || '').toUpperCase();
                checks.multiRoundToolCall =
                  execRes.ok && r2Text.includes('ALPHA-77') ? 'passed' : 'failed';
                checks.contextRetention = r2Text.includes('KILO-92') ? 'passed' : 'failed';
              }
            }
          } catch (te) {
            checks.structuredToolCall = isRateLimitOrQuotaError(te) ? 'not_tested' : 'failed';
            note = `Tool check ${isRateLimitOrQuotaError(te) ? 'quota-blocked' : 'failed'}: ${te instanceof Error ? te.message.slice(0, 120) : 'error'}`;
          }
        }
      }
      if (checks.inference === 'passed') {
        recordModelSuccess(modelId, latencyBreakdown.inferenceMs, checks.structuredToolCall === 'passed');
      }
    } catch (err) {
      checks.inference = isRateLimitOrQuotaError(err) ? 'not_tested' : 'failed';
      error = err instanceof Error ? err.message.slice(0, 180) : String(err);
      const status = (err as { status?: number })?.status;
      const retryAfterMs = parseRetryDelayFromError(err);
      recordModelFailure(modelId, status, error, retryAfterMs);
    }

    const inferenceOk = checks.inference === 'passed';
    const toolCallOk = checks.structuredToolCall === 'passed';
    const ttl = inferenceOk ? VERIFICATION_PASS_TTL_MS : VERIFICATION_FAIL_TTL_MS;
    const entry: ModelVerificationEntry = {
      modelId,
      provider,
      inferenceOk,
      toolCallOk,
      latencyMs: Date.now() - overallStart,
      verifiedAt,
      expiresAt: new Date(Date.now() + ttl).toISOString(),
      checks,
      latencyBreakdown,
      error,
      note,
    };
    verificationStore.set(modelId, entry);
    saveModelState();
    results.push({ ...entry, stale: false });
  }

  res.json({
    mode,
    results,
    verifiedAt: new Date().toISOString(),
  });
});

app.get('/api/tasks', (_req: Request, res: Response) => {
  const tasks = Array.from(taskStore.values())
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .map(serializeTaskSummary);
  res.json({ tasks });
});

app.get('/api/tasks/:id', (req: Request, res: Response) => {
  const task = taskStore.get(String(req.params.id ?? '').trim());
  if (!task) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  res.json({
    ...serializeTaskSummary(task),
    completedToolCalls: task.completedToolCalls.map((c) => ({
      key: c.key,
      callId: c.callId,
      round: c.round,
      name: c.name,
      modifiedFiles: c.modifiedFiles,
      createdArtifacts: c.createdArtifacts,
      completedAt: c.completedAt,
    })),
    pendingToolCalls: task.pendingToolCalls,
    combinedOutput: task.combinedOutput,
  });
});

app.delete('/api/tasks/:id', async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id ?? '').trim();
    const deletedInDb = await tursoJournal.deleteTaskSnapshot(id);
    const deletedInMem = taskStore.delete(id);
    if (deletedInDb || deletedInMem) {
      await tursoJournal.appendEvent({
        taskId: id,
        eventType: 'task_deleted',
        stage: 'deleted',
        payload: { deletedInDb, deletedInMem },
      });
    }
    res.json({ ok: deletedInDb || deletedInMem });
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

app.get('/api/journal/status', async (_req: Request, res: Response) => {
  try {
    res.json(await tursoJournal.getStatus());
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

app.get('/api/tasks/:id/journal', async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id ?? '').trim();
    const reconstructed = await tursoJournal.reconstructTaskFromJournal(id);
    const events = await tursoJournal.getTaskEvents(id);
    if (events.length === 0) {
      res.status(404).json({ error: 'No journal entries found for task.' });
      return;
    }
    res.json({
      taskId: id,
      eventCount: events.length,
      latestStage: reconstructed.latestStage ?? null,
      latestRound: reconstructed.latestRound ?? null,
      unknownWrites: reconstructed.writeRecovery.unknownWrites,
      pendingActions: reconstructed.pendingActions ?? [],
      agentHandoffs: reconstructed.agentHandoffs,
      events,
    });
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
  }
});

app.get('/api/hacker-news', async (req: Request, res: Response) => {
  try {
    const categoryRaw = typeof req.query.category === 'string' ? req.query.category : 'top';
    const category = categoryRaw in ALLOWED_HN_FEEDS ? categoryRaw : 'top';
    const limit = Math.max(1, Math.min(30, Number(req.query.limit) || 15));
    const stories = await fetchHackerNewsStories(category, limit);
    res.json({ category, stories, fetchedAt: new Date().toISOString() });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch Hacker News stories.';
    res.status(502).json({ error: message });
  }
});

app.post('/api/connectors/github/import', async (req: Request, res: Response) => {
  try {
    const rawTarget = typeof req.body?.repo === 'string' ? req.body.repo.trim() : '';
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawTarget) && !/^https:\/\/github\.com\//i.test(rawTarget)) {
      res.status(400).json({ error: 'Only https://github.com/owner/repo URLs are allowed.' });
      return;
    }
    const cleaned = rawTarget
      .replace(/^https:\/\/github\.com\//i, '')
      .replace(/\/+$/, '');
    const parts = cleaned.split('/').filter(Boolean);
    const owner = parts[0] ?? '';
    const repo = parts[1] ?? '';
    const subdir = typeof req.body?.subdir === 'string' ? req.body.subdir.trim() : '';
    const limit = Number(req.body?.limit) || 10;

    if (!owner || !repo) {
      res.status(400).json({ error: 'Enter a public repository as owner/repo (e.g. vitejs/vite).' });
      return;
    }

    const result = await fetchGitHubPublicRepo(owner, repo, subdir, limit);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to import GitHub repository.';
    const isValidation = /invalid github|not allowed|blocked|only https/i.test(message);
    res.status(isValidation ? 400 : 502).json({ error: message });
  }
});

app.post('/api/connectors/http-fetch', async (req: Request, res: Response) => {
  try {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const started = Date.now();
    const upstream = await safePublicFetch(rawUrl, {
      headers: {
        Accept: 'application/json, text/plain;q=0.9, */*;q=0.5',
        'User-Agent': 'IKECodespace/1.0',
      },
      timeoutMs: 8_000,
      maxBytes: 256 * 1024,
      maxRedirects: 3,
    });
    const elapsedMs = Date.now() - started;

    res.json({
      ok: upstream.ok,
      status: upstream.status,
      elapsedMs,
      bytes: upstream.bytes,
      redirectsFollowed: upstream.redirectsFollowed,
      preview: upstream.body.slice(0, 1200),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Request failed.';
    res.status(400).json({ ok: false, error: message });
  }
});

app.post('/api/pdf/generate', async (req: Request, res: Response) => {
  try {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const subtitle =
      typeof req.body?.subtitle === 'string' ? req.body.subtitle.trim() : undefined;
    const rawFilename =
      typeof req.body?.filename === 'string' ? req.body.filename : 'report.pdf';
    const sectionsRaw = Array.isArray(req.body?.sections) ? req.body.sections : [];

    if (!title || sectionsRaw.length === 0) {
      res.status(400).json({ error: 'PDF title and at least one section are required.' });
      return;
    }

    const sections: PdfSectionInput[] = sectionsRaw.slice(0, 60).map((item: unknown) => {
      const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      return {
        heading: String(obj.heading ?? 'Section'),
        body: String(obj.body ?? ''),
        meta: typeof obj.meta === 'string' ? obj.meta : undefined,
        link: typeof obj.link === 'string' ? obj.link : undefined,
        bullets: Array.isArray(obj.bullets)
          ? obj.bullets.slice(0, 12).map((b) => String(b))
          : undefined,
      };
    });

    const filename = sanitizeFilename(rawFilename, '.pdf');
    const pdfBuffer = await buildPdfBuffer({ title, subtitle, sections });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(pdfBuffer.length));
    res.send(pdfBuffer);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to generate PDF.';
    res.status(500).json({ error: message });
  }
});

app.post('/api/agent/stream', async (req: Request, res: Response) => {
  // Refuse durable task/journal execution when Turso is unconfigured or unreachable (no silent fallback).
  try {
    await tursoJournal.ensureReady();
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({
      error: formatted.message,
      code: formatted.code ?? 'DURABLE_STORE_ERROR',
    });
    return;
  }

  const resumeTaskId =
    typeof req.body?.resumeTaskId === 'string' && req.body.resumeTaskId.trim()
      ? req.body.resumeTaskId.trim()
      : undefined;
  let resumedTask = resumeTaskId ? taskStore.get(resumeTaskId) : undefined;
  if (resumeTaskId && !resumedTask) {
    try {
      const snaps = await tursoJournal.loadTaskSnapshots(MAX_PERSISTED_TASKS);
      const activeIds = new Set<string>(
        snaps
          .map((s) => (s && typeof s.id === 'string' ? s.id : ''))
          .filter(Boolean),
      );
      await syncTaskStoreFromJournal(activeIds);
      resumedTask = taskStore.get(resumeTaskId);
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({
        error: formatted.message,
        code: formatted.code ?? 'DURABLE_STORE_ERROR',
      });
      return;
    }
  }
  if (resumeTaskId && !resumedTask) {
    res.status(404).json({ error: `Task "${resumeTaskId}" not found.` });
    return;
  }

  const prompt = resumedTask
    ? resumedTask.prompt
    : typeof req.body?.prompt === 'string'
      ? req.body.prompt.trim()
      : '';
  const previousInteractionId = resumedTask
    ? resumedTask.interactionId
    : typeof req.body?.previousInteractionId === 'string' &&
        req.body.previousInteractionId.trim()
      ? req.body.previousInteractionId.trim()
      : undefined;

  if (!prompt) {
    res.status(400).json({ error: 'Prompt cannot be empty.' });
    return;
  }

  const fileMap = new Map<string, { path: string; content: string; language: string }>();
  if (resumedTask) {
    for (const f of resumedTask.fileSnapshotMap) {
      fileMap.set(f.path, { ...f });
    }
  } else if (Array.isArray(req.body?.projectFiles)) {
    for (const raw of req.body.projectFiles.slice(0, MAX_PROJECT_FILES)) {
      if (!raw || typeof raw !== 'object') continue;
      const obj = raw as Partial<ProjectFileInput>;
      if (typeof obj.path !== 'string') continue;
      const p = sanitizeProjectPath(obj.path);
      const content = typeof obj.content === 'string' ? obj.content.slice(0, MAX_FILE_CHARS) : '';
      fileMap.set(p, {
        path: p,
        content,
        language: detectLanguage(p),
      });
    }
  }

  const enabledSkills: SkillInput[] = resumedTask
    ? resumedTask.skills
    : Array.isArray(req.body?.skills)
      ? req.body.skills
          .slice(0, 20)
          .filter(
            (s: unknown): s is SkillInput =>
              Boolean(s) &&
              typeof s === 'object' &&
              typeof (s as SkillInput).name === 'string' &&
              typeof (s as SkillInput).instructions === 'string',
          )
          .map((s: SkillInput) => ({
            name: s.name.slice(0, 80),
            description: typeof s.description === 'string' ? s.description.slice(0, 200) : '',
            triggers: Array.isArray(s.triggers)
              ? s.triggers.filter((t): t is string => typeof t === 'string').slice(0, 12)
              : [],
            instructions: s.instructions.slice(0, 3000),
          }))
      : [];

  const rawPersona = req.body?.persona as Partial<PersonaInput> | undefined;
  const persona: PersonaInput | undefined = resumedTask
    ? resumedTask.persona
    : rawPersona && typeof rawPersona === 'object' && typeof rawPersona.name === 'string' && typeof rawPersona.instructions === 'string'
      ? {
          name: rawPersona.name.slice(0, 80),
          instructions: rawPersona.instructions.slice(0, 2000),
          temperature: typeof rawPersona.temperature === 'number' ? Math.max(0, Math.min(2, rawPersona.temperature)) : undefined,
          maxOutputTokens:
            typeof rawPersona.maxOutputTokens === 'number' && rawPersona.maxOutputTokens >= 256
              ? Math.min(65_536, Math.round(rawPersona.maxOutputTokens))
              : undefined,
          thinkingLevel: typeof rawPersona.thinkingLevel === 'string' ? rawPersona.thinkingLevel : undefined,
        }
      : undefined;

  const dynamicMcpRouting = resumedTask
    ? resumedTask.dynamicMcpRouting
    : req.body?.dynamicMcpRouting !== false;

  const rawAttachments: AttachmentInput[] = Array.isArray(req.body?.attachments)
    ? req.body.attachments
        .slice(0, 8)
        .filter((a: unknown): a is AttachmentInput => Boolean(a) && typeof a === 'object' && typeof (a as AttachmentInput).name === 'string')
    : [];

  const bundledContext =
    typeof req.body?.bundledContext === 'string' ? req.body.bundledContext.slice(0, 500_000) : '';

  const connBody = (req.body?.connectors && typeof req.body.connectors === 'object'
    ? req.body.connectors
    : {}) as Record<string, unknown>;

  const customConnectors: CustomHttpConnectorInput[] = Array.isArray(
    connBody.customHttp,
  )
    ? connBody.customHttp
        .slice(0, 10)
        .filter(
          (c: unknown): c is CustomHttpConnectorInput =>
            Boolean(c) &&
            typeof c === 'object' &&
            typeof (c as CustomHttpConnectorInput).id === 'string' &&
            typeof (c as CustomHttpConnectorInput).endpointUrl === 'string',
        )
        .map((c: CustomHttpConnectorInput) => ({
          id: c.id.slice(0, 60),
          name: String(c.name ?? 'Custom API').slice(0, 80),
          description: typeof c.description === 'string' ? c.description.slice(0, 200) : '',
          endpointUrl: c.endpointUrl.slice(0, 300),
        }))
    : [];

  const toolOpts: ToolRuntimeOptions = resumedTask
    ? resumedTask.toolOpts
    : {
        googleSearch: connBody.googleSearch !== false,
        urlContext: connBody.urlContext !== false,
        hackerNews: connBody.hackerNews !== false,
        github: connBody.github !== false,
        pdfExport: connBody.pdfExport !== false,
        customConnectors,
      };

  const enabledSubAgents: SubAgentInput[] = resumedTask ? [...resumedTask.subAgents] : [];
  if (!resumedTask) {
    const seenSlugs = new Set<string>();
    if (Array.isArray(req.body?.subAgents)) {
      for (const raw of req.body.subAgents.slice(0, MAX_SUBAGENTS)) {
        if (!raw || typeof raw !== 'object') continue;
        const obj = raw as Record<string, unknown>;
        const slug = typeof obj.slug === 'string' ? obj.slug.trim().toLowerCase() : '';
        const name = typeof obj.name === 'string' ? obj.name.trim() : '';
        const instructions = typeof obj.instructions === 'string' ? obj.instructions.trim() : '';
        if (!slug || !SUBAGENT_SLUG_RE.test(slug) || seenSlugs.has(slug) || !name || !instructions) {
          continue;
        }
        seenSlugs.add(slug);
        const rawPerms = Array.isArray(obj.toolPermissions) ? obj.toolPermissions : [];
        const toolPermissions = rawPerms.filter(
          (p): p is SubAgentToolPermission => typeof p === 'string' && ALLOWED_SUBAGENT_PERMS.has(p),
        );
        const rawModelId = typeof obj.modelId === 'string' ? obj.modelId.trim() : '';
        const rawAgentThinking =
          typeof obj.thinkingLevel === 'string' ? obj.thinkingLevel.trim() : '';
        enabledSubAgents.push({
          id: typeof obj.id === 'string' ? obj.id.slice(0, 80) : slug,
          slug,
          name: name.slice(0, 60),
          description:
            typeof obj.description === 'string' ? obj.description.trim().slice(0, 240) : name,
          instructions: instructions.slice(0, 3000),
          modelId: rawModelId && MODEL_ID_RE.test(rawModelId) ? rawModelId : undefined,
          thinkingLevel:
            rawAgentThinking && ALLOWED_THINKING_LEVELS.has(rawAgentThinking)
              ? rawAgentThinking
              : ROLE_DEFAULT_THINKING[slug],
          toolPermissions,
        });
      }
    }
  }

  const rawModelCfg = (req.body?.modelConfig && typeof req.body.modelConfig === 'object'
    ? req.body.modelConfig
    : {}) as Record<string, unknown>;
  const requestedId =
    typeof rawModelCfg.id === 'string' && MODEL_ID_RE.test(rawModelCfg.id.trim())
      ? rawModelCfg.id.trim()
      : resumedTask?.requestedModel || DEFAULT_MODEL_NAME;
  const autoRouteEnabled =
    typeof rawModelCfg.autoRouteEnabled === 'boolean'
      ? rawModelCfg.autoRouteEnabled
      : resumedTask?.autoRouteEnabled ?? true;
  const freeOnlyRouting =
    typeof rawModelCfg.freeOnlyRouting === 'boolean'
      ? rawModelCfg.freeOnlyRouting
      : resumedTask?.freeOnlyRouting ?? true;
  const requestedTimeoutMs =
    typeof rawModelCfg.timeoutMs === 'number' && Number.isFinite(rawModelCfg.timeoutMs) && rawModelCfg.timeoutMs > 0
      ? rawModelCfg.timeoutMs
      : undefined;
  const engineMode: 'model' | 'agent' =
    resumedTask?.engineMode ??
    (rawModelCfg.mode === 'agent' || requestedId.startsWith('antigravity-') || requestedId.startsWith('deep-research-')
      ? 'agent'
      : 'model');
  const orchestratorAgent = enabledSubAgents.find((sa) => sa.slug === 'shadow-swarm');
  const rawThinking =
    resumedTask?.rawThinking ??
    (typeof rawModelCfg.thinkingLevel === 'string' && rawModelCfg.thinkingLevel !== 'auto'
      ? rawModelCfg.thinkingLevel
      : persona?.thinkingLevel || orchestratorAgent?.thinkingLevel || ROLE_DEFAULT_THINKING['shadow-swarm']);
  const requestedIdentity = classifyModelIdentity(requestedId);
  if (requestedIdentity.isOpenAiOrPrismTarget) {
    const reason =
      requestedIdentity.kind === 'target_gpt63_astra'
        ? `Exact target "${requestedId}" is not available through this backend without a paid OpenAI API key or ChatGPT Plus/Pro/Business subscription. Silent substitution is disabled so your requested target model identity is preserved.`
        : `Requested Prism/Astra model "${requestedId}" (${requestedIdentity.label}) cannot be accessed here: Zhao73/free-astra targets legacy gpt-6-astra/gpt-5.6-* via browser cookies (unsupported in this Linux container, no cookie scraping). Silent substitution is disabled.`;
    sendSse(res, 'error', { status: 400, message: reason });
    res.end();
    return;
  }

  const { routed: routedToolOpts, activeNames: routedMcpNames, skippedNames: skippedMcpNames } =
    routeMcpTools(prompt, toolOpts, dynamicMcpRouting);

  const preMatchedSkills = matchRelevantSkills(prompt, enabledSkills);
  const loadedSkillNames = new Set<string>(
    resumedTask ? resumedTask.loadedSkills : preMatchedSkills.map((s) => s.name.toLowerCase()),
  );

  const rawActiveSubAgents = engineMode === 'model' ? enabledSubAgents : [];
  const balancedAgentsResult = rebalanceActiveSubAgents({
    agents: rawActiveSubAgents,
    workspaceModelId: requestedId,
    buildCandidatesForRole: (slug, preferredModelId) =>
      buildModelCandidates(slug, preferredModelId, autoRouteEnabled, freeOnlyRouting),
  });
  const activeSubAgents = balancedAgentsResult.agents;
  const taskComplexity = assessTaskComplexity({
    prompt,
    fileCount: fileMap.size,
    subAgentCount: activeSubAgents.length,
    bundledBytes: Buffer.byteLength(bundledContext, 'utf8'),
    attachmentCount: rawAttachments.length,
  });
  const orchestratorCandidates = buildModelCandidates(
    'shadow-swarm',
    requestedId,
    autoRouteEnabled,
    freeOnlyRouting,
    {
      requireTools: activeSubAgents.length > 0 || routedMcpNames.length > 0,
      requireMultimodal: rawAttachments.some((a) => a.kind === 'image' || a.kind === 'document'),
      prompt,
      fileCount: fileMap.size,
      subAgentCount: activeSubAgents.length,
      bundledBytes: Buffer.byteLength(bundledContext, 'utf8'),
      attachmentCount: rawAttachments.length,
    },
  );
  const effectiveOrchestratorId = orchestratorCandidates[0] || requestedId;
  let lastModelUsed = resumedTask?.modelUsed || effectiveOrchestratorId;
  let lastFallbackReason: string | undefined;
  const resolvedThinking =
    engineMode === 'model'
      ? resolveThinkingLevel(effectiveOrchestratorId, rawThinking)
      : undefined;
  const tools = buildToolDeclarations(routedToolOpts, undefined, activeSubAgents);
  const buildCurrentSystemInstruction = () =>
    buildSystemInstruction(
      enabledSkills,
      loadedSkillNames,
      routedToolOpts.customConnectors,
      activeSubAgents,
      persona,
      effectiveOrchestratorId,
    );

  const initialFileSnapshot = new Map<string, ProjectFileEntry>();
  if (resumedTask) {
    for (const f of resumedTask.initialFileSnapshot) {
      initialFileSnapshot.set(f.path, { ...f });
    }
  } else {
    for (const [k, v] of fileMap.entries()) {
      initialFileSnapshot.set(k, { ...v });
    }
  }
  let reviewRejectCount = resumedTask?.reviewRejectCount ?? 0;

  const taskId =
    resumedTask?.id ?? `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const taskSpace: 'workspace' | 'coding' =
    resumedTask?.space ?? (req.body?.taskSpace === 'coding' ? 'coding' : 'workspace');
  const runIdRef =
    resumedTask?.runId ??
    (typeof req.body?.runId === 'string' ? req.body.runId.slice(0, 80) : undefined);

  const textParts: string[] = [];
  if (!resumedTask) {
    if (bundledContext) textParts.push(bundledContext);
    for (const att of rawAttachments) {
      if (att.kind === 'file' && att.textContent) {
        textParts.push(`Attached file: ${att.name}\n\`\`\`\n${att.textContent.slice(0, 120_000)}\n\`\`\``);
      }
    }
    textParts.push(prompt);
  }
  const combinedPromptText = resumedTask?.combinedPromptText ?? textParts.join('\n\n');

  const mediaBlocks: Array<Record<string, unknown>> = [];
  if (!resumedTask) {
    for (const att of rawAttachments) {
      if (att.kind === 'image' && att.base64Data && /^image\/(png|jpeg|webp|gif)$/i.test(att.mimeType)) {
        mediaBlocks.push({ type: 'image', mime_type: att.mimeType, data: att.base64Data });
      } else if (att.kind === 'document' && att.base64Data && att.mimeType === 'application/pdf') {
        mediaBlocks.push({ type: 'document', mime_type: 'application/pdf', data: att.base64Data });
      }
    }
  }

  let providerState: ProviderTurnState = {
    interactionId: previousInteractionId,
    needsStatelessGeminiRebuild: Boolean(resumedTask?.needsStatelessGeminiRebuild),
    geminiHistory: Array.isArray(resumedTask?.geminiHistory) ? [...resumedTask.geminiHistory] : [],
  };
  let pendingInput: unknown = resumedTask
    ? resumedTask.pendingInput
    : mediaBlocks.length > 0
      ? [...mediaBlocks, { type: 'text', text: combinedPromptText }]
      : combinedPromptText;
  let combinedOutput = resumedTask?.combinedOutput ?? '';
  const openAiMessages: OpenAiCompatMessage[] = resumedTask?.openAiMessages?.length
    ? [...resumedTask.openAiMessages]
    : [
        { role: 'system', content: buildCurrentSystemInstruction() },
        { role: 'user', content: combinedPromptText },
      ];
  const completedMap = new Map<string, CompletedToolCallRecord>();
  const completedWriteSet = new Set<string>(resumedTask?.completedWriteKeys ?? []);
  const completedWriteOutputs = new Map<string, Record<string, unknown>>();
  const roundMetrics: RoundMetric[] = Array.isArray(resumedTask?.roundMetrics)
    ? [...resumedTask.roundMetrics]
    : [];
  const modifiedSet = new Set<string>(resumedTask?.modifiedFiles ?? []);
  const artifactSet = new Set<string>(resumedTask?.createdArtifacts ?? []);
  if (resumedTask) {
    for (const rec of resumedTask.completedToolCalls) {
      completedMap.set(rec.key, rec);
      completedMap.set(rec.callId, rec);
    }
  }

  const nowIso = new Date().toISOString();
  const taskRecord: PersistedWorkspaceTask = resumedTask ?? {
    id: taskId,
    space: taskSpace,
    runId: runIdRef,
    title: prompt.slice(0, 80),
    prompt,
    combinedPromptText,
    status: 'running',
    stage: 'initializing',
    currentRound: 1,
    requestedModel: requestedId,
    modelUsed: lastModelUsed,
    engineMode,
    rawThinking,
    autoRouteEnabled,
    freeOnlyRouting,
    dynamicMcpRouting,
    interactionId: providerState.interactionId,
    thoughtSignatures: [],
    geminiHistory: providerState.geminiHistory,
    needsStatelessGeminiRebuild: providerState.needsStatelessGeminiRebuild,
    roundMetrics,
    completedWriteKeys: Array.from(completedWriteSet),
    combinedOutput,
    loadedSkills: Array.from(loadedSkillNames),
    reviewRejectCount,
    pendingInput,
    openAiMessages,
    completedToolCalls: [],
    pendingToolCalls: [],
    modifiedFiles: [],
    createdArtifacts: [],
    fileSnapshotMap: Array.from(fileMap.values()),
    initialFileSnapshot: Array.from(initialFileSnapshot.values()),
    skills: enabledSkills,
    subAgents: enabledSubAgents,
    persona,
    toolOpts: routedToolOpts,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const confirmWriteResolutions: Record<string, string> =
    req.body?.confirmWriteResolutions && typeof req.body.confirmWriteResolutions === 'object'
      ? (req.body.confirmWriteResolutions as Record<string, string>)
      : {};

  const syncAndSaveTask = async (
    status: PersistedTaskStatus,
    stage: string,
    extra?: { waitUntil?: string; retryAfterSec?: number; errorMessage?: string; lastSuccessfulResult?: string },
  ): Promise<void> => {
    const prevStage = taskRecord.stage;
    const recovery = await tursoJournal.getWriteRecoveryState(taskRecord.id);
    taskRecord.status = status;
    taskRecord.stage = stage;
    taskRecord.modelUsed = lastModelUsed;
    taskRecord.interactionId = providerState.interactionId;
    taskRecord.geminiHistory = providerState.geminiHistory;
    taskRecord.needsStatelessGeminiRebuild = providerState.needsStatelessGeminiRebuild;
    taskRecord.roundMetrics = roundMetrics;
    taskRecord.completedWriteKeys = Array.from(recovery.unackedByWriteKey.keys());
    taskRecord.pendingWriteConfirmations = recovery.unknownWrites;
    taskRecord.combinedOutput = combinedOutput;
    taskRecord.loadedSkills = Array.from(loadedSkillNames);
    taskRecord.reviewRejectCount = reviewRejectCount;
    taskRecord.pendingInput = pendingInput;
    taskRecord.openAiMessages = openAiMessages;
    taskRecord.modifiedFiles = Array.from(modifiedSet);
    taskRecord.createdArtifacts = Array.from(artifactSet);
    taskRecord.fileSnapshotMap = Array.from(fileMap.values());
    taskRecord.waitUntil = extra?.waitUntil;
    taskRecord.retryAfterSec = extra?.retryAfterSec;
    taskRecord.errorMessage = extra?.errorMessage;
    if (extra?.lastSuccessfulResult) {
      taskRecord.lastSuccessfulResult = extra.lastSuccessfulResult.slice(0, 4000);
    }
    taskRecord.updatedAt = new Date().toISOString();
    taskStore.set(taskRecord.id, taskRecord);
    await tursoJournal.upsertTaskSnapshot(taskRecord as unknown as {
      id: string;
      status: string;
      stage: string;
      updatedAt: string;
      [key: string]: unknown;
    });

    if (prevStage !== stage || status !== 'running') {
      await tursoJournal.appendEvent({
        taskId: taskRecord.id,
        eventType: 'stage_changed',
        stage,
        round: taskRecord.currentRound,
        modelId: lastModelUsed,
        provider: getModelProvider(lastModelUsed),
        payload: { status, stage, errorMessage: extra?.errorMessage },
      });
    }
    await tursoJournal.appendEvent({
      taskId: taskRecord.id,
      eventType: 'context_snapshot',
      stage,
      round: taskRecord.currentRound,
      modelId: lastModelUsed,
      provider: getModelProvider(lastModelUsed),
      payload: { task: taskRecord },
    });
  };

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
    }
  });

  const emitTaskState = () => {
    sendSse(res, 'task_state', serializeTaskSummary(taskRecord));
  };

  await tursoJournal.appendEvent({
    taskId: taskRecord.id,
    eventType: resumedTask ? 'task_resumed' : 'task_created',
    stage: resumedTask ? `resuming_round_${taskRecord.currentRound}` : 'starting',
    round: taskRecord.currentRound,
    modelId: requestedId,
    provider: getModelProvider(requestedId),
    payload: {
      prompt: taskRecord.prompt,
      requestedModel: requestedId,
      resumedFromStage: resumedTask?.stage,
      fileCount: fileMap.size,
      confirmWriteResolutions,
    },
  });

  // Resolve user confirmations for any unknown write intents before resuming; refuse auto-retry if unresolved!
  if (resumedTask) {
    const recoveryBefore = await tursoJournal.getWriteRecoveryState(taskRecord.id);
    for (const unknown of recoveryBefore.unknownWrites) {
      const choice =
        confirmWriteResolutions[unknown.actionId] ??
        (unknown.callId ? confirmWriteResolutions[unknown.callId] : undefined) ??
        confirmWriteResolutions[unknown.writeKey];
      if (choice === 'skip' || choice === 'retry') {
        await tursoJournal.appendEvent({
          taskId: taskRecord.id,
          eventType: 'outcome_unknown_resolved',
          round: unknown.round,
          callId: unknown.callId,
          actionId: unknown.actionId,
          toolName: unknown.toolName,
          payload: {
            resolution: choice,
            writeKey: unknown.writeKey,
            path: unknown.path,
          },
        });
        if (choice === 'retry') {
          // Assign a fresh actionId on matching pendingToolCall so retry executes cleanly
          for (const ptc of taskRecord.pendingToolCalls) {
            if (ptc.actionId === unknown.actionId || ptc.id === unknown.callId) {
              ptc.actionId = `act-${ptc.id}-retry-${Date.now()}`;
            }
          }
        }
      }
    }

    const recoveryAfter = await tursoJournal.getWriteRecoveryState(taskRecord.id);
    if (recoveryAfter.unknownWrites.length > 0) {
      const firstUnknown = recoveryAfter.unknownWrites[0];
      const msg = new WriteOutcomeUnknownError(firstUnknown).message;
      await tursoJournal.appendEvent({
        taskId: taskRecord.id,
        eventType: 'outcome_unknown_paused',
        stage: 'outcome_unknown_confirmation_required',
        round: taskRecord.currentRound,
        callId: firstUnknown.callId,
        actionId: firstUnknown.actionId,
        toolName: firstUnknown.toolName,
        payload: {
          unknownWrites: recoveryAfter.unknownWrites,
          message: msg,
        },
      });
      await syncAndSaveTask('awaiting_confirmation', 'outcome_unknown_confirmation_required', {
        errorMessage: msg,
        lastSuccessfulResult: combinedOutput || undefined,
      });
      emitTaskState();
      sendSse(res, 'confirmation_required', {
        taskId: taskRecord.id,
        status: 'awaiting_confirmation',
        unknownWrites: recoveryAfter.unknownWrites,
        message: msg,
      });
      sendSse(res, 'error', {
        taskId: taskRecord.id,
        taskStatus: 'awaiting_confirmation',
        status: 409,
        code: 'WRITE_OUTCOME_UNKNOWN',
        unknownWrites: recoveryAfter.unknownWrites,
        message: msg,
      });
      res.end();
      return;
    }
  }

  await syncAndSaveTask('running', resumedTask ? `resuming_round_${taskRecord.currentRound}` : 'starting');
  emitTaskState();

  const totalUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

  const executeTrackedToolCall = async (
    round: number,
    call: PendingToolCallItem,
  ): Promise<Record<string, unknown>> => {
    const { key, argsHash } = buildToolIdempotencyKey(round, call.name, call.args);
    const actionId = call.actionId?.trim() || `act-${call.id}`;
    const existing = completedMap.get(call.id) ?? completedMap.get(actionId);
    if (existing) {
      sendSse(res, 'step', {
        id: `idemp-${call.id}-${Date.now()}`,
        type: 'thought',
        title: `Idempotent replay: ${call.name}`,
        summary: `Reused saved result from round ${existing.round} (prevented duplicate execution).`,
        timestamp: new Date().toISOString(),
        turn: round,
      });
      return existing.output;
    }

    const ai = getGenAIClient();
    let toolOutput: Record<string, unknown>;
    const newlyModified: string[] = [];
    const newlyCreated: string[] = [];

    if (call.name === 'load_skill') {
      const skillName = String(call.args.name ?? '').trim();
      const found = enabledSkills.find(
        (s) => s.name.toLowerCase() === skillName.toLowerCase(),
      );
      if (!found) {
        throw new Error(`Skill "${skillName}" is not enabled.`);
      }
      loadedSkillNames.add(found.name.toLowerCase());
      sendSse(res, 'step', {
        id: `skill-load-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: 'skill_load',
        title: `SKILL.md loaded: ${found.name}`,
        summary: found.description || 'Activated on demand',
        timestamp: new Date().toISOString(),
        turn: round,
      });
      toolOutput = {
        ok: true,
        name: found.name,
        instructions: found.instructions,
      };
    } else if (call.name === 'update_swarm_state') {
      const phase = String(call.args.phase ?? '').trim();
      const tasks = Array.isArray(call.args.tasks)
        ? call.args.tasks.filter((t): t is string => typeof t === 'string').slice(0, 8)
        : [];
      const note = typeof call.args.note === 'string' ? call.args.note : undefined;
      sendSse(res, 'step', {
        id: `swarm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: 'thought',
        title: `Shadow Swarm: ${phase}`,
        summary: tasks.length > 0 ? tasks.join(' -> ') : note,
        detail: note ? `${tasks.join('\n')}\n\n${note}`.trim() : tasks.join('\n'),
        timestamp: new Date().toISOString(),
        turn: round,
      });
      toolOutput = { ok: true, phase, reviewRejectCount };
    } else if (call.name === 'delegate_subagent') {
      const targetSlug = String(call.args.subagent_id ?? '').trim().toLowerCase();
      const taskText = String(call.args.task ?? '').trim();
      const rawContextText =
        typeof call.args.context === 'string' ? call.args.context.trim() : undefined;
      const subAgent = activeSubAgents.find((sa) => sa.slug === targetSlug);
      if (!subAgent) {
        throw new Error(`Shadow 5 member "${targetSlug}" is not enabled.`);
      }
      if (!taskText) {
        throw new Error('Sub-agent task cannot be empty.');
      }
      if (targetSlug === 'coder' && reviewRejectCount >= MAX_REVIEW_REJECT_LOOPS) {
        const escMsg = `Reviewer rejected changes ${reviewRejectCount} times. Automatic retry cap (2 loops) reached. Stop retrying and escalate directly to the user with the concrete findings and choices.`;
        sendSse(res, 'step', {
          id: `esc-${Date.now()}`,
          type: 'escalation',
          title: 'Escalated to user (2-loop retry cap)',
          summary: escMsg,
          timestamp: new Date().toISOString(),
          turn: round,
        });
        toolOutput = { ok: false, escalated: true, reviewRejectCount, error: escMsg };
      } else {
        const isolatedContext =
          targetSlug === 'reviewer'
            ? `Diff snapshot (blind review; coder thought process removed):\n\n${buildBlindDiffSummary(initialFileSnapshot, fileMap)}`
            : rawContextText;
        const activeSkillObjects = enabledSkills.filter((s) =>
          loadedSkillNames.has(s.name.toLowerCase()),
        );
        sendSse(res, 'status', {
          phase: `Running ${subAgent.name} (isolated)...`,
          round,
        });
        await tursoJournal.appendEvent({
          taskId: taskRecord.id,
          eventType: 'agent_handoff',
          stage: `handoff_start_${targetSlug}`,
          round,
          callId: call.id,
          actionId,
          toolName: call.name,
          modelId: subAgent.modelId ?? requestedId,
          provider: getModelProvider(subAgent.modelId ?? requestedId),
          payload: {
            direction: 'orchestrator_to_subagent',
            subAgentSlug: targetSlug,
            subAgentName: subAgent.name,
            task: taskText,
            context: isolatedContext,
          },
        });
        const subRes = await runSubAgent({
          ai,
          subAgent,
          task: taskText,
          context: isolatedContext,
          workspaceModelId: requestedId,
          rawThinking,
          autoRouteEnabled,
          freeOnlyRouting,
          skills: activeSkillObjects,
          toolOpts: routedToolOpts,
          fileMap,
          res,
          isClientClosed: () => clientClosed,
          parentRound: round,
          timeoutOverrideMs: requestedTimeoutMs,
        });
        await tursoJournal.appendEvent({
          taskId: taskRecord.id,
          eventType: 'agent_handoff',
          stage: `handoff_done_${targetSlug}`,
          round,
          callId: call.id,
          actionId,
          toolName: call.name,
          modelId: subRes.model,
          provider: getModelProvider(subRes.model),
          payload: {
            direction: 'subagent_to_orchestrator',
            subAgentSlug: targetSlug,
            subAgentName: subAgent.name,
            ok: subRes.ok,
            summary: subRes.summary,
            modifiedFiles: subRes.modifiedFiles,
            durationMs: subRes.durationMs,
            error: subRes.error,
          },
        });
        totalUsage.inputTokens += subRes.usage.inputTokens;
        totalUsage.outputTokens += subRes.usage.outputTokens;
        totalUsage.totalTokens += subRes.usage.totalTokens;
        newlyModified.push(...subRes.modifiedFiles);
        newlyCreated.push(...subRes.createdArtifacts);

        let verdict: string | undefined;
        if (targetSlug === 'reviewer' && subRes.ok) {
          verdict = parseReviewerVerdict(subRes.summary);
          if (verdict === 'reject') {
            reviewRejectCount += 1;
            if (reviewRejectCount >= MAX_REVIEW_REJECT_LOOPS) {
              sendSse(res, 'step', {
                id: `esc-rev-${Date.now()}`,
                type: 'escalation',
                title: `Reviewer reject ${reviewRejectCount}/${MAX_REVIEW_REJECT_LOOPS}: Escalating to user`,
                summary: 'Retry cap reached. Do not send back to Coder automatically.',
                timestamp: new Date().toISOString(),
                turn: round,
              });
            }
          }
        }

        toolOutput = {
          ...subRes,
          ...(verdict ? { verdict, reviewRejectCount, retryCapReached: reviewRejectCount >= MAX_REVIEW_REJECT_LOOPS } : {}),
        };
      }
    } else if (call.name === 'run_parallel_subagents') {
      const rawTasks = Array.isArray(call.args.tasks) ? call.args.tasks : [];
      const tasks = rawTasks
        .slice(0, MAX_PARALLEL_SUBAGENTS)
        .filter((t): t is Record<string, unknown> => Boolean(t) && typeof t === 'object');
      if (tasks.length === 0) {
        throw new Error('Provide at least one task for run_parallel_subagents.');
      }
      const activeSkillObjects = enabledSkills.filter((s) =>
        loadedSkillNames.has(s.name.toLowerCase()),
      );
      sendSse(res, 'status', {
        phase: `Running ${tasks.length} Shadow 5 members in parallel...`,
        round,
      });
      const results = await Promise.all(
        tasks.map(async (t) => {
          const targetSlug = String(t.subagent_id ?? '').trim().toLowerCase();
          const taskText = String(t.task ?? '').trim();
          const rawContextText =
            typeof t.context === 'string' ? t.context.trim() : undefined;
          const subAgent = activeSubAgents.find((sa) => sa.slug === targetSlug);
          if (!subAgent || !taskText) {
            return {
              ok: false,
              subAgentId: targetSlug || 'unknown',
              subAgentName: targetSlug || 'Unknown',
              error: !subAgent
                ? `Shadow 5 member "${targetSlug}" is not enabled.`
                : 'Task cannot be empty.',
              summary: '',
              modifiedFiles: [],
              createdArtifacts: [],
              durationMs: 0,
            };
          }
          if (targetSlug === 'coder' && reviewRejectCount >= MAX_REVIEW_REJECT_LOOPS) {
            return {
              ok: false,
              escalated: true,
              subAgentId: targetSlug,
              subAgentName: subAgent.name,
              error: 'Reviewer retry cap (2 loops) reached. Escalate to user.',
              summary: '',
              modifiedFiles: [],
              createdArtifacts: [],
              durationMs: 0,
            };
          }
          const isolatedContext =
            targetSlug === 'reviewer'
              ? `Diff snapshot (blind review; coder thought process removed):\n\n${buildBlindDiffSummary(initialFileSnapshot, fileMap)}`
              : rawContextText;
          await tursoJournal.appendEvent({
            taskId: taskRecord.id,
            eventType: 'agent_handoff',
            stage: `handoff_start_${targetSlug}`,
            round,
            callId: call.id,
            actionId,
            toolName: call.name,
            modelId: subAgent.modelId ?? requestedId,
            provider: getModelProvider(subAgent.modelId ?? requestedId),
            payload: {
              direction: 'orchestrator_to_subagent',
              parallel: true,
              subAgentSlug: targetSlug,
              subAgentName: subAgent.name,
              task: taskText,
              context: isolatedContext,
            },
          });
          const subRes = await runSubAgent({
            ai,
            subAgent,
            task: taskText,
            context: isolatedContext,
            workspaceModelId: requestedId,
            rawThinking,
            autoRouteEnabled,
            freeOnlyRouting,
            skills: activeSkillObjects,
            toolOpts: routedToolOpts,
            fileMap,
            res,
            isClientClosed: () => clientClosed,
            parentRound: round,
            timeoutOverrideMs: requestedTimeoutMs,
          });
          await tursoJournal.appendEvent({
            taskId: taskRecord.id,
            eventType: 'agent_handoff',
            stage: `handoff_done_${targetSlug}`,
            round,
            callId: call.id,
            actionId,
            toolName: call.name,
            modelId: subRes.model,
            provider: getModelProvider(subRes.model),
            payload: {
              direction: 'subagent_to_orchestrator',
              parallel: true,
              subAgentSlug: targetSlug,
              subAgentName: subAgent.name,
              ok: subRes.ok,
              summary: subRes.summary,
              modifiedFiles: subRes.modifiedFiles,
              durationMs: subRes.durationMs,
              error: subRes.error,
            },
          });
          totalUsage.inputTokens += subRes.usage.inputTokens;
          totalUsage.outputTokens += subRes.usage.outputTokens;
          totalUsage.totalTokens += subRes.usage.totalTokens;
          newlyModified.push(...subRes.modifiedFiles);
          newlyCreated.push(...subRes.createdArtifacts);
          return subRes;
        }),
      );
      toolOutput = {
        ok: results.every((r) => r.ok),
        count: results.length,
        results,
      };
    } else {
      const testWriteDelayMs = Number(process.env.PHASE4_TEST_WRITE_DELAY_MS ?? 0);
      const guarded = await runWithWriteOnceGuard({
        taskId: taskRecord.id,
        round,
        callId: call.id,
        actionId,
        name: call.name,
        args: call.args,
        journal: tursoJournal,
        getCurrentContent: () => {
          if (typeof call.args.path !== 'string') return undefined;
          const sanitized = sanitizeProjectPath(call.args.path);
          return sanitized ? fileMap.get(sanitized)?.content : fileMap.get(call.args.path.trim())?.content;
        },
        completedWriteSet,
        completedWriteOutputs,
        onBeforeExecuteAfterIntent:
          testWriteDelayMs > 0
            ? async () => {
                await sleep(testWriteDelayMs);
              }
            : undefined,
        execute: () =>
          executeWorkspaceTool({
            callName: call.name,
            args: call.args,
            fileMap,
            toolOpts: routedToolOpts,
            res,
          }),
      });
      if (guarded.replayed) {
        sendSse(res, 'step', {
          id: `write-once-${call.id}-${Date.now()}`,
          type: 'thought',
          title: `Write-once guard: ${call.name}`,
          summary: `Skipped duplicate completed write (${guarded.writeKey}) after timeout/retry.`,
          timestamp: new Date().toISOString(),
          turn: round,
        });
      }
      toolOutput = guarded.output;
      newlyModified.push(...guarded.modifiedFiles);
      newlyCreated.push(...guarded.createdArtifacts);
    }

    for (const f of newlyModified) modifiedSet.add(f);
    for (const a of newlyCreated) artifactSet.add(a);

    if (call.name !== 'write_project_file' && call.name !== 'delete_project_file' && call.name !== 'generate_pdf_report') {
      await tursoJournal.appendEvent({
        taskId: taskRecord.id,
        eventType: 'tool_result',
        round,
        callId: call.id,
        actionId,
        toolName: call.name,
        payload: {
          args: call.args,
          ok: toolOutput.ok !== false,
          output: toolOutput,
          modifiedFiles: newlyModified,
          createdArtifacts: newlyCreated,
        },
      });
    }

    if (toolOutput.ok !== false) {
      const record: CompletedToolCallRecord = {
        key,
        callId: call.id,
        actionId,
        round,
        name: call.name,
        argsHash,
        output: toolOutput,
        modifiedFiles: newlyModified,
        createdArtifacts: newlyCreated,
        completedAt: new Date().toISOString(),
      };
      completedMap.set(call.id, record);
      completedMap.set(actionId, record);
      taskRecord.completedToolCalls.push(record);
      await syncAndSaveTask('running', `completed_${call.name}`, {
        lastSuccessfulResult: `${call.name} completed at round ${round}`,
      });
    }

    return toolOutput;
  };

  let activeRoundCallStartedAt: string | undefined;

  try {
    const ai = getGenAIClient();

    if (resumedTask) {
      sendSse(res, 'step', {
        id: `resume-${Date.now()}`,
        type: 'task_state',
        title: `Resuming task (${taskRecord.completedToolCalls.length} completed tool${taskRecord.completedToolCalls.length === 1 ? '' : 's'} preserved)`,
        summary: `Continuing from round ${taskRecord.currentRound} (stage: ${taskRecord.stage}). Already-completed file writes are skipped idempotently.`,
        timestamp: new Date().toISOString(),
        turn: taskRecord.currentRound,
      });
      // Sync any files already saved in the checkpoint back to client editor
      for (const fPath of taskRecord.modifiedFiles) {
        const entry = fileMap.get(fPath);
        if (entry) {
          sendSse(res, 'file_write', {
            path: entry.path,
            content: entry.content,
            language: entry.language,
            updatedAt: new Date().toISOString(),
            source: 'agent',
          });
        }
      }
      if (combinedOutput) {
        sendSse(res, 'text', { text: combinedOutput });
      }
    } else if (engineMode === 'model') {
      sendSse(res, 'step', {
        id: `mcp-route-${Date.now()}`,
        type: 'mcp_route',
        title: dynamicMcpRouting ? 'Dynamic MCP router' : 'All enabled MCPs attached',
        summary: `Active: ${routedMcpNames.length ? routedMcpNames.join(', ') : 'none'}${skippedMcpNames.length ? ` | Skipped: ${skippedMcpNames.join(', ')}` : ''}`,
        timestamp: new Date().toISOString(),
        turn: 0,
      });

      if (preMatchedSkills.length > 0) {
        sendSse(res, 'step', {
          id: `skills-${Date.now()}`,
          type: 'skill_load',
          title: `Progressive disclosure: ${preMatchedSkills.length} ${preMatchedSkills.length === 1 ? 'skill' : 'skills'} activated`,
          summary: preMatchedSkills.map((s) => s.name).join(' | '),
          timestamp: new Date().toISOString(),
          turn: 0,
        });
      } else if (enabledSkills.length > 0) {
        sendSse(res, 'step', {
          id: `skills-cat-${Date.now()}`,
          type: 'thought',
          title: `Skills catalog ready (${enabledSkills.length})`,
          summary: 'Metadata only; full SKILL.md loads on demand via load_skill.',
          timestamp: new Date().toISOString(),
          turn: 0,
        });
      }
    }

    if (!resumedTask && activeSubAgents.length > 0) {
      sendSse(res, 'step', {
        id: `roster-${Date.now()}`,
        type: 'thought',
        title: `Orchestrator: ${effectiveOrchestratorId} (${taskComplexity.level})`,
        summary: `${taskComplexity.reason} Lineup: ${activeSubAgents.map((sa) => `${sa.name} -> ${sa.resolvedModelId}`).join(', ')}`,
        timestamp: new Date().toISOString(),
        turn: 0,
      });
    }

    // Complete any unfinished pendingToolCalls saved before an interruption
    let startRound = Math.max(1, taskRecord.currentRound);
    if (resumedTask && taskRecord.pendingToolCalls.length > 0) {
      const resumedResults: Array<{
        type: 'function_result';
        call_id: string;
        name: string;
        result: string;
      }> = [];
      for (const call of taskRecord.pendingToolCalls) {
        let toolOutput: Record<string, unknown>;
        try {
          toolOutput = await executeTrackedToolCall(startRound, call);
        } catch (toolErr) {
          if (toolErr instanceof WriteOutcomeUnknownError) throw toolErr;
          toolOutput = {
            ok: false,
            error: toolErr instanceof Error ? toolErr.message : String(toolErr),
          };
        }
        const serialized = JSON.stringify(toolOutput);
        sendSse(res, 'step', {
          id: `fn-res-${call.id}`,
          type: 'function_result',
          title: `Result: ${call.name}`,
          summary: toolOutput.ok ? 'Completed' : String(toolOutput.error ?? 'Error'),
          resultPreview: serialized.slice(0, 500),
          timestamp: new Date().toISOString(),
          turn: startRound,
        });
        resumedResults.push({
          type: 'function_result',
          call_id: call.id,
          name: call.name,
          result: serialized,
        });
        openAiMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.name,
          content: serialized.slice(0, 12_000),
        });
      }
      pendingInput = resumedResults;
      taskRecord.pendingToolCalls = [];
      startRound += 1;
      taskRecord.currentRound = startRound;
      await syncAndSaveTask('running', `resumed_pending_tools_round_${startRound}`);
    }

    const maxRounds = engineMode === 'agent' ? 1 : MAX_TOOL_ROUNDS;

    for (let round = startRound; round <= maxRounds; round++) {
      if (clientClosed) break;

      taskRecord.currentRound = round;
      providerState = {
        ...providerState,
        geminiHistory: appendPendingInputToGeminiHistory(providerState.geminiHistory, pendingInput),
      };
      await syncAndSaveTask('running', `calling_model_round_${round}`);
      emitTaskState();

      const payload: Record<string, unknown> =
        engineMode === 'agent'
          ? {
              agent: requestedId,
              input: pendingInput,
              environment: 'remote',
            }
          : {
              model: effectiveOrchestratorId,
              input: pendingInput,
              tools,
            };

      // Send system_instruction on initial interaction or stateless Gemini rebuild
      if (engineMode === 'model' && (!providerState.interactionId || providerState.needsStatelessGeminiRebuild)) {
        payload.system_instruction = buildCurrentSystemInstruction();
      }

      if (engineMode === 'model') {
        const genConfig: Record<string, unknown> = {};
        if (resolvedThinking) genConfig.thinking_level = resolvedThinking;
        if (persona?.maxOutputTokens) genConfig.max_output_tokens = persona.maxOutputTokens;
        if (typeof persona?.temperature === 'number' && supportsSamplingParams(effectiveOrchestratorId)) {
          genConfig.temperature = persona.temperature;
        }
        if (Object.keys(genConfig).length > 0) {
          payload.generation_config = genConfig;
        }
      }
      if (providerState.interactionId && !providerState.needsStatelessGeminiRebuild) {
        payload.previous_interaction_id = providerState.interactionId;
      }

      sendSse(res, 'status', {
        phase:
          engineMode === 'agent'
            ? `Running ${requestedId} in remote sandbox...`
            : round === 1
              ? `Running ${effectiveOrchestratorId}...`
              : `Applying tool results (step ${round})`,
        round,
      });

      activeRoundCallStartedAt = new Date().toISOString();

      const interaction = await callModelWithBackoffAndFallback({
        ai,
        candidates: orchestratorCandidates,
        basePayload: payload,
        engineMode,
        rawThinking,
        systemInstruction: buildCurrentSystemInstruction(),
        pendingInput,
        priorOutput: combinedOutput,
        openAiMessages,
        geminiHistory: providerState.geminiHistory,
        needsStatelessGeminiRebuild: providerState.needsStatelessGeminiRebuild,
        timeoutOverrideMs: requestedTimeoutMs,
        tools,
        persona,
        res,
        round,
        label: `Shadow Swarm (${rawThinking})`,
        isClientClosed: () => clientClosed,
        onDebugRawRound:
          req.body?.debugRawTelemetry === true
            ? (debugInfo) => {
                sendSse(res, 'debug_raw_round', debugInfo);
              }
            : undefined,
      });

      if (interaction.openAiAssistantMsg) {
        openAiMessages.push(interaction.openAiAssistantMsg);
      }
      const usedProvider = getModelProvider(interaction.modelUsed);
      if (Array.isArray(pendingInput) && pendingInput.some((p) => (p as { type?: string })?.type === 'function_result')) {
        // Prior round's function_result was delivered and answered by the model;
        // acknowledge that round so future intentional identical writes in new turns are not skipped.
        await tursoJournal.appendEvent({
          taskId: taskRecord.id,
          eventType: 'round_acknowledged',
          stage: `round_${round}_acknowledged`,
          round: Math.max(1, round - 1),
          modelId: interaction.modelUsed || lastModelUsed,
          provider: usedProvider,
          payload: { acknowledgedBeforeRound: round },
        });
      }
      if (interaction.thoughtSignatures?.length && usedProvider === 'google') {
        taskRecord.thoughtSignatures = [
          ...(taskRecord.thoughtSignatures ?? []),
          ...interaction.thoughtSignatures,
        ].slice(-40);
      }
      const roundTextPreview =
        extractModelOutputText(Array.isArray(interaction.steps) ? interaction.steps : []) ||
        interaction.output_text ||
        '';
      providerState = applyProviderTurnTransition({
        state: providerState,
        provider: usedProvider,
        interactionId: interaction.id,
        steps: interaction.steps,
        outputText: roundTextPreview,
      });
      if (interaction.modelUsed) {
        lastModelUsed = interaction.modelUsed;
      }
      if (interaction.fallbackReason) {
        lastFallbackReason = interaction.fallbackReason;
      }

      if (interaction.usage) {
        totalUsage.inputTokens += Number(interaction.usage.total_input_tokens ?? 0);
        totalUsage.outputTokens += Number(interaction.usage.total_output_tokens ?? 0);
        totalUsage.totalTokens += Number(interaction.usage.total_tokens ?? 0);
      }

      const steps = Array.isArray(interaction.steps) ? interaction.steps : [];
      const pendingCalls: PendingToolCallItem[] = [];

      for (const step of steps) {
        const stepType = String(step.type ?? '');
        const timestamp = new Date().toISOString();

        if (stepType === 'thought') {
          const text = parseStepText(step);
          if (text) {
            sendSse(res, 'step', {
              id: `thought-${round}-${Math.random().toString(36).slice(2, 8)}`,
              type: 'thought',
              title: 'Reasoning',
              summary: text.slice(0, 180),
              detail: text,
              timestamp,
              turn: round,
            });
          }
        } else if (stepType === 'google_search_call') {
          const args = (step.arguments ?? {}) as Record<string, unknown>;
          sendSse(res, 'step', {
            id: `gsearch-call-${round}-${Math.random().toString(36).slice(2, 8)}`,
            type: 'google_search_call',
            title: 'Web search',
            summary: Array.isArray(args.queries)
              ? args.queries.join(', ')
              : typeof args.query === 'string'
                ? args.query
                : 'Searching Google',
            args,
            timestamp,
            turn: round,
          });
        } else if (stepType === 'google_search_result') {
          const resultRaw = step.result;
          const preview =
            typeof resultRaw === 'string'
              ? resultRaw.slice(0, 400)
              : JSON.stringify(resultRaw ?? '').slice(0, 400);
          sendSse(res, 'step', {
            id: `gsearch-res-${round}-${Math.random().toString(36).slice(2, 8)}`,
            type: 'google_search_result',
            title: 'Search results received',
            resultPreview: preview,
            timestamp,
            turn: round,
          });
        } else if (stepType === 'url_context_call') {
          const args = (step.arguments ?? {}) as Record<string, unknown>;
          sendSse(res, 'step', {
            id: `url-call-${round}-${Math.random().toString(36).slice(2, 8)}`,
            type: 'url_context_call',
            title: 'Reading URL',
            summary: Array.isArray(args.urls)
              ? args.urls.join(', ')
              : typeof args.url === 'string'
                ? args.url
                : 'Fetching webpage context',
            args,
            timestamp,
            turn: round,
          });
        } else if (stepType === 'url_context_result') {
          sendSse(res, 'step', {
            id: `url-res-${round}-${Math.random().toString(36).slice(2, 8)}`,
            type: 'url_context_result',
            title: 'Webpage content loaded',
            timestamp,
            turn: round,
          });
        } else if (stepType === 'function_call') {
          const callId = String(
            step.id ?? `call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          );
          const actionId = `act-${callId}`;
          const name = String(step.name ?? '');
          const args = (step.arguments && typeof step.arguments === 'object'
            ? step.arguments
            : {}) as Record<string, unknown>;
          pendingCalls.push({ id: callId, actionId, name, args });

          sendSse(res, 'step', {
            id: `fn-call-${callId}`,
            type: 'function_call',
            title: name,
            summary:
              typeof args.subagent_id === 'string'
                ? `${args.subagent_id}: ${String(args.task ?? '').slice(0, 80)}`
                : Array.isArray(args.tasks)
                  ? `${args.tasks.length} sub-agents in parallel`
                  : typeof args.path === 'string'
                    ? args.path
                    : typeof args.repo === 'string'
                      ? `${args.owner}/${args.repo}`
                      : typeof args.query === 'string'
                        ? args.query
                        : undefined,
            args,
            timestamp,
            turn: round,
          });
        }
      }

      const roundText = extractModelOutputText(steps) || interaction.output_text || '';
      if (roundText) {
        combinedOutput = combinedOutput ? `${combinedOutput}\n\n${roundText}` : roundText;
        sendSse(res, 'text', { text: combinedOutput });
      }

      if (pendingCalls.length === 0) {
        const finalMetric = buildRoundMetricRecord({
          round,
          modelId: interaction.modelUsed || lastModelUsed,
          provider: usedProvider,
          startedAt: interaction.metrics?.startedAt ?? activeRoundCallStartedAt ?? new Date().toISOString(),
          completedAt: interaction.metrics?.completedAt ?? new Date().toISOString(),
          firstTokenMs: interaction.metrics?.firstTokenMs ?? null,
          completionMs: interaction.metrics?.completionMs ?? 0,
          retries: interaction.metrics?.retries ?? 0,
          backoffMs: interaction.metrics?.backoffMs ?? 0,
          toolTimeMs: 0,
          thinkingTokens: interaction.metrics?.thinkingTokens ?? Number(interaction.usage?.total_thought_tokens ?? 0),
          timeoutMs: interaction.metrics?.timeoutMs ?? getModelTimeoutMs(interaction.modelUsed || lastModelUsed, requestedTimeoutMs),
          timedOut: false,
        });
        roundMetrics.push(finalMetric);
        console.info('[round-metrics]', JSON.stringify(finalMetric));
        sendSse(res, 'round_metrics', finalMetric);
        break;
      }

      taskRecord.pendingToolCalls = [...pendingCalls];
      await tursoJournal.appendEvent({
        taskId: taskRecord.id,
        eventType: 'pending_actions_staged',
        stage: `executing_tools_round_${round}`,
        round,
        modelId: interaction.modelUsed || lastModelUsed,
        provider: usedProvider,
        payload: {
          pendingActions: pendingCalls.map((c) => ({
            callId: c.id,
            actionId: c.actionId,
            toolName: c.name,
            args: c.args,
          })),
        },
      });
      await syncAndSaveTask('running', `executing_tools_round_${round}`);
      emitTaskState();

      const functionResults: Array<{
        type: 'function_result';
        call_id: string;
        name: string;
        result: string;
      }> = [];

      const toolPhaseStart = Date.now();
      for (const call of pendingCalls) {
        let toolOutput: Record<string, unknown>;
        try {
          toolOutput = await executeTrackedToolCall(round, call);
        } catch (toolErr) {
          if (toolErr instanceof WriteOutcomeUnknownError) throw toolErr;
          toolOutput = {
            ok: false,
            error: toolErr instanceof Error ? toolErr.message : String(toolErr),
          };
        }

        const serialized = JSON.stringify(toolOutput);
        sendSse(res, 'step', {
          id: `fn-res-${call.id}`,
          type: 'function_result',
          title: `Result: ${call.name}`,
          summary: toolOutput.ok ? 'Completed' : String(toolOutput.error ?? 'Error'),
          resultPreview: serialized.slice(0, 500),
          timestamp: new Date().toISOString(),
          turn: round,
        });

        functionResults.push({
          type: 'function_result',
          call_id: call.id,
          name: call.name,
          result: serialized,
        });
        openAiMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.name,
          content: serialized.slice(0, 12_000),
        });
      }
      const toolTimeMs = Date.now() - toolPhaseStart;

      const roundMetric = buildRoundMetricRecord({
        round,
        modelId: interaction.modelUsed || lastModelUsed,
        provider: usedProvider,
        startedAt: interaction.metrics?.startedAt ?? activeRoundCallStartedAt ?? new Date().toISOString(),
        completedAt: new Date().toISOString(),
        firstTokenMs: interaction.metrics?.firstTokenMs ?? null,
        completionMs: interaction.metrics?.completionMs ?? 0,
        retries: interaction.metrics?.retries ?? 0,
        backoffMs: interaction.metrics?.backoffMs ?? 0,
        toolTimeMs,
        thinkingTokens: interaction.metrics?.thinkingTokens ?? Number(interaction.usage?.total_thought_tokens ?? 0),
        timeoutMs: interaction.metrics?.timeoutMs ?? getModelTimeoutMs(interaction.modelUsed || lastModelUsed, requestedTimeoutMs),
        timedOut: false,
      });
      roundMetrics.push(roundMetric);
      console.info('[round-metrics]', JSON.stringify(roundMetric));
      sendSse(res, 'round_metrics', roundMetric);

      pendingInput = functionResults;
      taskRecord.pendingToolCalls = [];
      taskRecord.currentRound = round + 1;
      await syncAndSaveTask('running', `awaiting_round_${round + 1}`, {
        lastSuccessfulResult: combinedOutput || `Completed ${pendingCalls.length} tool call(s) at round ${round}`,
      });
    }

    if (clientClosed) {
      await syncAndSaveTask('recoverable', `interrupted_at_round_${taskRecord.currentRound}`, {
        errorMessage: 'Stream connection closed before completion; task saved for resume.',
        lastSuccessfulResult: combinedOutput || undefined,
      });
      return;
    }

    await syncAndSaveTask('completed', 'completed', {
      lastSuccessfulResult: combinedOutput || 'Completed.',
    });
    emitTaskState();

    const usedIdentity = classifyModelIdentity(lastModelUsed);
    sendSse(res, 'done', {
      taskId: taskRecord.id,
      taskStatus: 'completed',
      interactionId: providerState.interactionId,
      text: combinedOutput,
      usage: totalUsage.totalTokens > 0 ? totalUsage : undefined,
      requestedModel: requestedId,
      modelUsed: lastModelUsed,
      provider: getModelProvider(lastModelUsed),
      modelClass: usedIdentity.kind,
      modelClassLabel: usedIdentity.label,
      substituted: lastModelUsed !== requestedId,
      fallbackReason: lastModelUsed !== requestedId ? lastFallbackReason : undefined,
      roundMetrics,
      succeeded: true,
    });
  } catch (err) {
    if (err instanceof WriteOutcomeUnknownError) {
      const unknownWrites = (await tursoJournal.getWriteRecoveryState(taskRecord.id)).unknownWrites;
      await tursoJournal.appendEvent({
        taskId: taskRecord.id,
        eventType: 'outcome_unknown_paused',
        stage: 'outcome_unknown_confirmation_required',
        round: taskRecord.currentRound,
        callId: err.unknownIntent.callId,
        actionId: err.unknownIntent.actionId,
        toolName: err.unknownIntent.toolName,
        payload: { unknownWrites, message: err.message },
      });
      await syncAndSaveTask('awaiting_confirmation', 'outcome_unknown_confirmation_required', {
        errorMessage: err.message,
        lastSuccessfulResult: combinedOutput || undefined,
      });
      emitTaskState();
      sendSse(res, 'confirmation_required', {
        taskId: taskRecord.id,
        status: 'awaiting_confirmation',
        unknownWrites,
        message: err.message,
      });
      sendSse(res, 'error', {
        taskId: taskRecord.id,
        taskStatus: 'awaiting_confirmation',
        status: 409,
        code: 'WRITE_OUTCOME_UNKNOWN',
        unknownWrites,
        message: err.message,
      });
      return;
    }

    const formatted = formatApiError(err);
    const timedOut = err instanceof ModelTimeoutError || isTimeoutError(err);
    const failedModelId = lastModelUsed || requestedId;
    const failedMetric = buildRoundMetricRecord({
      round: taskRecord.currentRound,
      modelId: failedModelId,
      provider: getModelProvider(failedModelId),
      startedAt: activeRoundCallStartedAt ?? new Date().toISOString(),
      completedAt: new Date().toISOString(),
      firstTokenMs: null,
      completionMs: timedOut
        ? (err instanceof ModelTimeoutError ? err.timeoutMs : getModelTimeoutMs(failedModelId, requestedTimeoutMs))
        : 0,
      retries: 0,
      backoffMs: 0,
      toolTimeMs: 0,
      thinkingTokens: 0,
      timeoutMs: getModelTimeoutMs(failedModelId, requestedTimeoutMs),
      timedOut,
    });
    roundMetrics.push(failedMetric);
    console.info('[round-metrics]', JSON.stringify(failedMetric));
    sendSse(res, 'round_metrics', failedMetric);

    const isQuotaWait =
      err instanceof ProviderUnavailableError || formatted.status === 429 || isRateLimitOrQuotaError(err);
    const waitUntil =
      (err as { waitUntil?: string } | null)?.waitUntil ??
      (formatted.retryAfterSec
        ? new Date(Date.now() + formatted.retryAfterSec * 1000).toISOString()
        : undefined);
    const recoveryStatus: PersistedTaskStatus = isQuotaWait ? 'waiting_for_provider' : 'recoverable';
    if (!(err instanceof DurableStoreError)) {
      await syncAndSaveTask(
        recoveryStatus,
        isQuotaWait
          ? 'waiting_for_provider_quota'
          : timedOut
            ? `timed_out_at_round_${taskRecord.currentRound}`
            : `paused_at_round_${taskRecord.currentRound}`,
        {
          waitUntil,
          retryAfterSec: formatted.retryAfterSec,
          errorMessage: formatted.message,
          lastSuccessfulResult: combinedOutput || undefined,
        },
      );
    }
    emitTaskState();
    sendSse(res, 'error', {
      taskId: taskRecord.id,
      taskStatus: recoveryStatus,
      waitUntil,
      retryAfterSec: formatted.retryAfterSec,
      status: formatted.status,
      code: formatted.code,
      timedOut,
      message: formatted.message,
    });
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

async function startServer(): Promise<void> {
  try {
    await loadTasks();
    console.log(`[turso] Loaded ${taskStore.size} durable task snapshot(s).`);
  } catch (err) {
    console.warn(
      `[turso] Durable store unavailable at startup (writes will return HTTP 503): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  // Return JSON 404 for any unmatched /api route instead of falling through to SPA HTML.
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  const isProd = process.env.NODE_ENV === 'production';

  if (isProd) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(503).send('Application build not found.');
      }
    });
  } else {
    // Serve a WebSocket-free Vite client shim in dev middleware mode so CSS
    // injection continues to work without failing wss://:24678 connections.
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.send(`const sheetsMap = new Map();
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + hash;
}
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    decline() {},
    on() {},
    off() {},
    send() {},
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: process.env.DISABLE_HMR === 'true' ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`IKECodespace server listening on http://localhost:${PORT}`);
  });
  server.on('error', (err) => {
    console.error(`Failed to bind server on port ${PORT}:`, err);
    process.exit(1);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
