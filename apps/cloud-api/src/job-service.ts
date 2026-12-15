import { randomUUID } from 'node:crypto';
import {
  assertAuthorized,
  assertJobAccess,
  AuthorizationError,
} from '@smart-xerox/authz';
import {
  assertValidJobStatusTransition,
  InvalidJobStatusTransitionError,
  type JobStatus,
  type Permission,
  type Principal,
} from '@smart-xerox/shared-types';
import { adminAuditPayload, deviceAuditPayload } from './audit.js';
import { badRequest, conflict, notFound } from './errors.js';
import {
  JobStatusConflictError,
  type CloudRepository,
  type PrintJobRecord,
  type RegisteredDeviceRecord,
} from './repository.js';

export interface JobTransitionResult {
  job: PrintJobRecord;
  replayed: boolean;
}

type NotifyKind = 'available' | 'updated';
export type JobNotifier = (shopId: string, jobId: string, status: JobStatus, kind: NotifyKind) => void;

const TERMINAL: ReadonlySet<JobStatus> = new Set(['completed', 'rejected']);

/**
 * Job lifecycle service. Approval (`submission.approve`) and printing
 * (`printer.manage` / registered-device actions) are deliberately
 * separate operations and permissions: approving a job never queues or
 * prints it. Every transition is validated against the shared state
 * machine (assertValidJobStatusTransition) and applied through the
 * repository's atomic conditional update, so concurrent or duplicate
 * requests cannot double-apply a transition. Idempotency-Key replays
 * return the current job instead of transitioning again.
 */
export class JobService {
  constructor(
    private readonly repo: CloudRepository,
    private readonly notify: JobNotifier = () => undefined,
  ) {}

  /** Loads a job for an admin principal; cross-shop access is reported as
   *  "not found" so job references cannot be probed across tenants. */
  async loadJobForPrincipal(principal: Principal, jobId: string): Promise<PrintJobRecord> {
    const job = await this.repo.getJobById(jobId);
    if (!job) throw notFound('Job');
    try {
      assertJobAccess(principal, job);
    } catch (error) {
      if (error instanceof AuthorizationError && error.code === 'FORBIDDEN') {
        throw notFound('Job');
      }
      throw error;
    }
    return job;
  }

  async loadJobForDevice(device: RegisteredDeviceRecord, jobId: string): Promise<PrintJobRecord> {
    const job = await this.repo.getJobById(jobId);
    if (!job || job.shopId !== device.shopId) throw notFound('Job');
    return job;
  }

  private assertTransitionAllowed(from: JobStatus, to: JobStatus): void {
    try {
      assertValidJobStatusTransition(from, to);
    } catch (error) {
      if (error instanceof InvalidJobStatusTransitionError) {
        throw conflict(`Cannot move a job from "${from}" to "${to}".`);
      }
      throw error;
    }
  }

  private async applyTransition(input: {
    job: PrintJobRecord;
    toStatus: JobStatus;
    actor: string;
    note: string | null;
    idempotencyKey: string | null;
    rejectionReason: string | null;
    permission: Permission | null;
    principal: Principal | null;
    device: RegisteredDeviceRecord | null;
    attemptPrinterName?: string | null;
    attemptIdempotencyKey?: string | null;
    completeAttemptId?: string | null;
    failAttemptId?: string | null;
  }): Promise<JobTransitionResult> {
    const { job, toStatus } = input;
    if (input.principal && input.permission) {
      try {
        assertAuthorized(input.principal, input.permission, {
          shopId: job.shopId,
          submissionId: job.id,
        });
      } catch (error) {
        if (error instanceof AuthorizationError && error.code === 'FORBIDDEN') {
          throw notFound('Job');
        }
        throw error;
      }
    }
    // Idempotent replay: same key already applied for this job.
    if (input.idempotencyKey) {
      const existingEvent = await this.repo.findJobEventByIdempotency(job.id, input.idempotencyKey);
      if (existingEvent) {
        const current = await this.repo.getJobById(job.id);
        return { job: current ?? job, replayed: true };
      }
    }
    this.assertTransitionAllowed(job.status, toStatus);

    let attempt = null;
    if (input.attemptPrinterName) {
      const attempts = await this.repo.listPrintAttempts(job.id);
      attempt = {
        id: randomUUID(),
        jobId: job.id,
        attemptNumber: attempts.length + 1,
        idempotencyKey: input.attemptIdempotencyKey ?? `attempt:${randomUUID()}`,
        printerName: input.attemptPrinterName,
        submissionStatus: 'submitting' as const,
        spoolerJobId: null,
        spoolerStatus: null,
        errorMessage: null,
      };
    }

    const audit = input.principal && input.permission
      ? adminAuditPayload(input.principal, input.permission, {
          targetType: 'print_job',
          targetId: job.id,
          shopId: job.shopId,
        }, { fromStatus: job.status, toStatus, idempotencyKey: input.idempotencyKey })
      : input.device
        ? deviceAuditPayload(input.device.id, job.shopId, `job.${toStatus}`, job.id, {
            fromStatus: job.status,
            toStatus,
            idempotencyKey: input.idempotencyKey,
          })
        : null;

    try {
      const result = await this.repo.transitionJobAtomic({
        jobId: job.id,
        expectedStatus: job.status,
        toStatus,
        actor: input.actor,
        note: input.note,
        idempotencyKey: input.idempotencyKey,
        rejectionReason: input.rejectionReason,
        attempt,
        completeAttemptId: input.completeAttemptId ?? null,
        failAttemptId: input.failAttemptId ?? null,
        audit,
      });
      if (!result.replayed) {
        const kind: NotifyKind =
          toStatus === 'pending_review' || toStatus === 'approved' || toStatus === 'queued'
            ? 'available'
            : 'updated';
        this.notify(result.job.shopId, result.job.id, result.job.status, kind);
      }
      return result;
    } catch (error) {
      if (error instanceof JobStatusConflictError) {
        throw conflict('Job status changed concurrently; reload and retry.');
      }
      throw error;
    }
  }

  async approve(
    principal: Principal,
    jobId: string,
    idempotencyKey: string | null,
  ): Promise<JobTransitionResult> {
    const job = await this.loadJobForPrincipal(principal, jobId);
    return this.applyTransition({
      job,
      toStatus: 'approved',
      actor: principal.kind === 'admin' ? principal.userId : 'anonymous',
      note: 'Approved by shop operator.',
      idempotencyKey,
      rejectionReason: null,
      permission: 'submission.approve',
      principal,
      device: null,
    });
  }

  async reject(
    principal: Principal,
    jobId: string,
    reason: string,
    idempotencyKey: string | null,
  ): Promise<JobTransitionResult> {
    const job = await this.loadJobForPrincipal(principal, jobId);
    return this.applyTransition({
      job,
      toStatus: 'rejected',
      actor: principal.kind === 'admin' ? principal.userId : 'anonymous',
      note: reason,
      idempotencyKey,
      rejectionReason: reason,
      permission: 'submission.reject',
      principal,
      device: null,
    });
  }

  /** approved|failed -> queued. Separate from approval. */
  async queue(
    principal: Principal,
    jobId: string,
    idempotencyKey: string | null,
  ): Promise<JobTransitionResult> {
    const job = await this.loadJobForPrincipal(principal, jobId);
    return this.applyTransition({
      job,
      toStatus: 'queued',
      actor: principal.kind === 'admin' ? principal.userId : 'anonymous',
      note: 'Moved to print queue.',
      idempotencyKey,
      rejectionReason: null,
      permission: 'printer.manage',
      principal,
      device: null,
    });
  }

  /** Shop-scoped desktop station approval (pending_review -> approved). */
  async approveForDevice(
    device: RegisteredDeviceRecord,
    jobId: string,
    idempotencyKey: string | null,
  ): Promise<JobTransitionResult> {
    const job = await this.loadJobForDevice(device, jobId);
    return this.applyTransition({
      job,
      toStatus: 'approved',
      actor: `device:${device.id}`,
      note: 'Approved by shop operator on desktop console.',
      idempotencyKey,
      rejectionReason: null,
      permission: null,
      principal: null,
      device,
    });
  }

  /** Shop-scoped desktop station queueing (approved -> queued). */
  async queueForDevice(
    device: RegisteredDeviceRecord,
    jobId: string,
    idempotencyKey: string | null,
  ): Promise<JobTransitionResult> {
    const job = await this.loadJobForDevice(device, jobId);
    return this.applyTransition({
      job,
      toStatus: 'queued',
      actor: `device:${device.id}`,
      note: 'Queued on shop desktop console.',
      idempotencyKey,
      rejectionReason: null,
      permission: null,
      principal: null,
      device,
    });
  }

  /** Shop-scoped desktop station rejection (pending_review -> rejected). */
  async rejectForDevice(
    device: RegisteredDeviceRecord,
    jobId: string,
    reason: string | null,
    idempotencyKey: string | null,
  ): Promise<JobTransitionResult> {
    const job = await this.loadJobForDevice(device, jobId);
    const note = reason?.trim() || 'Rejected by shop operator.';
    return this.applyTransition({
      job,
      toStatus: 'rejected',
      actor: `device:${device.id}`,
      note,
      idempotencyKey,
      rejectionReason: reason?.trim() || null,
      permission: null,
      principal: null,
      device,
    });
  }

  async startPrinting(input: {
    principal?: Principal;
    device?: RegisteredDeviceRecord;
    jobId: string;
    printerName: string;
    idempotencyKey: string;
    spoolerJobId?: string | null;
  }): Promise<JobTransitionResult> {
    if (!input.principal && !input.device) {
      throw badRequest('An authenticated operator or registered device is required to start printing.');
    }
    const job = input.device
      ? await this.loadJobForDevice(input.device, input.jobId)
      : await this.loadJobForPrincipal(input.principal as Principal, input.jobId);
    // The spooler idempotency key is mandatory: it anchors both the job
    // event and the print attempt so a desktop retry cannot double-print.
    const existingAttempt = await this.repo.getPrintAttemptByIdempotency(
      `attempt:${input.idempotencyKey}`,
    );
    if (existingAttempt && existingAttempt.jobId === job.id) {
      const current = await this.repo.getJobById(job.id);
      return { job: current ?? job, replayed: true };
    }
    return this.applyTransition({
      job,
      toStatus: 'printing',
      actor: input.device ? `device:${input.device.id}` : (input.principal as Principal).kind === 'admin' ? (input.principal as Extract<Principal, { kind: 'admin' }>).userId : 'operator',
      note: `Printing started on "${input.printerName}".`,
      idempotencyKey: input.idempotencyKey,
      rejectionReason: null,
      permission: input.principal ? 'printer.manage' : null,
      principal: input.principal ?? null,
      device: input.device ?? null,
      attemptPrinterName: input.printerName,
      attemptIdempotencyKey: `attempt:${input.idempotencyKey}`,
    });
  }

  async complete(input: {
    principal?: Principal;
    device?: RegisteredDeviceRecord;
    jobId: string;
    attemptId?: string | null;
    note?: string | null;
    idempotencyKey: string | null;
  }): Promise<JobTransitionResult> {
    const job = input.device
      ? await this.loadJobForDevice(input.device, input.jobId)
      : await this.loadJobForPrincipal(input.principal as Principal, input.jobId);
    return this.applyTransition({
      job,
      toStatus: 'completed',
      actor: input.device ? `device:${input.device.id}` : (input.principal as Extract<Principal, { kind: 'admin' }>).userId,
      note: input.note ?? 'Printing confirmed completed.',
      idempotencyKey: input.idempotencyKey,
      rejectionReason: null,
      permission: input.principal ? 'printer.manage' : null,
      principal: input.principal ?? null,
      device: input.device ?? null,
      completeAttemptId: input.attemptId ?? null,
    });
  }

  async fail(input: {
    principal?: Principal;
    device?: RegisteredDeviceRecord;
    jobId: string;
    reason: string;
    attemptId?: string | null;
    idempotencyKey: string | null;
  }): Promise<JobTransitionResult> {
    const job = input.device
      ? await this.loadJobForDevice(input.device, input.jobId)
      : await this.loadJobForPrincipal(input.principal as Principal, input.jobId);
    return this.applyTransition({
      job,
      toStatus: 'failed',
      actor: input.device ? `device:${input.device.id}` : (input.principal as Extract<Principal, { kind: 'admin' }>).userId,
      note: input.reason,
      idempotencyKey: input.idempotencyKey,
      rejectionReason: null,
      permission: input.principal ? 'printer.manage' : null,
      principal: input.principal ?? null,
      device: input.device ?? null,
      failAttemptId: input.attemptId ?? null,
    });
  }

  /** Entry point for device WebSocket job_status messages. */
  async handleDeviceStatus(input: {
    device: RegisteredDeviceRecord;
    jobId: string;
    status: string;
    printerName?: string;
    idempotencyKey?: string;
    reason?: string;
  }): Promise<JobTransitionResult> {
    const key = input.idempotencyKey ?? null;
    switch (input.status) {
      case 'printing': {
        if (!input.printerName) {
          throw badRequest('printerName is required to report printing over the desktop channel.');
        }
        return this.startPrinting({
          device: input.device,
          jobId: input.jobId,
          printerName: input.printerName,
          idempotencyKey: key ?? `device-print:${input.device.id}:${input.jobId}:${randomUUID()}`,
        });
      }
      case 'completed':
        return this.complete({ device: input.device, jobId: input.jobId, idempotencyKey: key });
      case 'failed':
        return this.fail({
          device: input.device,
          jobId: input.jobId,
          reason: input.reason ?? 'Device reported a print failure.',
          idempotencyKey: key,
        });
      default:
        throw badRequest(`Devices may only report "printing", "completed" or "failed" (received "${input.status}").`);
    }
  }

  assertSettingsEditable(job: PrintJobRecord): void {
    if (TERMINAL.has(job.status) || job.status === 'failed' || job.status === 'printing') {
      throw conflict(`Print settings cannot be changed while the job is "${job.status}".`);
    }
  }
}
