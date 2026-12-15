import type {
  ApproveJobInput,
  CloudConnectionInfo,
  DashboardSummary,
  JobFilePreviewPayload,
  JobWithDetails,
  LocalAppSettings,
  PrintConfigDraft,
  PrinterRecord,
  PrintQueueItem,
  RejectJobInput,
  ReviewActionResult,
  SystemStatusSnapshot,
} from './domain.js';
import type {
  CloudSyncTriggerResult,
  DesktopCloudConnectInput,
  DesktopCloudSessionInfo,
  ShopQrCodePayload,
} from './cloud.js';
import type { JobStatus } from './job-status.js';

export const IPC_CHANNELS = {
  SYSTEM_GET_STATUS: 'smart-xerox:system:get-status',
  DASHBOARD_GET_SUMMARY: 'smart-xerox:dashboard:get-summary',
  JOBS_LIST: 'smart-xerox:jobs:list',
  JOBS_GET_BY_ID: 'smart-xerox:jobs:get-by-id',
  JOBS_GET_FILE_PREVIEW: 'smart-xerox:jobs:get-file-preview',
  QR_PRINT: 'smart-xerox:qr:print',
  JOBS_UPDATE_PRINT_CONFIG: 'smart-xerox:jobs:update-print-config',
  JOBS_APPROVE: 'smart-xerox:jobs:approve',
  JOBS_REJECT: 'smart-xerox:jobs:reject',
  QUEUE_LIST: 'smart-xerox:queue:list',
  PRINTERS_LIST: 'smart-xerox:printers:list',
  SETTINGS_GET: 'smart-xerox:settings:get',
  SETTINGS_UPDATE: 'smart-xerox:settings:update',
  CLOUD_GET_SESSION: 'smart-xerox:cloud:get-session',
  CLOUD_CONNECT: 'smart-xerox:cloud:connect',
  CLOUD_DISCONNECT: 'smart-xerox:cloud:disconnect',
  CLOUD_SYNC_NOW: 'smart-xerox:cloud:sync-now',
  QR_GET_CONFIG: 'smart-xerox:qr:get-config',
  QR_ROTATE: 'smart-xerox:qr:rotate',
  EVENT_INCOMING_JOB: 'smart-xerox:events:incoming-job',
  EVENT_CLOUD_STATUS: 'smart-xerox:events:cloud-status',
} as const;

export interface ListJobsQuery {
  statuses?: JobStatus[];
  limit?: number;
}

export interface DesktopApi {
  getSystemStatus: () => Promise<SystemStatusSnapshot>;
  getDashboardSummary: () => Promise<DashboardSummary>;
  listJobs: (query?: ListJobsQuery) => Promise<JobWithDetails[]>;
  getJobById: (jobId: string) => Promise<JobWithDetails | null>;
  getJobFilePreview: (jobId: string, fileId: string) => Promise<JobFilePreviewPayload>;
  printShopQrCode: () => Promise<void>;
  updateJobPrintConfig: (jobId: string, config: PrintConfigDraft) => Promise<JobWithDetails>;
  approveJob: (input: ApproveJobInput) => Promise<ReviewActionResult>;
  rejectJob: (input: RejectJobInput) => Promise<ReviewActionResult>;
  listPrintQueue: () => Promise<PrintQueueItem[]>;
  listPrinters: () => Promise<PrinterRecord[]>;
  getSettings: () => Promise<LocalAppSettings>;
  updateSettings: (patch: Partial<LocalAppSettings>) => Promise<LocalAppSettings>;
  getCloudSession: () => Promise<DesktopCloudSessionInfo>;
  connectCloudStation: (input: DesktopCloudConnectInput) => Promise<DesktopCloudSessionInfo>;
  disconnectCloudStation: () => Promise<DesktopCloudSessionInfo>;
  syncCloudNow: () => Promise<CloudSyncTriggerResult>;
  getShopQrCode: () => Promise<ShopQrCodePayload | null>;
  rotateShopQrCode: () => Promise<ShopQrCodePayload>;
  onIncomingJob: (listener: (job: JobWithDetails) => void) => () => void;
  onCloudStatusChange: (listener: (status: CloudConnectionInfo) => void) => () => void;
}
