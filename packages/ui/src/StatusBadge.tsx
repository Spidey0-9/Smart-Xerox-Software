import type { ConnectionState, JobStatus } from '@smart-xerox/shared-types';

const JOB_STATUS_STYLES: Record<JobStatus, { label: string; className: string; dot: string }> = {
  uploaded: {
    label: 'Uploaded',
    className: 'bg-slate-100 text-slate-700 border-slate-200',
    dot: 'bg-slate-400',
  },
  pending_review: {
    label: 'Pending Review',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
    dot: 'bg-amber-500',
  },
  approved: {
    label: 'Approved',
    className: 'bg-sky-50 text-sky-800 border-sky-200',
    dot: 'bg-sky-500',
  },
  rejected: {
    label: 'Rejected',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
    dot: 'bg-rose-500',
  },
  queued: {
    label: 'Queued',
    className: 'bg-indigo-50 text-indigo-800 border-indigo-200',
    dot: 'bg-indigo-500',
  },
  printing: {
    label: 'Printing',
    className: 'bg-blue-50 text-blue-800 border-blue-200',
    dot: 'bg-blue-600',
  },
  completed: {
    label: 'Completed',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    dot: 'bg-emerald-500',
  },
  failed: {
    label: 'Failed',
    className: 'bg-red-50 text-red-800 border-red-200',
    dot: 'bg-red-600',
  },
};

const CONNECTION_STYLES: Record<ConnectionState, { label: string; className: string; dot: string }> = {
  connected: {
    label: 'Connected',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    dot: 'bg-emerald-500',
  },
  disconnected: {
    label: 'Disconnected',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
    dot: 'bg-rose-500',
  },
  degraded: {
    label: 'Degraded',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
    dot: 'bg-amber-500',
  },
  not_configured: {
    label: 'Not Configured',
    className: 'bg-slate-100 text-slate-600 border-slate-200',
    dot: 'bg-slate-400',
  },
};

export interface JobStatusBadgeProps {
  status: JobStatus;
}

export function JobStatusBadge({ status }: JobStatusBadgeProps) {
  const style = JOB_STATUS_STYLES[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${style.className}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
      {style.label}
    </span>
  );
}

export interface ConnectionBadgeProps {
  state: ConnectionState;
  labelOverride?: string;
}

export function ConnectionBadge({ state, labelOverride }: ConnectionBadgeProps) {
  const style = CONNECTION_STYLES[state];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${style.className}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
      {labelOverride ?? style.label}
    </span>
  );
}
