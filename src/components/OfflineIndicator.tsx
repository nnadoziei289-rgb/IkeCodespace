import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/usePWAInstall';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      style={{ boxShadow: 'var(--modal-shadow)' }}
      className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded bg-panel border border-warning/60 px-3.5 py-2 text-xs font-medium text-text"
    >
      <WifiOff className="w-3.5 h-3.5 text-warning shrink-0" />
      <span>Offline. Local files and history remain available.</span>
    </div>
  );
}
