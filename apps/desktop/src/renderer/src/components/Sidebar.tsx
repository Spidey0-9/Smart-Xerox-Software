import type { ComponentType } from 'react';
import type { DashboardSummary, NavigationSection } from '@smart-xerox/shared-types';
import {
  CheckCircle2,
  Database,
  Inbox,
  LayoutDashboard,
  ListOrdered,
  Printer,
  QrCode,
  Settings,
  XCircle,
} from 'lucide-react';

interface NavItem {
  id: NavigationSection;
  label: string;
  icon: ComponentType<{ className?: string }>;
  badge?: number;
}

export interface SidebarProps {
  activeSection: NavigationSection;
  onSelectSection: (section: NavigationSection) => void;
  summary: DashboardSummary | null;
  dbInitialized: boolean;
  appVersion: string;
}

export function Sidebar({
  activeSection,
  onSelectSection,
  summary,
  dbInitialized,
  appVersion,
}: SidebarProps) {
  const workflowItems: NavItem[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    {
      id: 'incoming',
      label: 'Incoming Requests',
      icon: Inbox,
      badge: summary?.pendingApprovals ?? 0,
    },
    {
      id: 'queue',
      label: 'Printing Queue',
      icon: ListOrdered,
      badge: (summary?.queuedJobs ?? 0) + (summary?.jobsPrinting ?? 0),
    },
    { id: 'completed', label: 'Completed Jobs', icon: CheckCircle2 },
    { id: 'rejected', label: 'Rejected Jobs', icon: XCircle },
  ];

  const operationsItems: NavItem[] = [
    { id: 'printers', label: 'Printer Management', icon: Printer },
    { id: 'qr-code', label: 'QR Code Management', icon: QrCode },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const renderGroup = (heading: string, items: NavItem[]) => (
    <div className="space-y-1">
      <p className="px-3 pb-1 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
        {heading}
      </p>
      {items.map((item) => {
        const Icon = item.icon;
        const isActive = activeSection === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelectSection(item.id)}
            className={`group flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors ${
              isActive
                ? 'bg-indigo-50 text-indigo-700'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <span className="flex items-center gap-2.5 truncate">
              <Icon
                className={`h-4 w-4 shrink-0 ${
                  isActive ? 'text-indigo-600' : 'text-slate-400 group-hover:text-slate-600'
                }`}
              />
              <span className="truncate">{item.label}</span>
            </span>
            {item.badge !== undefined && item.badge > 0 ? (
              <span
                className={`ml-2 inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                  isActive
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-200/80 text-slate-700'
                }`}
              >
                {item.badge}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-slate-200 bg-white">
      <div className="flex items-center gap-3 border-b border-slate-100 px-5 py-4">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-xs">
          <Printer className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold tracking-tight text-slate-900">
            Smart Xerox
          </p>
          <p className="truncate text-[11px] text-slate-500">Print Management Console</p>
        </div>
      </div>

      <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-4" aria-label="Main navigation">
        {renderGroup('Print Workflow', workflowItems)}
        {renderGroup('Station & Setup', operationsItems)}
      </nav>

      <div className="border-t border-slate-100 px-4 py-3">
        <div className="flex items-center justify-between text-xs text-slate-500">
          <span className="inline-flex items-center gap-1.5">
            <Database className="h-3.5 w-3.5 text-slate-400" />
            <span>SQLite {dbInitialized ? 'Ready' : 'Offline'}</span>
          </span>
          <span className="font-mono text-[11px] text-slate-400">v{appVersion}</span>
        </div>
      </div>
    </aside>
  );
}
