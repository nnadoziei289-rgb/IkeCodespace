import {
  AlertCircle,
  ExternalLink,
  FileDown,
  FileText,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AgentRun, HNFeedCategory, HNStory, WorkspaceArtifact } from '../types';
import { apiFetch } from '../utils/apiFetch';
import { blobToBase64, formatRelativeTime } from '../utils/workspace';

interface LiveFeedViewProps {
  runs: AgentRun[];
  activeStreamingRunId: string | null;
  onOpenRun: (runId: string) => void;
  onRunAgentPrompt: (prompt: string) => void;
  onSaveArtifact: (artifact: WorkspaceArtifact) => void;
}

const CATEGORIES: Array<{ id: HNFeedCategory; label: string }> = [
  { id: 'top', label: 'Top' },
  { id: 'best', label: 'Best' },
  { id: 'new', label: 'New' },
  { id: 'show', label: 'Show HN' },
  { id: 'ask', label: 'Ask HN' },
];

type FeedSource = 'runs' | 'hn';
type RunFilter = 'all' | 'running' | 'completed' | 'failed';

function getRunStatus(
  run: AgentRun,
  activeStreamingRunId: string | null,
): 'running' | 'completed' | 'failed' {
  if (activeStreamingRunId === run.id) return 'running';
  const lastMsg = run.messages[run.messages.length - 1];
  if (lastMsg?.role === 'error') return 'failed';
  return 'completed';
}

export function LiveFeedView({
  runs,
  activeStreamingRunId,
  onOpenRun,
  onRunAgentPrompt,
  onSaveArtifact,
}: LiveFeedViewProps) {
  const [source, setSource] = useState<FeedSource>('hn');
  const [runFilter, setRunFilter] = useState<RunFilter>('all');

  const [category, setCategory] = useState<HNFeedCategory>('top');
  const [stories, setStories] = useState<HNStory[]>([]);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [exporting, setExporting] = useState(false);

  const loadFeed = useCallback(async (cat: HNFeedCategory) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/hacker-news?category=${cat}&limit=20`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Failed to load Hacker News (${res.status})`);
      }
      setStories(Array.isArray(data.stories) ? data.stories : []);
      setFetchedAt(typeof data.fetchedAt === 'string' ? data.fetchedAt : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach Hacker News API.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (source === 'hn') {
      loadFeed(category);
    }
  }, [source, category, loadFeed]);

  const filteredStories = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return stories;
    return stories.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.domain ?? '').toLowerCase().includes(q) ||
        s.by.toLowerCase().includes(q),
    );
  }, [stories, query]);

  const filteredRuns = useMemo(() => {
    return runs
      .map((run) => ({ run, status: getRunStatus(run, activeStreamingRunId) }))
      .filter((item) => runFilter === 'all' || item.status === runFilter);
  }, [runs, activeStreamingRunId, runFilter]);

  const handleExportPdfDigest = async () => {
    const subset = filteredStories.slice(0, 10);
    if (subset.length === 0) return;
    setExporting(true);
    setError(null);
    try {
      const label = CATEGORIES.find((c) => c.id === category)?.label ?? 'Top';
      const filename = `hacker-news-${category}-10-${new Date().toISOString().slice(0, 10)}.pdf`;
      const title = `Hacker News ${label} 10 Digest`;
      const subtitle = `Live snapshot fetched ${new Date().toUTCString()}`;
      const sections = subset.map((story, idx) => ({
        heading: `${idx + 1}. ${story.title}`,
        meta: `${story.score.toLocaleString('en-US')} points | ${story.descendants.toLocaleString('en-US')} comments | by ${story.by}${story.domain ? ` | ${story.domain}` : ''}`,
        body:
          story.text ||
          `Published on ${story.domain || 'news.ycombinator.com'} with ${story.score.toLocaleString('en-US')} upvotes and ${story.descendants.toLocaleString('en-US')} comments in the active Hacker News discussion.`,
        link: story.url || story.hnUrl,
      }));

      const res = await apiFetch('/api/pdf/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename, title, subtitle, sections }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'PDF export failed' }));
        throw new Error(body.error || 'PDF export failed');
      }
      const blob = await res.blob();
      const base64Data = await blobToBase64(blob);

      const artifact: WorkspaceArtifact = {
        id: `art-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        filename,
        title,
        subtitle,
        kind: 'pdf',
        mimeType: 'application/pdf',
        sizeBytes: blob.size,
        createdAt: new Date().toISOString(),
        base64Data,
        pdfSections: sections,
      };
      onSaveArtifact(artifact);

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF export failed.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <main className="flex-1 overflow-y-auto p-6 md:p-8 bg-canvas">
      <div className="max-w-4xl mx-auto flex flex-col gap-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-hairline pb-5">
          <div>
            <h1 className="text-[22px] leading-7 font-semibold tracking-tight text-text">
              Live Feed
            </h1>
            <p className="text-xs text-muted mt-1">
              {source === 'hn'
                ? `Live Hacker News stories${fetchedAt ? ` | Updated ${formatRelativeTime(fetchedAt)}` : ''}`
                : `Workspace run stream (${runs.length.toLocaleString('en-US')} recorded)`}
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Live feed source"
            className="inline-flex items-center p-0.5 bg-panel border border-hairline rounded"
          >
            <button
              type="button"
              role="tab"
              aria-selected={source === 'hn'}
              onClick={() => setSource('hn')}
              className={`px-3 py-1 rounded-[4px] text-xs font-medium transition-colors cursor-pointer ${
                source === 'hn' ? 'bg-raised text-text' : 'text-muted hover:text-text'
              }`}
            >
              Hacker News
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={source === 'runs'}
              onClick={() => setSource('runs')}
              className={`px-3 py-1 rounded-[4px] text-xs font-medium transition-colors cursor-pointer ${
                source === 'runs' ? 'bg-raised text-text' : 'text-muted hover:text-text'
              }`}
            >
              Workspace Runs
            </button>
          </div>
        </div>

        {source === 'runs' ? (
          <>
            <div className="flex items-center justify-between gap-3">
              <div
                role="tablist"
                aria-label="Filter runs"
                className="inline-flex items-center p-0.5 bg-panel border border-hairline rounded"
              >
                {(['all', 'running', 'completed', 'failed'] as const).map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => setRunFilter(status)}
                    className={`px-3 py-1 rounded-[4px] text-xs font-medium capitalize transition-colors cursor-pointer ${
                      runFilter === status ? 'bg-raised text-text' : 'text-muted hover:text-text'
                    }`}
                  >
                    {status}
                  </button>
                ))}
              </div>
              <span className="font-mono text-xs text-muted tabular-nums">
                {filteredRuns.length.toLocaleString('en-US')} {filteredRuns.length === 1 ? 'run' : 'runs'}
              </span>
            </div>

            <div className="border border-hairline rounded divide-y divide-hairline bg-panel overflow-hidden">
              {filteredRuns.length === 0 ? (
                <div className="p-10 text-center text-xs text-muted">
                  No workspace runs match this filter yet.
                </div>
              ) : (
                filteredRuns.map(({ run, status }) => {
                  const statusColor =
                    status === 'completed'
                      ? 'text-success'
                      : status === 'running'
                        ? 'text-agent-active'
                        : 'text-error';
                  const stepCount = run.messages.reduce(
                    (acc, m) => acc + (m.steps?.length ?? 0),
                    0,
                  );
                  return (
                    <div
                      key={run.id}
                      className="px-4 py-3 flex items-center justify-between gap-4 hover:bg-raised transition-colors"
                    >
                      <div className="flex flex-col gap-0.5 min-w-0">
                        <span className="text-xs font-medium text-text truncate">
                          {run.title}
                        </span>
                        <span className="font-mono text-xs text-muted tabular-nums">
                          {run.messages.length.toLocaleString('en-US')} msgs | {stepCount.toLocaleString('en-US')} steps |{' '}
                          {formatRelativeTime(run.updatedAt)}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className={`text-xs font-medium capitalize ${statusColor}`}>
                          {status}
                        </span>
                        <button
                          type="button"
                          onClick={() => onOpenRun(run.id)}
                          className="h-8 px-3 rounded bg-canvas border border-hairline text-xs font-medium text-text hover:border-muted transition-colors cursor-pointer"
                        >
                          Open
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-center gap-2 flex-wrap">
                <div className="inline-flex items-center p-0.5 bg-panel border border-hairline rounded">
                  {CATEGORIES.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setCategory(cat.id)}
                      className={`px-3 py-1 rounded-[4px] text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        category === cat.id ? 'bg-raised text-text' : 'text-muted hover:text-text'
                      }`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => loadFeed(category)}
                  title="Refresh feed"
                  className="w-8 h-8 rounded border border-hairline bg-panel text-muted hover:text-text hover:bg-raised disabled:opacity-50 inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <div className="relative flex-1 sm:w-48">
                  <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter stories..."
                    className="w-full h-8 pl-8 pr-3 text-xs rounded border border-hairline bg-panel text-text placeholder:text-muted focus:outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                  />
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onRunAgentPrompt(
                      `Have Researcher read Hacker News (${category} feed) top 10 stories, then have Report Writer compile the summary into a downloadable PDF.`,
                    )
                  }
                  className="h-8 px-3 rounded bg-primary text-on-primary text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity whitespace-nowrap cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Summarize to PDF</span>
                </button>
                <button
                  type="button"
                  disabled={exporting || filteredStories.length === 0}
                  onClick={handleExportPdfDigest}
                  className="h-8 px-3 rounded bg-raised border border-hairline text-text text-xs font-medium inline-flex items-center gap-1.5 hover:border-muted disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
                >
                  {exporting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FileDown className="w-3.5 h-3.5" />
                  )}
                  <span>Snapshot PDF</span>
                </button>
              </div>
            </div>

            {error && (
              <div className="flex items-center gap-2 px-4 py-3 rounded border border-error/40 bg-panel text-xs text-error">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="rounded border border-hairline bg-panel overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-hairline text-[11px] font-medium text-muted bg-canvas/50">
                      <th className="py-2.5 pl-4 pr-2 w-10">#</th>
                      <th className="py-2.5 px-3">Story</th>
                      <th className="py-2.5 px-3 text-right w-20">Points</th>
                      <th className="py-2.5 px-3 text-right w-24">Comments</th>
                      <th className="py-2.5 pl-3 pr-4 text-right w-28">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {loading && stories.length === 0 ? (
                      Array.from({ length: 8 }).map((_, idx) => (
                        <tr key={idx} className="animate-pulse">
                          <td className="py-3 pl-4 pr-2">
                            <div className="h-3.5 w-4 rounded bg-raised" />
                          </td>
                          <td className="py-3 px-3">
                            <div className="h-4 w-3/4 rounded bg-raised mb-1.5" />
                            <div className="h-3 w-1/3 rounded bg-raised" />
                          </td>
                          <td className="py-3 px-3">
                            <div className="h-3.5 w-10 ml-auto rounded bg-raised" />
                          </td>
                          <td className="py-3 px-3">
                            <div className="h-3.5 w-10 ml-auto rounded bg-raised" />
                          </td>
                          <td className="py-3 pl-3 pr-4">
                            <div className="h-6 w-20 ml-auto rounded bg-raised" />
                          </td>
                        </tr>
                      ))
                    ) : filteredStories.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-10 text-center text-xs text-muted">
                          No stories matched your filter.
                        </td>
                      </tr>
                    ) : (
                      filteredStories.map((story, idx) => (
                        <tr key={story.id} className="hover:bg-raised/60 transition-colors">
                          <td className="py-3 pl-4 pr-2 font-mono text-xs tabular-nums text-muted align-top">
                            {idx + 1}
                          </td>
                          <td className="py-3 px-3 align-top">
                            <div className="flex items-start gap-1.5">
                              <a
                                href={story.url || story.hnUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[13px] font-medium text-text hover:text-agent-active transition-colors leading-snug"
                              >
                                {story.title}
                              </a>
                              <ExternalLink className="w-3 h-3 mt-1 text-muted shrink-0" />
                            </div>
                            <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted">
                              {story.domain && (
                                <>
                                  <span className="truncate max-w-[180px]">{story.domain}</span>
                                  <span aria-hidden="true">|</span>
                                </>
                              )}
                              <span>by {story.by}</span>
                              <span aria-hidden="true">|</span>
                              <span>{formatRelativeTime(story.time)}</span>
                            </div>
                          </td>
                          <td className="py-3 px-3 text-right font-mono text-xs tabular-nums text-text align-top">
                            {story.score.toLocaleString('en-US')}
                          </td>
                          <td className="py-3 px-3 text-right font-mono text-xs tabular-nums align-top">
                            <a
                              href={story.hnUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-muted hover:text-agent-active hover:underline"
                            >
                              {story.descendants.toLocaleString('en-US')}
                            </a>
                          </td>
                          <td className="py-3 pl-3 pr-4 text-right align-top">
                            <button
                              type="button"
                              onClick={() =>
                                onRunAgentPrompt(
                                  `Summarize this Hacker News story and discuss why it matters: "${story.title}" (${story.url || story.hnUrl}), ${story.score} points, ${story.descendants} comments on ${story.hnUrl}.`,
                                )
                              }
                              className="h-7 px-2.5 rounded bg-canvas border border-hairline text-xs font-medium text-text hover:border-muted transition-colors whitespace-nowrap cursor-pointer"
                            >
                              Summarize
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
