import { useEffect, useState } from 'react';
import type {
  ApproveJobInput,
  JobWithDetails,
  PrinterRecord,
  RejectJobInput,
} from '@smart-xerox/shared-types';
import { EmptyState, JobStatusBadge, SectionHeader } from '@smart-xerox/ui';
import { Clock, FileText, Inbox, User } from 'lucide-react';
import { DocumentPreviewPanel } from '../components/DocumentPreviewPanel.js';
import { ReviewConfigPanel } from '../components/ReviewConfigPanel.js';

export interface IncomingRequestsViewProps {
  jobs: JobWithDetails[];
  printers: PrinterRecord[];
  defaultPrinterName: string;
  initialSelectedJobId?: string | null;
  onApprove: (input: ApproveJobInput) => Promise<void>;
  onReject: (input: RejectJobInput) => Promise<void>;
  onRefreshJobs: () => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function IncomingRequestsView({
  jobs,
  printers,
  defaultPrinterName,
  initialSelectedJobId,
  onApprove,
  onReject,
  onRefreshJobs,
}: IncomingRequestsViewProps) {
  const [selectedJobId, setSelectedJobId] = useState<string | null>(
    initialSelectedJobId ?? jobs[0]?.id ?? null,
  );
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);

  useEffect(() => {
    if (initialSelectedJobId && jobs.some((j) => j.id === initialSelectedJobId)) {
      setSelectedJobId(initialSelectedJobId);
    }
  }, [initialSelectedJobId, jobs]);

  // Keep a valid job selected when items are approved, rejected, or arrive
  useEffect(() => {
    if (jobs.length === 0) {
      setSelectedJobId(null);
      setSelectedFileId(null);
      return;
    }
    const stillPresent = jobs.find((j) => j.id === selectedJobId);
    if (!stillPresent) {
      setSelectedJobId(jobs[0]?.id ?? null);
      setSelectedFileId(jobs[0]?.files[0]?.id ?? null);
    }
  }, [jobs, selectedJobId]);

  const activeJob = jobs.find((j) => j.id === selectedJobId) ?? jobs[0] ?? null;

  useEffect(() => {
    if (activeJob) {
      setSelectedFileId(activeJob.files[0]?.id ?? null);
    }
  }, [activeJob?.id]);

  return (
    <div className="flex h-full flex-col gap-5">
      <SectionHeader
        title="Incoming Requests"
        description="Preview customer documents, configure print settings, and Accept into the Printing Queue or Reject. Printing never begins automatically."
      />

      {jobs.length === 0 || !activeJob ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
          <EmptyState
            icon={<Inbox className="h-5 w-5" />}
            title="No incoming requests waiting for review"
            description="New customer QR submissions are downloaded and verified automatically in the background and will appear here for manual preview and approval."
          />
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left column: Incoming submissions list */}
          <div className="flex max-h-[calc(100vh-13rem)] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs lg:col-span-3">
            <div className="border-b border-slate-100 px-4 py-3">
              <p className="text-xs font-semibold text-slate-700">
                Pending Review ({jobs.length})
              </p>
            </div>
            <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
              {jobs.map((job) => {
                const isSelected = job.id === activeJob.id;
                const totalBytes = job.files.reduce((sum, f) => sum + f.fileSizeBytes, 0);
                const totalPages = job.files.reduce((sum, f) => sum + (f.pageCount ?? 0), 0);
                const hasPages = job.files.some((f) => f.pageCount !== null);

                return (
                  <button
                    key={job.id}
                    type="button"
                    onClick={() => setSelectedJobId(job.id)}
                    className={`w-full px-4 py-3.5 text-left transition-colors ${
                      isSelected ? 'bg-indigo-50/80 ring-1 ring-inset ring-indigo-200' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-bold text-slate-900">
                        {job.jobReference}
                      </span>
                      <JobStatusBadge status={job.status} />
                    </div>

                    <div className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-700">
                      <User className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span className="truncate font-medium">
                        {job.customerName ?? 'Anonymous Customer'}
                      </span>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-500">
                      <span className="inline-flex items-center gap-1">
                        <FileText className="h-3 w-3" />
                        {job.files.length} file{job.files.length === 1 ? '' : 's'} ({formatBytes(totalBytes)})
                      </span>
                      {hasPages ? (
                        <span>
                          {totalPages} pg{totalPages === 1 ? '' : 's'}
                        </span>
                      ) : null}
                    </div>

                    <p className="mt-1.5 flex items-center gap-1 text-[11px] text-slate-400 tabular-nums">
                      <Clock className="h-3 w-3" />
                      {new Date(job.createdAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}{' '}
                      · {new Date(job.createdAt).toLocaleDateString()}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Center column: PDF / Image Document Preview */}
          <div className="min-h-112 max-h-[calc(100vh-13rem)] lg:col-span-6">
            <DocumentPreviewPanel
              job={activeJob}
              selectedFileId={selectedFileId}
              onSelectFile={setSelectedFileId}
              onPageCountDiscovered={() => {
                void onRefreshJobs();
              }}
            />
          </div>

          {/* Right column: Print Configuration & Accept/Reject Controls */}
          <div className="max-h-[calc(100vh-13rem)] lg:col-span-3">
            <ReviewConfigPanel
              job={activeJob}
              printers={printers}
              defaultPrinterName={defaultPrinterName}
              onApprove={onApprove}
              onReject={onReject}
            />
          </div>
        </div>
      )}
    </div>
  );
}
