import type { JobStatus } from '@smart-xerox/shared-types';

export interface PublicShopRecord {
  slug: string;
  name: string;
}

export interface AnonymousUploadTokenResponse {
  uploadToken: string;
  tokenType: string;
  expiresAtSeconds: number;
}

export interface SubmissionCreatedResponse {
  submissionId: string;
  jobReference: string;
  status: JobStatus;
  statusToken: string;
  replayed: boolean;
}

export interface SubmissionStatusResponse {
  submissionId: string;
  jobReference: string;
  status: JobStatus;
  rejectionReason?: string | null;
  createdAt: string;
  updatedAt: string;
}

export class CustomerApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'CustomerApiError';
    this.status = status;
    this.code = code;
  }
}

export function getCloudApiBaseUrl(): string {
  const configured = import.meta.env['VITE_CLOUD_API_BASE_URL'];
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return configured.trim().replace(/\/+$/, '');
  }
  return 'http://localhost:4000';
}

function parseErrorPayload(raw: unknown, fallbackStatus: number): CustomerApiError {
  if (typeof raw === 'object' && raw !== null && 'error' in raw) {
    const errObj = (raw as { error?: { code?: unknown; message?: unknown } }).error;
    const code = typeof errObj?.code === 'string' ? errObj.code : 'REQUEST_FAILED';
    const message =
      typeof errObj?.message === 'string' ? errObj.message : `Request failed (${fallbackStatus}).`;
    return new CustomerApiError(fallbackStatus, code, message);
  }
  return new CustomerApiError(fallbackStatus, 'REQUEST_FAILED', `Request failed (${fallbackStatus}).`);
}

export async function fetchPublicShop(shopSlug: string): Promise<PublicShopRecord> {
  const response = await fetch(
    `${getCloudApiBaseUrl()}/api/public/shops/${encodeURIComponent(shopSlug)}`,
    { method: 'GET', headers: { Accept: 'application/json' } },
  );
  const body = (await response.json().catch(() => null)) as { shop?: PublicShopRecord } | null;
  if (!response.ok || !body?.shop) {
    throw parseErrorPayload(body, response.status);
  }
  return body.shop;
}

export async function requestAnonymousUploadToken(
  shopSlug: string,
): Promise<AnonymousUploadTokenResponse> {
  const response = await fetch(
    `${getCloudApiBaseUrl()}/api/public/shops/${encodeURIComponent(shopSlug)}/upload-token`,
    { method: 'POST', headers: { Accept: 'application/json' } },
  );
  const body = (await response.json().catch(() => null)) as AnonymousUploadTokenResponse | null;
  if (!response.ok || !body?.uploadToken) {
    throw parseErrorPayload(body, response.status);
  }
  return body;
}

export function uploadCustomerSubmission(input: {
  shopSlug: string;
  uploadToken: string;
  files: File[];
  customerName?: string;
  customerPhone?: string;
  idempotencyKey: string;
  onProgress?: (percent: number) => void;
}): Promise<SubmissionCreatedResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const url = `${getCloudApiBaseUrl()}/api/public/shops/${encodeURIComponent(input.shopSlug)}/submissions`;
    xhr.open('POST', url, true);
    xhr.setRequestHeader('X-Anonymous-Upload-Token', input.uploadToken);
    xhr.setRequestHeader('Idempotency-Key', input.idempotencyKey);
    xhr.setRequestHeader('Accept', 'application/json');

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const percent = Math.min(99, Math.round((event.loaded / event.total) * 100));
        input.onProgress?.(percent);
      }
    };

    xhr.onerror = () => {
      reject(
        new CustomerApiError(
          0,
          'NETWORK_ERROR',
          'Network error during upload. Check your mobile data connection and tap retry.',
        ),
      );
    };

    xhr.onload = () => {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(xhr.responseText);
      } catch {
        parsed = null;
      }

      if (xhr.status >= 200 && xhr.status < 300 && parsed && typeof parsed === 'object') {
        input.onProgress?.(100);
        resolve(parsed as SubmissionCreatedResponse);
        return;
      }
      reject(parseErrorPayload(parsed, xhr.status));
    };

    const formData = new FormData();
    for (const file of input.files) {
      formData.append('files', file, file.name);
    }
    if (input.customerName && input.customerName.trim().length > 0) {
      formData.append('customerName', input.customerName.trim());
    }
    if (input.customerPhone && input.customerPhone.trim().length > 0) {
      formData.append('customerPhone', input.customerPhone.trim());
    }

    xhr.send(formData);
  });
}

export async function fetchSubmissionStatus(
  submissionId: string,
  statusToken: string,
): Promise<SubmissionStatusResponse> {
  const response = await fetch(
    `${getCloudApiBaseUrl()}/api/public/submissions/${encodeURIComponent(submissionId)}/status`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Anonymous-Upload-Token': statusToken,
      },
    },
  );
  const body = (await response.json().catch(() => null)) as SubmissionStatusResponse | null;
  if (!response.ok || !body?.submissionId) {
    throw parseErrorPayload(body, response.status);
  }
  return body;
}
