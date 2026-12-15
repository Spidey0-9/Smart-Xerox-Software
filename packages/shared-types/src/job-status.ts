export const JOB_STATUSES = [
  'uploaded',
  'pending_review',
  'approved',
  'rejected',
  'queued',
  'printing',
  'completed',
  'failed',
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

/**
 * Validated directed state transitions for print jobs.
 * Terminal states (`completed`, `rejected`) cannot transition further,
 * preventing accidental duplicate printing after completion.
 */
export const JOB_STATUS_TRANSITIONS: Readonly<Record<JobStatus, readonly JobStatus[]>> = {
  uploaded: ['pending_review', 'failed'],
  pending_review: ['approved', 'rejected'],
  approved: ['queued', 'rejected', 'failed'],
  rejected: [],
  queued: ['printing', 'failed'],
  printing: ['completed', 'failed'],
  completed: [],
  failed: ['queued', 'pending_review'],
};

export function isJobStatus(value: string): value is JobStatus {
  return (JOB_STATUSES as readonly string[]).includes(value);
}

export function canTransitionJobStatus(from: JobStatus, to: JobStatus): boolean {
  return JOB_STATUS_TRANSITIONS[from].includes(to);
}

export class InvalidJobStatusTransitionError extends Error {
  public readonly from: JobStatus;
  public readonly to: JobStatus;

  constructor(from: JobStatus, to: JobStatus) {
    super(`Invalid job status transition from "${from}" to "${to}".`);
    this.name = 'InvalidJobStatusTransitionError';
    this.from = from;
    this.to = to;
  }
}

export function assertValidJobStatusTransition(from: JobStatus, to: JobStatus): void {
  if (!canTransitionJobStatus(from, to)) {
    throw new InvalidJobStatusTransitionError(from, to);
  }
}
