import { useState } from 'react';
import type { JobStatus } from '@smart-xerox/shared-types';
import { JobStatusBadge } from '@smart-xerox/ui';
import { Check, CheckCircle2, Copy, RefreshCw, Send } from 'lucide-react';
import { fetchSubmissionStatus, type SubmissionCreatedResponse } from '../lib/api.js';

export interface SubmissionConfirmationProps {
  shopName: string;
  submission: SubmissionCreatedResponse;
  submittedFilenames: string[];
  onSendMore: () => void;
}

export function SubmissionConfirmation({
  shopName,
  submission,
  submittedFilenames,
  onSendMore,
}: SubmissionConfirmationProps) {
  const [status, setStatus] = useState<JobStatus>(submission.status);
  const [rejectionReason, setRejectionReason] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const handleCopyRef = async () => {
    try {
      await navigator.clipboard.writeText(submission.jobReference);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be unavailable on non-HTTPS local IP in mobile browsers
    }
  };

  const handleCheckStatus = async () => {
    setChecking(true);
    setStatusError(null);
    try {
      const latest = await fetchSubmissionStatus(submission.submissionId, submission.statusToken);
      setStatus(latest.status);
      setRejectionReason(latest.rejectionReason ?? null);
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : 'Unable to refresh status.');
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-emerald-200 bg-white p-6 text-center shadow-xs">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
          <CheckCircle2 className="h-7 w-7" />
        </div>
        <h1 className="mt-3 text-xl font-semibold text-slate-900">Documents Sent!</h1>
        <p className="mt-1 text-sm text-slate-600">
          Show this job reference to the operator at <span className="font-medium">{shopName}</span>.
        </p>

        <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-4">
          <p className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
            Your Job Reference
          </p>
          <p className="mt-1 font-mono text-2xl font-bold tracking-wider text-slate-900">
            {submission.jobReference}
          </p>
          <button
            type="button"
            onClick={() => void handleCopyRef()}
            className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Copy Reference'}
          </button>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <JobStatusBadge status={status} />
          <button
            type="button"
            onClick={() => void handleCheckStatus()}
            disabled={checking}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
            Refresh Status
          </button>
        </div>

        {rejectionReason ? (
          <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            Shop note: {rejectionReason}
          </p>
        ) : null}

        {statusError ? (
          <p className="mt-3 text-xs text-rose-600">{statusError}</p>
        ) : null}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
        <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
          Submitted Files ({submittedFilenames.length})
        </p>
        <ul className="mt-2 space-y-1.5 text-sm text-slate-700">
          {submittedFilenames.map((name, index) => (
            <li key={`${name}-${index}`} className="truncate">
              • {name}
            </li>
          ))}
        </ul>
      </div>

      <button
        type="button"
        onClick={onSendMore}
        className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50"
      >
        <Send className="h-4 w-4" />
        Send More Documents
      </button>
    </div>
  );
}
