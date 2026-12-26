import { useEffect, useRef, useState } from 'react';
import type { UsageQuotaConfig, UsageRecord } from '../types';
import {
  computeUsageSummary,
  formatCount,
  formatTokenCount,
  getModelContextWindow,
} from '../utils/workspace';

interface ContextWindowMeterProps {
  modelId: string;
  promptTokens: number;
  bundledTokens: number;
  historyTokens: number;
  attachmentTokens: number;
  skillMetaTokens: number;
  usageRecords: UsageRecord[];
  quotaConfig: UsageQuotaConfig;
  onOpenSettings: () => void;
}

export function ContextWindowMeter({
  modelId,
  promptTokens,
  bundledTokens,
  historyTokens,
  attachmentTokens,
  skillMetaTokens,
  usageRecords,
  quotaConfig,
  onOpenSettings,
}: ContextWindowMeterProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  const limit = getModelContextWindow(modelId);
  const used = promptTokens + bundledTokens + historyTokens + attachmentTokens + skillMetaTokens;
  const pct = Math.min(100, (used / limit) * 100);
  const summary = computeUsageSummary(usageRecords, quotaConfig);

  const barColor =
    pct >= 85 ? 'bg-error' : pct >= 60 ? 'bg-warning' : 'bg-agent-active';

  return (
    <div ref={rootRef} className="relative min-w-0 max-w-full">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={`Context window: ${formatCount(used)} / ${formatCount(limit)} tokens`}
        className="max-w-full inline-flex items-center gap-2 text-[11px] font-mono text-muted/85 hover:text-text transition-colors whitespace-nowrap overflow-hidden cursor-pointer tabular-nums"
      >
        <span className="truncate max-w-[125px] text-text/80">{modelId}</span>
        <span className="truncate shrink-0 text-muted">
          {formatTokenCount(used)} / {formatTokenCount(limit)}
        </span>
      </button>

      {open && (
        <div
          style={{ boxShadow: 'var(--modal-shadow)' }}
          className="absolute bottom-8 left-0 z-40 w-[290px] rounded-md border border-hairline bg-panel p-3 text-xs space-y-3"
        >
          <div className="space-y-1.5">
            <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
              <span className="text-text font-medium">Context window</span>
              <span className="text-muted">
                {pct < 0.1 && used > 0 ? '<0.1%' : `${pct.toFixed(1)}%`}
              </span>
            </div>
            <div className="h-1.5 rounded bg-canvas overflow-hidden">
              <div className={`h-full ${barColor}`} style={{ width: `${Math.max(used > 0 ? 1 : 0, pct)}%` }} />
            </div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] font-mono text-muted tabular-nums pt-1">
              <span>History: {formatTokenCount(historyTokens)}</span>
              <span>Bundled: {formatTokenCount(bundledTokens)}</span>
              <span>Prompt: {formatTokenCount(promptTokens)}</span>
              <span>Files: {formatTokenCount(attachmentTokens)}</span>
              <span>Skills meta: {formatTokenCount(skillMetaTokens)}</span>
              <span className="text-text">Limit: {formatTokenCount(limit)}</span>
            </div>
          </div>

          <div className="pt-2 border-t border-hairline space-y-1 text-[11px] font-mono text-muted tabular-nums">
            <div className="text-text font-sans font-medium">Token usage bank</div>
            <div className="flex justify-between">
              <span>AI Studio daily</span>
              <span>
                {formatCount(summary.aiStudioRequests)}/{formatCount(quotaConfig.aiStudioDailyRequests)} req
              </span>
            </div>
            <div className="flex justify-between">
              <span>Antigravity weekly</span>
              <span>
                {formatCount(summary.antigravityRequests)}/{formatCount(quotaConfig.antigravityWeeklyRequests)} req
              </span>
            </div>
            <div className="flex justify-between">
              <span>Gemini App daily</span>
              <span>
                {formatCount(summary.geminiAppRequests)}/{formatCount(quotaConfig.geminiAppDailyRequests)} req
              </span>
            </div>
            <div className="flex justify-between text-text pt-0.5 border-t border-hairline/60">
              <span>Merged</span>
              <span>
                {formatTokenCount(summary.mergedTokens)} / {formatTokenCount(summary.mergedTokenLimit)}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onOpenSettings();
            }}
            className="w-full h-7 rounded-md bg-raised border border-hairline text-[11px] font-medium text-text hover:border-muted cursor-pointer"
          >
            Model & usage settings
          </button>
        </div>
      )}
    </div>
  );
}
