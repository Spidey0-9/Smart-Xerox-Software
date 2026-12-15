import type { PrintQueueItem } from '@smart-xerox/shared-types';
import { EmptyState, JobStatusBadge, SectionHeader, SurfaceCard } from '@smart-xerox/ui';
import { Cloud, CloudOff, ListOrdered, Printer } from 'lucide-react';

export interface PrintingQueueViewProps {
  queueItems: PrintQueueItem[];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function PrintingQueueView({ queueItems }: PrintingQueueViewProps) {
  return (
    <div className="space-y-6">
      <SectionHeader
        title="Printing Queue"
        description="Approved jobs persisted in local SQLite queue order. Survives application restarts without duplicate entries."
      />

      <div className="flex items-center gap-2.5 rounded-xl border border-indigo-100 bg-indigo-50/70 px-4 py-3 text-xs text-indigo-900">
        <Printer className="h-4 w-4 shrink-0 text-indigo-600" />
        <span>
          Jobs listed here have been reviewed, approved, and persisted in queue order. Physical
          Windows spooler execution will be connected in Phase 4.
        </span>
      </div>

      <SurfaceCard
        title={`Queued Jobs (${queueItems.length})`}
        description="Ordered FIFO by approval sequence"
      >
        {queueItems.length === 0 ? (
          <EmptyState
            icon={<ListOrdered className="h-5 w-5" />}
            title="Printing queue is empty"
            description="Approve a submission from Incoming Requests to add it to the persistent local print queue."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-xs font-medium text-slate-500">
                  <th className="pb-3 pr-3">Pos</th>
                  <th className="pb-3 pr-4">Job Ref</th>
                  <th className="pb-3 pr-4">Documents</th>
                  <th className="pb-3 pr-4">Copies</th>
                  <th className="pb-3 pr-4">Print Settings</th>
                  <th className="pb-3 pr-4">Approved</th>
                  <th className="pb-3 pr-4">Cloud Sync</th>
                  <th className="pb-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {queueItems.map((item) => {
                  const { job } = item;
                  const cfg = job.printConfig;
                  const totalSize = job.files.reduce((sum, f) => sum + f.fileSizeBytes, 0);
                  const totalPages = job.files.reduce((sum, f) => sum + (f.pageCount ?? 0), 0);
                  const hasPages = job.files.some((f) => f.pageCount !== null);

                  return (
                    <tr key={job.id} className="align-top hover:bg-slate-50/70">
                      <td className="py-3.5 pr-3">
                        <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md bg-slate-100 px-1.5 font-mono text-xs font-bold text-slate-700 tabular-nums">
                          #{item.queuePosition}
                        </span>
                      </td>
                      <td className="py-3.5 pr-4">
                        <p className="font-mono text-xs font-semibold text-slate-900">
                          {job.jobReference}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          {job.customerName ?? 'Anonymous Customer'}
                        </p>
                      </td>
                      <td className="py-3.5 pr-4 text-xs text-slate-700">
                        <p className="font-medium">
                          {job.files.length} file{job.files.length === 1 ? '' : 's'} (
                          {formatBytes(totalSize)}
                          {hasPages ? ` · ${totalPages}p` : ''})
                        </p>
                        <ul className="mt-1 space-y-0.5 text-[11px] text-slate-500">
                          {job.files.slice(0, 3).map((file) => (
                            <li key={file.id} className="max-w-52 truncate">
                              {file.originalFilename}
                            </li>
                          ))}
                        </ul>
                      </td>
                      <td className="py-3.5 pr-4 font-mono text-xs font-semibold text-slate-900 tabular-nums">
                        {cfg?.copies ?? 1}×
                      </td>
                      <td className="py-3.5 pr-4 text-xs text-slate-700">
                        {cfg ? (
                          <div className="space-y-0.5">
                            <p className="font-medium">
                              {cfg.paperSize} · {cfg.colorMode === 'color' ? 'Colour' : 'B&W'} ·{' '}
                              {cfg.duplexMode === 'double' ? 'Double-sided' : 'Single-sided'}
                            </p>
                            <p className="text-[11px] text-slate-500">
                              Pages: {cfg.pageRange}
                              {cfg.targetPrinterName ? ` · Printer: ${cfg.targetPrinterName}` : ''}
                            </p>
                          </div>
                        ) : (
                          'Default'
                        )}
                      </td>
                      <td className="py-3.5 pr-4 text-xs text-slate-500 tabular-nums">
                        {new Date(item.approvedAt).toLocaleString()}
                      </td>
                      <td className="py-3.5 pr-4">
                        {job.syncStatus === 'synced' ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                            <Cloud className="h-3.5 w-3.5" />
                            Synced
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700">
                            <CloudOff className="h-3.5 w-3.5" />
                            Pending Retry
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 text-right">
                        <JobStatusBadge status={job.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SurfaceCard>
    </div>
  );
}
