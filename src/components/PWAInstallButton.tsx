import { MonitorDown, X } from 'lucide-react';
import { useState } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export function PWAInstallButton({ compact = false }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        title="Install IKECodespace as a standalone app"
        className={
          compact
            ? 'h-8 px-2.5 rounded bg-raised border border-hairline text-text text-xs font-medium inline-flex items-center gap-1.5 hover:border-muted transition-colors whitespace-nowrap shrink-0 cursor-pointer'
            : 'h-8 px-3 rounded bg-raised border border-hairline text-text text-xs font-medium inline-flex items-center gap-1.5 hover:border-muted transition-colors whitespace-nowrap shrink-0 cursor-pointer'
        }
      >
        <MonitorDown className="w-3.5 h-3.5" />
        <span>{compact ? 'Install' : 'Install app'}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/75 p-4"
          onClick={() => setShowGuide(false)}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="install-title"
            style={{ boxShadow: 'var(--modal-shadow)' }}
            className="w-full max-w-lg rounded bg-panel border border-hairline flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="h-14 px-6 border-b border-hairline flex items-center justify-between gap-3">
              <h2 id="install-title" className="text-[17px] font-semibold text-text">
                Install IKECodespace
              </h2>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close"
                className="w-8 h-8 rounded inline-flex items-center justify-center text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </header>

            <div className="p-6 flex flex-col gap-3">
              <div
                className={`p-3.5 rounded border flex flex-col gap-1 ${
                  !isIOS ? 'bg-raised border-agent-active/40' : 'bg-raised border-hairline'
                }`}
              >
                <span className="text-xs font-medium text-text">
                  Desktop (Chrome or Edge)
                </span>
                <p className="text-sm text-muted leading-relaxed">
                  Click the install icon in the address bar, then choose Install.
                </p>
              </div>
              <div
                className={`p-3.5 rounded border flex flex-col gap-1 ${
                  isIOS ? 'bg-raised border-agent-active/40' : 'bg-raised border-hairline'
                }`}
              >
                <span className="text-xs font-medium text-text">iOS Safari</span>
                <p className="text-sm text-muted leading-relaxed">
                  Tap Share, scroll down, and tap Add to Home Screen.
                </p>
              </div>
            </div>

            <footer className="px-6 py-3.5 bg-canvas border-t border-hairline flex justify-end">
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="h-9 px-4 rounded bg-primary text-on-primary text-sm font-medium hover:opacity-90 transition-opacity cursor-pointer"
              >
                Done
              </button>
            </footer>
          </section>
        </div>
      )}
    </>
  );
}
