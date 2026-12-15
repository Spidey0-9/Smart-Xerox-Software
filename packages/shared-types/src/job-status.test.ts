import { describe, expect, it } from 'vitest';
import {
  assertValidJobStatusTransition,
  canTransitionJobStatus,
  InvalidJobStatusTransitionError,
  JOB_STATUSES,
} from './job-status.js';

describe('Job status state machine', () => {
  it('defines all 8 required statuses', () => {
    expect(JOB_STATUSES).toEqual([
      'uploaded',
      'pending_review',
      'approved',
      'rejected',
      'queued',
      'printing',
      'completed',
      'failed',
    ]);
  });

  it('allows the standard approval and print workflow', () => {
    expect(canTransitionJobStatus('uploaded', 'pending_review')).toBe(true);
    expect(canTransitionJobStatus('pending_review', 'approved')).toBe(true);
    expect(canTransitionJobStatus('approved', 'queued')).toBe(true);
    expect(canTransitionJobStatus('queued', 'printing')).toBe(true);
    expect(canTransitionJobStatus('printing', 'completed')).toBe(true);
  });

  it('prevents automatic printing directly after upload', () => {
    expect(canTransitionJobStatus('uploaded', 'queued')).toBe(false);
    expect(canTransitionJobStatus('uploaded', 'printing')).toBe(false);
    expect(canTransitionJobStatus('pending_review', 'printing')).toBe(false);
  });

  it('treats completed and rejected as terminal states to prevent duplicate printing', () => {
    for (const target of JOB_STATUSES) {
      expect(canTransitionJobStatus('completed', target)).toBe(false);
      expect(canTransitionJobStatus('rejected', target)).toBe(false);
    }
  });

  it('throws InvalidJobStatusTransitionError on illegal transitions', () => {
    expect(() => assertValidJobStatusTransition('completed', 'printing')).toThrow(
      InvalidJobStatusTransitionError,
    );
  });
});
