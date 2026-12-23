import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const DEFAULT_MODEL_NAME = 'gemini-helium';
const MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,78}$/;
const ALLOWED_THINKING_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);
const MAX_TOOL_ROUNDS = 8;
const MAX_SUBAGENT_ROUNDS = 5;
const MAX_SUBAGENTS = 10;
const MAX_PARALLEL_SUBAGENTS = 4;
const MAX_PROJECT_FILES = 80;
const MAX_FILE_CHARS = 120_000;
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

const BASE_SYSTEM_INSTRUCTION = `You are IKECodespace, a real coding and research agent operating inside an interactive multi-file workspace.

Core Coding Tools (always available for your project):
- list_project_files: Inspect the project directory tree and file sizes.
- read_project_file: Read the full contents of a file in the project.
- write_project_file: Create or overwrite a file in the project. Always write complete, working, clean code (never placeholders).
- delete_project_file: Delete a file from the project.
- search_project_files: Search across all project files for a keyword or snippet.

Connector Tools (available when enabled by the user):
- google_search: Search the live web.
- url_context: Read and analyze public web URLs.
- fetch_hacker_news_top: Read live stories from the official Hacker News API.
- github_fetch_repo: Fetch public repository metadata and files from GitHub (owner/repo).
- call_http_connector: Perform a safe read-only GET request to an enabled custom public JSON API connector.
- generate_pdf_report: Render and save a real formatted downloadable PDF document.

Guidelines:
- When asked to build or modify an app, feature, or script, inspect existing files first with list_project_files/read_project_file if helpful, then apply complete edits using write_project_file.
- The user's live HTML/CSS/JS preview runs index.html (with linked styles.css and app.js automatically inlined in the sandbox).
- Never fabricate Hacker News stories, GitHub repo files, API outputs, or file paths.
- Keep final responses concise and clear, listing the exact files you created or modified.`;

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
  instructions: string;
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

function isSafePublicUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http and https URLs are allowed.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    throw new Error('Private, loopback, and metadata addresses are blocked.');
  }
  return parsed;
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

const GITHUB_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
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
  if (!GITHUB_SEGMENT_RE.test(owner) || !GITHUB_SEGMENT_RE.test(repo)) {
    throw new Error('Invalid GitHub owner or repository name.');
  }

  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'IKECodespace/1.0',
  };

  const metaRes = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
    headers,
    signal: AbortSignal.timeout(10000),
  });
  if (!metaRes.ok) {
    throw new Error(
      metaRes.status === 404
        ? `GitHub repository "${owner}/${repo}" not found or private.`
        : `GitHub API returned HTTP ${metaRes.status}.`,
    );
  }
  const meta = (await metaRes.json()) as {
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

  const listRes = await fetch(contentsUrl, {
    headers,
    signal: AbortSignal.timeout(10000),
  });
  if (!listRes.ok) {
    throw new Error(`Could not list repository files (HTTP ${listRes.status}).`);
  }
  const entries = (await listRes.json()) as Array<{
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
      const fRes = await fetch(entry.download_url!, {
        headers: { 'User-Agent': 'IKECodespace/1.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (!fRes.ok) continue;
      const content = await fRes.text();
      const safePath = sanitizeProjectPath(`repos/${repo}/${entry.path}`);
      files.push({
        path: safePath,
        content: content.slice(0, MAX_FILE_CHARS),
        language: detectLanguage(safePath),
      });
    } catch {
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

function buildSystemInstruction(
  skills: SkillInput[],
  customConnectors: CustomHttpConnectorInput[],
  subAgents: SubAgentInput[] = [],
): string {
  let instruction = BASE_SYSTEM_INSTRUCTION;

  if (subAgents.length > 0) {
    instruction += `\n\n## Available Sub-Agents
You are the Coordinator agent. You can delegate focused subtasks to specialized sub-agents using:
- delegate_subagent: Run one sub-agent sequentially (e.g., have "coder" update files, then "reviewer" audit them; or have "researcher" gather live facts, then "writer" compile a PDF).
- run_parallel_subagents: Run up to ${MAX_PARALLEL_SUBAGENTS} independent sub-agents concurrently when tasks do not depend on each other.

Active sub-agent roster:\n`;
    for (const sa of subAgents) {
      const perms = sa.toolPermissions.length > 0 ? sa.toolPermissions.join(', ') : 'none';
      const modelNote = sa.modelId ? ` | model: ${sa.modelId}` : '';
      instruction += `- id: "${sa.slug}" | name: "${sa.name}" | tools: [${perms}]${modelNote}: ${sa.description}\n`;
    }
    instruction += `\nWhen a user explicitly names a sub-agent or asks for a multi-step workflow (research + report, code + review, parallel investigations), delegate to the right sub-agents. For quick single-file lookups or simple direct edits, you may handle them directly or delegate to Coder.`;
  }

  if (skills.length > 0) {
    instruction += '\n\n## Active Workspace Skills\nFollow all enabled skill instructions below:\n';
    for (const skill of skills.slice(0, 12)) {
      instruction += `\n### Skill: ${skill.name}\n${skill.instructions.slice(0, 3000)}\n`;
    }
  }

  if (customConnectors.length > 0) {
    instruction += '\n\n## Enabled Custom API Connectors\n';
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
  let instruction = `You are the "${subAgent.name}" sub-agent (id: "${subAgent.slug}") inside IKECodespace, working on a focused subtask delegated by the Coordinator agent.

Role summary: ${subAgent.description}

Role instructions:
${subAgent.instructions}

Workspace notes:
- All project file tools operate on the shared live workspace. Changes you write are immediately visible to the user, the live preview (index.html + styles.css + app.js), and subsequent sub-agents.
- Never fabricate tool results, URLs, stories, or file contents.
- Return a concise, structured result directly addressing your assigned subtask.`;

  if (skills.length > 0) {
    instruction += '\n\n## Active Workspace Skills\n';
    for (const skill of skills.slice(0, 8)) {
      instruction += `\n### ${skill.name}\n${skill.instructions.slice(0, 1500)}\n`;
    }
  }

  if (
    subAgent.toolPermissions.includes('custom_http') &&
    customConnectors.length > 0
  ) {
    instruction += '\n\n## Enabled Custom API Connectors\n';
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

  // Only Coordinator gets delegation tools (no recursive sub-agent spawning)
  if (!allowedPerms && subAgents.length > 0) {
    const slugs = subAgents.map((sa) => sa.slug);
    tools.push(
      {
        type: 'function',
        name: 'delegate_subagent',
        description:
          'Delegate a single focused subtask to a specialized sub-agent. Shares the live workspace files.',
        parameters: {
          type: 'object',
          properties: {
            subagent_id: {
              type: 'string',
              enum: slugs,
              description: 'Slug ID of the sub-agent to invoke.',
            },
            task: {
              type: 'string',
              description: 'Clear, self-contained instructions for the sub-agent.',
            },
            context: {
              type: 'string',
              description: 'Optional notes, research output, or constraints to pass along.',
            },
          },
          required: ['subagent_id', 'task'],
        },
      },
      {
        type: 'function',
        name: 'run_parallel_subagents',
        description: `Run up to ${MAX_PARALLEL_SUBAGENTS} independent sub-agent tasks in parallel and collect all results.`,
        parameters: {
          type: 'object',
          properties: {
            tasks: {
              type: 'array',
              description: `List of 1 to ${MAX_PARALLEL_SUBAGENTS} independent sub-agent tasks to run concurrently.`,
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
    const safeUrl = isSafePublicUrl(joined);
    const upstream = await fetch(safeUrl.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json, text/plain;q=0.9',
        'User-Agent': 'IKECodespace/1.0',
      },
      signal: AbortSignal.timeout(8000),
    });
    const bodyText = await upstream.text();
    return {
      output: {
        ok: upstream.ok,
        status: upstream.status,
        connector: conn.name,
        dataPreview: bodyText.slice(0, 4000),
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
  skills: SkillInput[];
  toolOpts: ToolRuntimeOptions;
  fileMap: Map<string, ProjectFileEntry>;
  res: Response;
  isClientClosed: () => boolean;
  parentRound: number;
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
    skills,
    toolOpts,
    fileMap,
    res,
    isClientClosed,
    parentRound,
  } = params;

  const startedAt = Date.now();
  const instanceId = `${subAgent.slug}-${startedAt}-${Math.random().toString(36).slice(2, 6)}`;
  const modelId =
    subAgent.modelId && MODEL_ID_RE.test(subAgent.modelId)
      ? subAgent.modelId
      : workspaceModelId;
  const resolvedThinking = resolveThinkingLevel(modelId, rawThinking);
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

  sendSse(res, 'step', {
    id: `sa-start-${instanceId}`,
    type: 'subagent_start',
    title: `${subAgent.name} started`,
    summary: task.slice(0, 180),
    detail: context ? `Task:\n${task}\n\nContext:\n${context}` : task,
    timestamp: new Date().toISOString(),
    turn: parentRound,
    subAgentId: instanceId,
    subAgentName: subAgent.name,
    subAgentModel: modelId,
  });

  try {
    let interactionId: string | undefined;
    let pendingInput: unknown = context ? `Task:\n${task}\n\nContext:\n${context}` : task;
    let combinedOutput = '';

    for (let round = 1; round <= MAX_SUBAGENT_ROUNDS; round++) {
      if (isClientClosed()) break;

      const payload: Record<string, unknown> = {
        model: modelId,
        input: pendingInput,
        system_instruction: systemInstruction,
      };
      if (tools.length > 0) {
        payload.tools = tools;
      }
      if (resolvedThinking) {
        payload.generation_config = { thinking_level: resolvedThinking };
      }
      if (interactionId) {
        payload.previous_interaction_id = interactionId;
      }

      const interaction = (await ai.interactions.create(
        payload as Parameters<typeof ai.interactions.create>[0],
      )) as unknown as {
        id?: string;
        output_text?: string;
        steps?: Array<Record<string, unknown>>;
        usage?: {
          total_input_tokens?: number;
          total_output_tokens?: number;
          total_tokens?: number;
        };
      };

      if (interaction.id) interactionId = interaction.id;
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
      }

      pendingInput = functionResults;
    }

    const durationMs = Date.now() - startedAt;
    const finalSummary = combinedOutput.trim() || 'Completed without text output.';

    sendSse(res, 'step', {
      id: `sa-done-${instanceId}`,
      type: 'subagent_done',
      title: `${subAgent.name} completed`,
      summary: finalSummary.slice(0, 180),
      detail: finalSummary,
      timestamp: new Date().toISOString(),
      turn: parentRound,
      subAgentId: instanceId,
      subAgentName: subAgent.name,
      subAgentModel: modelId,
      durationMs,
      tokens: usage.totalTokens > 0 ? usage.totalTokens : undefined,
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

function formatApiError(err: unknown): { status: number; message: string } {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const statusCandidate =
    (err as { status?: number; statusCode?: number } | null)?.status ??
    (err as { status?: number; statusCode?: number } | null)?.statusCode;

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

  if (rawMessage.includes('RESOURCE_EXHAUSTED') || statusCandidate === 429) {
    return {
      status: 429,
      message:
        'Rate limit or free-tier quota reached for Gemini Helium. Please wait a moment and retry.',
    };
  }

  return {
    status:
      typeof statusCandidate === 'number' && statusCandidate >= 400
        ? statusCandidate
        : 500,
    message: rawMessage || 'Unexpected error calling Gemini Interactions API.',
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
app.use(express.json({ limit: '6mb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, defaultModel: DEFAULT_MODEL_NAME });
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
    const cleaned = rawTarget
      .replace(/^https?:\/\/github\.com\//i, '')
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
    res.status(502).json({ error: message });
  }
});

app.post('/api/connectors/http-fetch', async (req: Request, res: Response) => {
  try {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const targetUrl = isSafePublicUrl(rawUrl);

    const started = Date.now();
    const upstream = await fetch(targetUrl.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json, text/plain;q=0.9, */*;q=0.5',
        'User-Agent': 'IKECodespace/1.0',
      },
      signal: AbortSignal.timeout(8000),
    });
    const text = await upstream.text();
    const elapsedMs = Date.now() - started;

    res.json({
      ok: upstream.ok,
      status: upstream.status,
      elapsedMs,
      preview: text.slice(0, 1200),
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
  const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
  const previousInteractionId =
    typeof req.body?.previousInteractionId === 'string' &&
    req.body.previousInteractionId.trim()
      ? req.body.previousInteractionId.trim()
      : undefined;

  if (!prompt) {
    res.status(400).json({ error: 'Prompt cannot be empty.' });
    return;
  }

  const fileMap = new Map<string, { path: string; content: string; language: string }>();
  if (Array.isArray(req.body?.projectFiles)) {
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

  const enabledSkills: SkillInput[] = Array.isArray(req.body?.skills)
    ? req.body.skills
        .slice(0, 12)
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
          instructions: s.instructions.slice(0, 3000),
        }))
    : [];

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

  const toolOpts: ToolRuntimeOptions = {
    googleSearch: connBody.googleSearch !== false,
    urlContext: connBody.urlContext !== false,
    hackerNews: connBody.hackerNews !== false,
    github: connBody.github !== false,
    pdfExport: connBody.pdfExport !== false,
    customConnectors,
  };

  const enabledSubAgents: SubAgentInput[] = [];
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
      enabledSubAgents.push({
        id: typeof obj.id === 'string' ? obj.id.slice(0, 80) : slug,
        slug,
        name: name.slice(0, 60),
        description:
          typeof obj.description === 'string' ? obj.description.trim().slice(0, 240) : name,
        instructions: instructions.slice(0, 3000),
        modelId: rawModelId && MODEL_ID_RE.test(rawModelId) ? rawModelId : undefined,
        toolPermissions,
      });
    }
  }

  const rawModelCfg = (req.body?.modelConfig && typeof req.body.modelConfig === 'object'
    ? req.body.modelConfig
    : {}) as Record<string, unknown>;
  const requestedId =
    typeof rawModelCfg.id === 'string' && MODEL_ID_RE.test(rawModelCfg.id.trim())
      ? rawModelCfg.id.trim()
      : DEFAULT_MODEL_NAME;
  const engineMode: 'model' | 'agent' =
    rawModelCfg.mode === 'agent' || requestedId.startsWith('antigravity-') || requestedId.startsWith('deep-research-')
      ? 'agent'
      : 'model';
  const rawThinking =
    typeof rawModelCfg.thinkingLevel === 'string' ? rawModelCfg.thinkingLevel : 'auto';
  const resolvedThinking =
    engineMode === 'model' ? resolveThinkingLevel(requestedId, rawThinking) : undefined;

  const activeSubAgents = engineMode === 'model' ? enabledSubAgents : [];
  const tools = buildToolDeclarations(toolOpts, undefined, activeSubAgents);
  const systemInstruction = buildSystemInstruction(
    enabledSkills,
    customConnectors,
    activeSubAgents,
  );

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let clientClosed = false;
  req.on('close', () => {
    clientClosed = true;
  });

  try {
    const ai = getGenAIClient();
    let currentInteractionId = previousInteractionId;
    let pendingInput: unknown = prompt;
    let combinedOutput = '';
    const totalUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

    if (enabledSkills.length > 0 && engineMode === 'model') {
      sendSse(res, 'step', {
        id: `skills-${Date.now()}`,
        type: 'thought',
        title: `Loaded ${enabledSkills.length} active ${enabledSkills.length === 1 ? 'skill' : 'skills'}`,
        summary: enabledSkills.map((s) => s.name).join(' · '),
        timestamp: new Date().toISOString(),
        turn: 0,
      });
    }

    if (activeSubAgents.length > 0) {
      sendSse(res, 'step', {
        id: `roster-${Date.now()}`,
        type: 'thought',
        title: `Sub-agents ready (${activeSubAgents.length})`,
        summary: activeSubAgents.map((sa) => sa.name).join(' · '),
        timestamp: new Date().toISOString(),
        turn: 0,
      });
    }

    const maxRounds = engineMode === 'agent' ? 1 : MAX_TOOL_ROUNDS;

    for (let round = 1; round <= maxRounds; round++) {
      if (clientClosed) break;

      const payload: Record<string, unknown> =
        engineMode === 'agent'
          ? {
              agent: requestedId,
              input: pendingInput,
              environment: 'remote',
            }
          : {
              model: requestedId,
              input: pendingInput,
              system_instruction: systemInstruction,
              tools,
            };

      if (engineMode === 'model' && resolvedThinking) {
        payload.generation_config = { thinking_level: resolvedThinking };
      }
      if (currentInteractionId) {
        payload.previous_interaction_id = currentInteractionId;
      }

      sendSse(res, 'status', {
        phase:
          engineMode === 'agent'
            ? `Running ${requestedId} in remote sandbox...`
            : round === 1
              ? `Running ${requestedId}...`
              : `Applying tool results (step ${round})`,
        round,
      });

      const interaction = (await ai.interactions.create(
        payload as Parameters<typeof ai.interactions.create>[0],
      )) as unknown as {
        id?: string;
        output_text?: string;
        steps?: Array<Record<string, unknown>>;
        usage?: {
          total_input_tokens?: number;
          total_output_tokens?: number;
          total_tokens?: number;
        };
      };

      if (interaction.id) {
        currentInteractionId = interaction.id;
      }

      if (interaction.usage) {
        totalUsage.inputTokens += Number(interaction.usage.total_input_tokens ?? 0);
        totalUsage.outputTokens += Number(interaction.usage.total_output_tokens ?? 0);
        totalUsage.totalTokens += Number(interaction.usage.total_tokens ?? 0);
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
          const name = String(step.name ?? '');
          const args = (step.arguments && typeof step.arguments === 'object'
            ? step.arguments
            : {}) as Record<string, unknown>;
          pendingCalls.push({ id: callId, name, args });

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
          if (call.name === 'delegate_subagent') {
            const targetSlug = String(call.args.subagent_id ?? '').trim().toLowerCase();
            const taskText = String(call.args.task ?? '').trim();
            const contextText =
              typeof call.args.context === 'string' ? call.args.context.trim() : undefined;
            const subAgent = activeSubAgents.find((sa) => sa.slug === targetSlug);
            if (!subAgent) {
              throw new Error(`Sub-agent "${targetSlug}" is not enabled.`);
            }
            if (!taskText) {
              throw new Error('Sub-agent task cannot be empty.');
            }
            sendSse(res, 'status', {
              phase: `Running sub-agent: ${subAgent.name}...`,
              round,
            });
            const subRes = await runSubAgent({
              ai,
              subAgent,
              task: taskText,
              context: contextText,
              workspaceModelId: requestedId,
              rawThinking,
              skills: enabledSkills,
              toolOpts,
              fileMap,
              res,
              isClientClosed: () => clientClosed,
              parentRound: round,
            });
            totalUsage.inputTokens += subRes.usage.inputTokens;
            totalUsage.outputTokens += subRes.usage.outputTokens;
            totalUsage.totalTokens += subRes.usage.totalTokens;
            toolOutput = subRes;
          } else if (call.name === 'run_parallel_subagents') {
            const rawTasks = Array.isArray(call.args.tasks) ? call.args.tasks : [];
            const tasks = rawTasks
              .slice(0, MAX_PARALLEL_SUBAGENTS)
              .filter((t): t is Record<string, unknown> => Boolean(t) && typeof t === 'object');
            if (tasks.length === 0) {
              throw new Error('Provide at least one task for run_parallel_subagents.');
            }
            sendSse(res, 'status', {
              phase: `Running ${tasks.length} sub-agents in parallel...`,
              round,
            });
            const results = await Promise.all(
              tasks.map(async (t) => {
                const targetSlug = String(t.subagent_id ?? '').trim().toLowerCase();
                const taskText = String(t.task ?? '').trim();
                const contextText =
                  typeof t.context === 'string' ? t.context.trim() : undefined;
                const subAgent = activeSubAgents.find((sa) => sa.slug === targetSlug);
                if (!subAgent || !taskText) {
                  return {
                    ok: false,
                    subAgentId: targetSlug || 'unknown',
                    subAgentName: targetSlug || 'Unknown',
                    error: !subAgent
                      ? `Sub-agent "${targetSlug}" is not enabled.`
                      : 'Task cannot be empty.',
                    summary: '',
                    modifiedFiles: [],
                    createdArtifacts: [],
                    durationMs: 0,
                  };
                }
                const subRes = await runSubAgent({
                  ai,
                  subAgent,
                  task: taskText,
                  context: contextText,
                  workspaceModelId: requestedId,
                  rawThinking,
                  skills: enabledSkills,
                  toolOpts,
                  fileMap,
                  res,
                  isClientClosed: () => clientClosed,
                  parentRound: round,
                });
                totalUsage.inputTokens += subRes.usage.inputTokens;
                totalUsage.outputTokens += subRes.usage.outputTokens;
                totalUsage.totalTokens += subRes.usage.totalTokens;
                return subRes;
              }),
            );
            toolOutput = {
              ok: results.every((r) => r.ok),
              count: results.length,
              results,
            };
          } else {
            const exec = await executeWorkspaceTool({
              callName: call.name,
              args: call.args,
              fileMap,
              toolOpts,
              res,
            });
            toolOutput = exec.output;
          }
        } catch (toolErr) {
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
      }

      pendingInput = functionResults;
    }

    sendSse(res, 'done', {
      interactionId: currentInteractionId,
      text: combinedOutput,
      usage: totalUsage.totalTokens > 0 ? totalUsage : undefined,
    });
  } catch (err) {
    const formatted = formatApiError(err);
    sendSse(res, 'error', {
      status: formatted.status,
      message: formatted.message,
    });
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

async function startServer(): Promise<void> {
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`IKECodespace server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
