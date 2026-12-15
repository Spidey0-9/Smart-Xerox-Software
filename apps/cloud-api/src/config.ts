/**
 * Cloud API configuration. Loaded exclusively from server-side environment
 * variables; SUPABASE_SERVICE_ROLE_KEY and ANONYMOUS_UPLOAD_TOKEN_SECRET
 * must never be shipped to the desktop renderer or customer web app.
 * See docs/security.md and apps/cloud-api/README.md for the full list.
 */

export interface CloudApiConfig {
  port: number;
  host: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  /** Server-only. Required in production bootstrap. */
  supabaseServiceRoleKey: string;
  storageBucket: string;
  signedUrlTtlSeconds: number;
  maxUploadFileSizeBytes: number;
  maxFilesPerSubmission: number;
  anonymousUploadTokenSecret: string;
  anonymousUploadTokenTtlSeconds: number;
  superAdminMfaRequired: boolean;
  corsOrigins: string[];
  customerWebBaseUrl: string;
  publicRateLimitPerMinute: number;
  adminRateLimitPerMinute: number;
}

export interface ConfigOverrides extends Partial<CloudApiConfig> {}

function intFromEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const TEST_SECRET = 'test-only-anonymous-token-secret-32chars!';

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  overrides: ConfigOverrides = {},
): CloudApiConfig {
  const isTest = env['NODE_ENV'] === 'test' || overrides.anonymousUploadTokenSecret === TEST_SECRET;

  const maxUploadFileSizeMb = intFromEnv(env['MAX_UPLOAD_FILE_SIZE_MB'], 25);
  const config: CloudApiConfig = {
    port: intFromEnv(env['CLOUD_API_PORT'] ?? env['PORT'], 4000),
    host: env['CLOUD_API_HOST'] ?? '0.0.0.0',
    supabaseUrl: env['SUPABASE_URL'] ?? '',
    supabaseAnonKey: env['SUPABASE_ANON_KEY'] ?? '',
    supabaseServiceRoleKey: env['SUPABASE_SERVICE_ROLE_KEY'] ?? '',
    storageBucket: env['SUPABASE_STORAGE_BUCKET'] ?? 'customer-documents',
    signedUrlTtlSeconds: intFromEnv(env['SIGNED_URL_TTL_SECONDS'], 300),
    maxUploadFileSizeBytes: maxUploadFileSizeMb * 1024 * 1024,
    maxFilesPerSubmission: intFromEnv(env['MAX_FILES_PER_SUBMISSION'], 10),
    anonymousUploadTokenSecret: env['ANONYMOUS_UPLOAD_TOKEN_SECRET'] ?? (isTest ? TEST_SECRET : ''),
    anonymousUploadTokenTtlSeconds: intFromEnv(env['ANONYMOUS_UPLOAD_TOKEN_TTL_SECONDS'], 600),
    superAdminMfaRequired: (env['SUPER_ADMIN_MFA_REQUIRED'] ?? 'true') !== 'false',
    corsOrigins: (env['CORS_ORIGINS'] ?? 'http://localhost:5174,http://localhost:5173')
      .split(',')
      .map((value) => value.trim())
      .filter((value) => value.length > 0),
    customerWebBaseUrl: env['CUSTOMER_WEB_BASE_URL'] ?? 'http://localhost:5174',
    publicRateLimitPerMinute: intFromEnv(env['PUBLIC_RATE_LIMIT_PER_MINUTE'], 30),
    adminRateLimitPerMinute: intFromEnv(env['ADMIN_RATE_LIMIT_PER_MINUTE'], 600),
    ...overrides,
  };
  return config;
}

/**
 * Validates config for the real bootstrap (non-test). Throws listing every
 * missing/invalid variable instead of silently falling back to unsafe
 * defaults or in-memory persistence.
 */
export function assertProductionConfig(config: CloudApiConfig): void {
  const problems: string[] = [];
  if (!config.supabaseUrl) problems.push('SUPABASE_URL is required');
  if (!config.supabaseServiceRoleKey) {
    problems.push('SUPABASE_SERVICE_ROLE_KEY is required (server-only; never expose to frontend/desktop)');
  }
  if (!config.anonymousUploadTokenSecret || config.anonymousUploadTokenSecret.length < 32) {
    problems.push('ANONYMOUS_UPLOAD_TOKEN_SECRET must be at least 32 characters');
  }
  if (config.anonymousUploadTokenTtlSeconds <= 0 || config.anonymousUploadTokenTtlSeconds > 900) {
    problems.push('ANONYMOUS_UPLOAD_TOKEN_TTL_SECONDS must be between 1 and 900');
  }
  if (config.signedUrlTtlSeconds <= 0 || config.signedUrlTtlSeconds > 900) {
    problems.push('SIGNED_URL_TTL_SECONDS must be between 1 and 900');
  }
  if (problems.length > 0) {
    throw new Error(`Invalid cloud-api configuration:\n- ${problems.join('\n- ')}`);
  }
}
