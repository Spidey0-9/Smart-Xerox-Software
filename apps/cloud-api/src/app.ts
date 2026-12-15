import { AuthorizationError } from '@smart-xerox/authz';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import {
  authenticateAdmin,
  type AdminAuthService,
  type UserProvisioningService,
} from './auth.js';
import type { CloudApiConfig } from './config.js';
import { fromAuthorizationError, HttpError } from './errors.js';
import { JobService } from './job-service.js';
import { rateLimit } from './rate-limit.js';
import { DeviceHub } from './realtime.js';
import type { CloudRepository } from './repository.js';
import { createAdminDevicesRouter, createDesktopRouter } from './routes/devices.js';
import { createAdminShopsRouter } from './routes/admin-shops.js';
import { createJobsRouter } from './routes/jobs.js';
import { createPublicRouter } from './routes/public.js';
import type { StorageService } from './storage.js';
import { asyncHandler, loginSchema, parseBody } from './validate.js';

export interface AppDeps {
  config: CloudApiConfig;
  repo: CloudRepository;
  storage: StorageService;
  auth: AdminAuthService;
  provisioning: UserProvisioningService;
}

export interface CreatedApp {
  app: Express;
  hub: DeviceHub;
  jobService: JobService;
}

function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  next();
}

function corsMiddleware(origins: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.header('Origin');
    if (origin && origins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key, X-Anonymous-Upload-Token, X-Device-Id, X-Device-Secret');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
}

function errorHandler(error: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (error instanceof AuthorizationError) {
    const mapped = fromAuthorizationError(error);
    res.status(mapped.status).json({ error: { code: mapped.code, message: mapped.message } });
    return;
  }
  if (error instanceof HttpError) {
    res.status(error.status).json({
      error: {
        code: error.code,
        message: error.message,
        ...(error.details !== undefined ? { details: error.details } : {}),
      },
    });
    return;
  }
  if (error instanceof multer.MulterError) {
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    res.status(status).json({
      error: { code: 'UPLOAD_REJECTED', message: `Upload rejected: ${error.message}` },
    });
    return;
  }
  if (error instanceof SyntaxError) {
    res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Request body is not valid JSON.' } });
    return;
  }
  console.error('[cloud-api] Unhandled error:', error);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' } });
}

export function createApp(deps: AppDeps): CreatedApp {
  const { config, repo, storage, auth, provisioning } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Late-bound hub <-> job-service wiring (hub needs jobService for WS
  // job_status messages; jobService needs hub for notifications).
  let hubRef: DeviceHub | null = null;
  const jobService = new JobService(repo, (shopId, jobId, status, kind) => {
    if (!hubRef) return;
    if (kind === 'available') hubRef.notifyJobAvailable(shopId, jobId, status);
    else hubRef.notifyJobUpdated(shopId, jobId, status);
  });
  const hub = new DeviceHub(repo, async (input) => {
    await jobService.handleDeviceStatus(input);
  });
  hubRef = hub;

  app.use(securityHeaders);
  app.use(corsMiddleware(config.corsOrigins));
  app.use(express.json({ limit: '1mb' }));

  const publicLimiter = rateLimit({
    limitPerMinute: config.publicRateLimitPerMinute,
    keyPrefix: 'public',
  });
  const adminLimiter = rateLimit({
    limitPerMinute: config.adminRateLimitPerMinute,
    keyPrefix: 'admin',
  });

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'smart-xerox-cloud-api', time: new Date().toISOString() });
  });
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'smart-xerox-cloud-api', time: new Date().toISOString() });
  });

  // Supabase Auth password sign-in (desktop/admin clients). Role/shop are
  // resolved server-side from user_accounts, never trusted from the JWT
  // user metadata alone; every subsequent request re-verifies the token
  // and reloads the account (see authenticateAdmin).
  app.post(
    '/api/auth/login',
    adminLimiter,
    asyncHandler(async (req, res) => {
      const body = parseBody(loginSchema, req.body ?? {});
      const signIn = await auth.signInWithPassword(body.email, body.password);
      const account = await repo.getUserAccountById(signIn.userId);
      if (!account) {
        res.status(401).json({
          error: { code: 'UNAUTHENTICATED', message: 'No administrative account exists for this user.' },
        });
        return;
      }
      res.json({
        accessToken: signIn.accessToken,
        tokenType: signIn.tokenType,
        expiresInSeconds: signIn.expiresInSeconds,
        principal: {
          userId: account.id,
          email: account.email,
          role: account.role,
          shopId: account.shopId,
          accountStatus: account.status,
          mfaVerified: signIn.mfaVerified,
        },
      });
    }),
  );

  app.use(
    '/api/public',
    publicLimiter,
    createPublicRouter({
      config,
      repo,
      storage,
      onSubmissionCreated: (shopId, jobId) => hub.notifyJobAvailable(shopId, jobId, 'pending_review'),
    }),
  );

  app.use('/api/admin', adminLimiter, authenticateAdmin(auth, repo));
  app.use('/api/admin', createAdminShopsRouter({ repo, provisioning }));
  app.use(
    '/api/admin',
    createAdminDevicesRouter({ repo, isConnected: (id) => hub.isConnected(id) }),
  );
  app.use('/api/admin/jobs', createJobsRouter({ config, repo, storage, jobService }));

  app.use(
    '/api/desktop',
    adminLimiter,
    createDesktopRouter({
      config,
      repo,
      storage,
      jobService,
      isConnected: (id) => hub.isConnected(id),
    }),
  );

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found.' } });
  });
  app.use(errorHandler);

  return { app, hub, jobService };
}
