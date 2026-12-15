import type {
  DashboardSummary,
  JobWithDetails,
  NavigationSection,
  SystemStatusSnapshot,
} from '@smart-xerox/shared-types';
import {
  ConnectionBadge,
  EmptyState,
  JobStatusBadge,
  SectionHeader,
  StatCard,
  SurfaceCard,
} from '@smart-xerox/ui';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Cloud,
  Database,
  FileText,
  Inbox,
  Printer,
} from 'lucide-react';

export interface DashboardViewProps {
  summary: DashboardSummary;
  systemStatus: SystemStatusSnapshot;
  recentJobs: JobWithDetails[];
  onNavigate: (section: NavigationSection) => void;
}

export function DashboardView({
  summary,
  systemStatus,
  recentJobs,
  onNavigate,
}: DashboardViewProps) {
  return (
    <div className="space-y-6">
      <SectionHeader
        title="Dashboard"
        description="Real-time overview of customer document submissions, approvals, local print queue, and station connectivity."
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard
          label="Submissions Today"
          value={summary.totalSubmissionsToday}
          caption="Received since 00:00 UTC"
          icon={<FileText className="h-5 w-5" />}
          accent="slate"
        />
        <StatCard
          label="Pending Approvals"
          value={summary.pendingApprovals}
          caption="Awaiting owner review"
          icon={<Clock className="h-5 w-5" />}
          accent="amber"
        />
        <StatCard
          label="Jobs Printing"
          value={summary.jobsPrinting}
          caption={`${summary.queuedJobs} queued for print`}
          icon={<Printer className="h-5 w-5" />}
          accent="blue"
        />
        <StatCard
          label="Completed Jobs"
          value={summary.completedJobs}
          caption="Confirmed printed"
          icon={<CheckCircle2 className="h-5 w-5" />}
          accent="emerald"
        />
        <StatCard
          label="Failed Jobs"
          value={summary.failedJobs}
          caption="Requires operator retry"
          icon={<AlertTriangle className="h-5 w-5" />}
          accent="rose"
        />
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <SurfaceCard
          title="Station Connectivity & Persistence"
          description="Live status reported by the Electron main process"
          className="xl:col-span-1"
        >
          <div className="space-y-4">
            <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800">
                  <Printer className="h-4 w-4 text-slate-500" />
                  Printer Connection
                </span>
                <ConnectionBadge state={systemStatus.printer.state} />
              </div>
              <p className="mt-2 text-xs text-slate-600">{systemStatus.printer.message}</p>
              <dl className="mt-2.5 grid grid-cols-2 gap-2 text-[11px] text-slate-500">
                <div>
                  <dt className="text-slate-400">Default Printer</dt>
                  <dd className="font-medium text-slate-700">
                    {systemStatus.printer.defaultPrinterName ?? 'None selected'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Registered</dt>
                  <dd className="font-medium text-slate-700">
                    {systemStatus.printer.onlineCount} online / {systemStatus.printer.detectedCount} total
                  </dd>
                </div>
              </dl>
            </div>

            <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800">
                  <Cloud className="h-4 w-4 text-slate-500" />
                  Cloud Sync
                </span>
                <ConnectionBadge state={systemStatus.cloud.state} />
              </div>
              <p className="mt-2 text-xs text-slate-600">{systemStatus.cloud.message}</p>
              <p className="mt-1.5 truncate font-mono text-[11px] text-slate-400">
                Endpoint: {systemStatus.cloud.endpoint ?? 'Not configured'}
              </p>
            </div>

            <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800">
                  <Database className="h-4 w-4 text-slate-500" />
                  Local SQLite Store
                </span>
                <ConnectionBadge
                  state={systemStatus.database.initialized ? 'connected' : 'disconnected'}
                  labelOverride={systemStatus.database.initialized ? 'Initialized' : 'Offline'}
                />
              </div>
              <dl className="mt-2.5 grid grid-cols-3 gap-2 text-[11px]">
                <div>
                  <dt className="text-slate-400">Schema</dt>
                  <dd className="font-medium text-slate-700">
                    v{systemStatus.database.schemaVersion}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Tables</dt>
                  <dd className="font-medium text-slate-700">
                    {systemStatus.database.tableCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Journal</dt>
                  <dd className="font-medium text-slate-700 uppercase">
                    {systemStatus.database.journalMode}
                  </dd>
                </div>
              </dl>
              <p
                className="mt-2 truncate font-mono text-[11px] text-slate-400"
                title={systemStatus.database.dbPath}
              >
                {systemStatus.database.dbPath}
              </p>
            </div>
          </div>
        </SurfaceCard>

        <SurfaceCard
          title="Recent Document Submissions"
          description="Jobs persisted in local SQLite storage — automatic printing is disabled by design"
          className="xl:col-span-2"
          action={
            <button
              type="button"
              onClick={() => onNavigate('incoming')}
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
            >
              View Incoming
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          }
        >
          {recentJobs.length === 0 ? (
            <EmptyState
              icon={<Inbox className="h-5 w-5" />}
              title="No document submissions recorded yet"
              description="Your local SQLite job store is initialized and ready. Once Cloud API and Supabase Realtime are connected in Phases 2–3, customer QR submissions will appear here for manual review before printing."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-100 text-xs font-medium text-slate-500">
                    <th className="pb-2.5 pr-4">Reference</th>
                    <th className="pb-2.5 pr-4">Customer</th>
                    <th className="pb-2.5 pr-4">Files</th>
                    <th className="pb-2.5 pr-4">Status</th>
                    <th className="pb-2.5 text-right">Received</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {recentJobs.map((job) => (
                    <tr key={job.id} className="text-slate-700">
                      <td className="py-3 pr-4 font-mono text-xs font-semibold text-slate-900">
                        {job.jobReference}
                      </td>
                      <td className="py-3 pr-4 text-xs">
                        {job.customerName ?? 'Anonymous Customer'}
                      </td>
                      <td className="py-3 pr-4 text-xs tabular-nums">
                        {job.files.length} file{job.files.length === 1 ? '' : 's'}
                      </td>
                      <td className="py-3 pr-4">
                        <JobStatusBadge status={job.status} />
                      </td>
                      <td className="py-3 text-right text-xs text-slate-500 tabular-nums">
                        {new Date(job.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SurfaceCard>
      </div>
    </div>
  );
}
