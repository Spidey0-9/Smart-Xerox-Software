import { useState } from 'react';
import type { JobFilePreviewPayload, JobWithDetails } from '@smart-xerox/shared-types';
import { EmptyState, JobStatusBadge, SectionHeader, SurfaceCard } from '@smart-xerox/ui';
import { Eye, FileText, Loader2, ShieldCheck, X } from 'lucide-react';

export interface JobsListViewProps {
  title: string;
  description: string;
  emptyTitle: string;
  emptyDescription: string;
  jobs: JobWithDetails[];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function JobsListView({
  title,
  description,
  emptyTitle,
  emptyDescription,
  jobs,
}: JobsListViewProps) {
  const [preview, setPreview] = useState<JobFilePreviewPayload | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const handlePreview = async (jobId: string, fileId: string) => {
    setPreviewLoading(true);
    setPreviewError(null);
    setPreview(null);
    try {
      const payload = await window.smartXerox.getJobFilePreview(jobId, fileId);
      setPreview(payload);
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : 'Unable to preview this document.');
    } finally {
      setPreviewLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <SectionHeader title={title} description={description} />

      <SurfaceCard>
        {jobs.length === 0 ? (
          <EmptyState
            icon={<FileText className="h-5 w-5" />}
            title={emptyTitle}
            description={emptyDescription}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-xs font-medium text-slate-500">
                  <th className="pb-3 pr-4">Job Ref</th>
                  <th className="pb-3 pr-4">Customer</th>
                  <th className="pb-3 pr-4">Documents &amp; Integrity</th>
                  <th className="pb-3 pr-4">Print Settings</th>
                  <th className="pb-3 pr-4">Status</th>
                  <th className="pb-3 text-right">Received</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {jobs.map((job) => {
                  const totalSize = job.files.reduce((sum, f) => sum + f.fileSizeBytes, 0);
                  const allDownloaded =
                    job.files.length > 0 &&
                    job.files.every((f) => f.downloadStatus === 'downloaded' && Boolean(f.sha256Hash));

                  return (
                    <tr key={job.id} className="align-top hover:bg-slate-50/70">
                      <td className="py-3.5 pr-4 font-mono text-xs font-semibold text-slate-900">
                        {job.jobReference}
                      </td>
                      <td className="py-3.5 pr-4">
                        <p className="text-xs font-medium text-slate-800">
                          {job.customerName ?? 'Anonymous Customer'}
                        </p>
                        {job.customerPhone ? (
                          <p className="text-[11px] text-slate-500">{job.customerPhone}</p>
                        ) : null}
                      </td>
                      <td className="py-3.5 pr-4 text-xs text-slate-700">
                        <p className="font-medium">
                          {job.files.length} file{job.files.length === 1 ? '' : 's'} ({formatBytes(totalSize)})
                        </p>
                        <ul className="mt-1 space-y-0.5 text-[11px] text-slate-500">
                          {job.files.slice(0, 3).map((file) => (
                            <li key={file.id} className="flex max-w-xs items-center gap-1.5">
                              <span className="truncate">{file.originalFilename}</span>
                              <span className="shrink-0 text-slate-400">
                                ({formatBytes(file.fileSizeBytes)}
                                {file.pageCount !== null && file.pageCount !== undefined
                                  ? ` · ${file.pageCount} page${file.pageCount === 1 ? '' : 's'}`
                                  : ''}
                                )
                              </span>
                              {file.downloadStatus === 'downloaded' ? (
                                <button
                                  type="button"
                                  onClick={() => void handlePreview(job.id, file.id)}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 hover:bg-indigo-100"
                                >
                                  <Eye className="h-3 w-3" />
                                  Preview
                                </button>
                              ) : null}
                            </li>
                          ))}
                          {job.files.length > 3 ? (
                            <li>+{job.files.length - 3} more file(s)</li>
                          ) : null}
                        </ul>
                        <p className="mt-1 text-[11px] text-slate-400">
                          Source: {allDownloaded ? 'Customer QR upload (verified locally)' : 'Pending download'}
                        </p>
                        {allDownloaded ? (
                          <span className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                            <ShieldCheck className="h-3.5 w-3.5" />
                            Downloaded &amp; SHA-256 verified
                          </span>
                        ) : null}
                      </td>
                      <td className="py-3.5 pr-4 text-xs text-slate-600">
                        {job.printConfig
                          ? `${job.printConfig.copies}x · ${job.printConfig.colorMode.toUpperCase()} · ${job.printConfig.paperSize}`
                          : 'Default'}
                      </td>
                      <td className="py-3.5 pr-4">
                        <JobStatusBadge status={job.status} />
                        {job.status === 'rejected' && job.rejectionReason ? (
                          <p className="mt-1 max-w-48 text-[11px] text-rose-700">
                            Reason: {job.rejectionReason}
                          </p>
                        ) : null}
                      </td>
                      <td className="py-3.5 text-right text-xs text-slate-500 tabular-nums">
                        {new Date(job.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SurfaceCard>

      {(previewLoading || previewError || preview) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <p className="truncate text-sm font-semibold text-slate-900">
                {preview?.originalFilename ?? 'Document Preview'}
                {preview?.pageCount ? (
                  <span className="ml-2 text-xs font-normal text-slate-500">
                    {preview.pageCount} page{preview.pageCount === 1 ? '' : 's'}
                  </span>
                ) : null}
              </p>
              <button
                type="button"
                onClick={() => {
                  setPreview(null);
                  setPreviewError(null);
                }}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50"
                aria-label="Close preview"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto bg-slate-50 p-4">
              {previewLoading ? (
                <p className="flex items-center gap-2 text-sm text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading verified document...
                </p>
              ) : previewError ? (
                <p className="text-sm text-rose-700">{previewError}</p>
              ) : preview && preview.kind === 'pdf' && preview.base64Data ? (
                <embed
                  src={`data:application/pdf;base64,${preview.base64Data}`}
                  type="application/pdf"
                  className="h-[70vh] w-full rounded-lg bg-white"
                />
              ) : preview && preview.kind === 'image' && preview.base64Data ? (
                <img
                  src={`data:${preview.mimeType};base64,${preview.base64Data}`}
                  alt={preview.originalFilename}
                  className="mx-auto max-h-[70vh] rounded-lg bg-white object-contain"
                />
              ) : (
                <p className="text-sm text-slate-600">
                  Preview is available for PDF and image documents. DOC/DOCX files cannot be
                  previewed here yet — the file is stored locally and verified.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
