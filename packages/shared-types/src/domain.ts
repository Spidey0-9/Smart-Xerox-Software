import type { JobStatus } from './job-status.js';

export type UUID = string;
export type ISODateString = string;

export type ColorMode = 'bw' | 'color';
export type DuplexMode = 'single' | 'double';
export type PaperSize = 'A4' | 'A3' | 'Letter' | 'Legal';

export type SyncStatus = 'pending' | 'synced' | 'failed';
export type DownloadStatus = 'pending' | 'downloading' | 'downloaded' | 'failed' | 'expired';

/**
 * Distinguishes between submitting a print job to the Windows spooler,
 * spooler processing status, and confirmed completion.
 */
export type PrintSubmissionStatus =
  | 'submitting'
  | 'submitted_to_spooler'
  | 'spooling'
  | 'printing'
  | 'confirmed_completed'
  | 'failed';

export type NavigationSection =
  | 'dashboard'
  | 'incoming'
  | 'queue'
  | 'completed'
  | 'rejected'
  | 'printers'
  | 'qr-code'
  | 'settings';

export interface PrintJob {
  id: UUID;
  shopId: UUID;
  jobReference: string;
  customerName: string | null;
  customerPhone: string | null;
  status: JobStatus;
  rejectionReason: string | null;
  syncStatus: SyncStatus;
  cloudUpdatedAt: ISODateString | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface JobFile {
  id: UUID;
  jobId: UUID;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  pageCount: number | null;
  sha256Hash: string | null;
  storageObjectPath: string | null;
  localFilePath: string | null;
  downloadStatus: DownloadStatus;
  createdAt: ISODateString;
}

export interface PrintConfig {
  jobId: UUID;
  copies: number;
  pageRange: string;
  colorMode: ColorMode;
  duplexMode: DuplexMode;
  paperSize: PaperSize;
  targetPrinterName: string | null;
  updatedAt: ISODateString;
}

export interface PrintAttempt {
  id: UUID;
  jobId: UUID;
  attemptNumber: number;
  idempotencyKey: string;
  printerName: string;
  submissionStatus: PrintSubmissionStatus;
  spoolerJobId: string | null;
  spoolerStatus: string | null;
  errorMessage: string | null;
  submittedAt: ISODateString;
  confirmedCompletedAt: ISODateString | null;
}

export interface JobStatusEvent {
  id: UUID;
  jobId: UUID;
  fromStatus: JobStatus | null;
  toStatus: JobStatus;
  actor: string;
  note: string | null;
  createdAt: ISODateString;
}

export interface JobWithDetails extends PrintJob {
  files: JobFile[];
  printConfig: PrintConfig | null;
  printAttempts: PrintAttempt[];
  statusEvents: JobStatusEvent[];
}

export type PreviewFileKind = 'pdf' | 'image' | 'unsupported';

export interface JobFilePreviewPayload {
  fileId: UUID;
  jobId: UUID;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  pageCount: number | null;
  kind: PreviewFileKind;
  base64Data: string | null;
}

export interface PrintConfigDraft {
  copies: number;
  pageRange: string;
  colorMode: ColorMode;
  duplexMode: DuplexMode;
  paperSize: PaperSize;
  targetPrinterName: string | null;
}

export interface ApproveJobInput {
  jobId: UUID;
  printConfig: PrintConfigDraft;
  idempotencyKey?: string;
}

export interface RejectJobInput {
  jobId: UUID;
  reason?: string;
  idempotencyKey?: string;
}

export interface ReviewActionResult {
  job: JobWithDetails;
  replayed: boolean;
  cloudSynced: boolean;
  cloudSyncError: string | null;
}

export interface PrintQueueItem {
  queuePosition: number;
  approvedAt: ISODateString;
  queuedAt: ISODateString;
  job: JobWithDetails;
}

export type PrinterAvailability = 'online' | 'offline' | 'busy' | 'error' | 'unknown';

export interface PrinterRecord {
  name: string;
  displayName: string;
  status: PrinterAvailability;
  isDefault: boolean;
  isOnline: boolean;
  capabilitiesJson: string | null;
  lastSeenAt: ISODateString;
}

export interface LocalAppSettings {
  shopName: string;
  shopId: string;
  defaultPrinterName: string;
  downloadDirectory: string;
  fileRetentionHours: number;
  cloudApiUrl: string;
}

export interface DashboardSummary {
  totalSubmissionsToday: number;
  pendingApprovals: number;
  jobsPrinting: number;
  completedJobs: number;
  failedJobs: number;
  queuedJobs: number;
  rejectedJobs: number;
}

export interface DatabaseHealthInfo {
  initialized: boolean;
  dbPath: string;
  journalMode: string;
  schemaVersion: number;
  appliedMigrations: string[];
  tableCount: number;
}

export type ConnectionState = 'connected' | 'disconnected' | 'degraded' | 'not_configured';

export interface CloudConnectionInfo {
  state: ConnectionState;
  endpoint: string | null;
  message: string;
  lastCheckedAt: ISODateString;
}

export interface PrinterConnectionInfo {
  state: ConnectionState;
  defaultPrinterName: string | null;
  detectedCount: number;
  onlineCount: number;
  message: string;
}

export interface SystemStatusSnapshot {
  appVersion: string;
  platform: string;
  database: DatabaseHealthInfo;
  cloud: CloudConnectionInfo;
  printer: PrinterConnectionInfo;
}
