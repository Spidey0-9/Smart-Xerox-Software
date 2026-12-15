import type { SystemStatusSnapshot } from '@smart-xerox/shared-types';
import { ConnectionBadge } from '@smart-xerox/ui';
import { Cloud, Printer, RefreshCw } from 'lucide-react';

export interface TopBarProps {
  shopName: string;
  systemStatus: SystemStatusSnapshot | null;
  isRefreshing: boolean;
  onRefresh: () => void;
}

export function TopBar({ shopName, systemStatus, isRefreshing, onRefresh }: TopBarProps) {
  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-6">
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="truncate text-sm font-semibold text-slate-800">{shopName}</span>
        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
          {systemStatus?.cloud.state === 'connected' ? 'Cloud Realtime Active' : 'Local Station'}
        </span>
      </div>

      <div className="flex items-center gap-3">
        <div className="hidden items-center gap-2 sm:flex">
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
            <Printer className="h-3.5 w-3.5" />
            Printer:
          </span>
          <ConnectionBadge
            state={systemStatus?.printer.state ?? 'not_configured'}
            labelOverride={
              systemStatus?.printer.state === 'not_configured'
                ? 'Not Scanned'
                : undefined
            }
          />
        </div>

        <div className="hidden h-4 w-px bg-slate-200 sm:block" />

        <div className="hidden items-center gap-2 sm:flex">
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
            <Cloud className="h-3.5 w-3.5" />
            Cloud:
          </span>
          <ConnectionBadge state={systemStatus?.cloud.state ?? 'not_configured'} />
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={isRefreshing}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-2xs transition-colors hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>
    </header>
  );
}
