import type { ISODateString, UUID } from './domain.js';
import type { JobStatus } from './job-status.js';
import type { AuthenticatedRole, ShopStatus } from './roles.js';

export interface ShopQrConfig {
  shopId: UUID;
  shopName: string;
  qrSlug: string;
  uploadUrl: string;
  qrActive: boolean;
  updatedAt: ISODateString;
}

export interface ShopQrCodePayload extends ShopQrConfig {
  qrSvg: string;
}

/** Public-safe shop metadata returned to anonymous customers after scanning a QR code. */
export interface PublicShopInfo {
  shopId: UUID;
  shopName: string;
  qrSlug: string;
  maxFileSizeBytes: number;
  maxFilesPerSubmission: number;
  allowedExtensions: readonly string[];
}

export interface AnonymousUploadSessionResponse {
  uploadToken: string;
  expiresAt: ISODateString;
  shop: PublicShopInfo;
}

export interface SubmittedFileSummary {
  fileId: UUID;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256Hash: string;
}

export interface CreateSubmissionResponse {
  jobId: UUID;
  jobReference: string;
  shopId: UUID;
  status: JobStatus;
  submissionToken: string;
  files: SubmittedFileSummary[];
  createdAt: ISODateString;
}

export interface AnonymousSubmissionStatusResponse {
  jobId: UUID;
  jobReference: string;
  status: JobStatus;
  fileCount: number;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export type DesktopDeviceStatus = 'active' | 'revoked';

export interface DesktopDeviceRecord {
  id: UUID;
  shopId: UUID;
  deviceName: string;
  platform: string;
  appVersion: string;
  status: DesktopDeviceStatus;
  lastSeenAt: ISODateString | null;
  createdAt: ISODateString;
}

export interface RegisterDesktopDeviceResponse {
  device: DesktopDeviceRecord;
  deviceToken: string;
  realtimeUrl: string;
  shop: {
    id: UUID;
    name: string;
    qrSlug: string;
    status: ShopStatus;
  };
}

export interface AuthLoginResponse {
  accessToken: string;
  expiresAt: ISODateString;
  user: {
    id: UUID;
    email: string;
    role: AuthenticatedRole;
    shopId: UUID | null;
    mfaVerified: boolean;
  };
}

export interface CloudIncomingFilePayload {
  id: UUID;
  jobId: UUID;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256Hash: string;
  storageObjectPath: string;
  downloadEndpoint: string;
  signedDownloadUrl?: string | null;
  createdAt: ISODateString;
}

export interface CloudIncomingJobPayload {
  id: UUID;
  shopId: UUID;
  jobReference: string;
  customerName: string | null;
  customerPhone: string | null;
  status: JobStatus;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  files: CloudIncomingFilePayload[];
}

export type CloudRealtimeEvent =
  | {
      type: 'connected';
      shopId: UUID;
      deviceId: UUID;
      serverTime: ISODateString;
    }
  | {
      type: 'heartbeat';
      serverTime: ISODateString;
    }
  | {
      type: 'submission.created';
      job: CloudIncomingJobPayload;
    }
  | {
      type: 'submission.updated';
      jobId: UUID;
      status: JobStatus;
      updatedAt: ISODateString;
    };

export interface DesktopCloudConnectInput {
  cloudApiUrl: string;
  email: string;
  password: string;
  deviceName?: string;
}

export interface DesktopCloudSessionInfo {
  paired: boolean;
  cloudApiUrl: string | null;
  shopId: UUID | null;
  shopName: string | null;
  deviceId: UUID | null;
  deviceName: string | null;
  adminEmail: string | null;
  lastSyncedAt: ISODateString | null;
}

export interface CloudSyncTriggerResult {
  syncedCount: number;
  skippedCount: number;
  errors: string[];
}
