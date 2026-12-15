import { createServer } from 'node:http';
import { createClient } from '@supabase/supabase-js';
import { createApp } from './app.js';
import {
  SupabaseAdminAuthService,
  SupabaseUserProvisioningService,
} from './auth.js';
import { assertProductionConfig, loadConfig } from './config.js';
import { SupabaseCloudRepository } from './supabase-repository.js';
import { SupabaseStorageService } from './storage.js';

/**
 * Production bootstrap. Fails fast when required server-side secrets are
 * missing instead of falling back to unsafe defaults or in-memory
 * persistence. The service_role client created here is used ONLY on the
 * server; it is never sent to the desktop renderer or customer web app.
 */
function main(): void {
  const config = loadConfig();
  assertProductionConfig(config);

  const supabase = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const repo = new SupabaseCloudRepository(supabase);
  const storage = new SupabaseStorageService(supabase, config.storageBucket);
  const auth = new SupabaseAdminAuthService(supabase);
  const provisioning = new SupabaseUserProvisioningService(supabase);

  const { app, hub } = createApp({ config, repo, storage, auth, provisioning });
  const server = createServer(app);
  hub.attach(server);

  server.listen(config.port, config.host, () => {
    console.log(
      `[cloud-api] Smart Xerox cloud API listening on http://${config.host}:${config.port} ` +
        `(bucket=${config.storageBucket}, storage=${config.supabaseUrl})`,
    );
  });

  const shutdown = (signal: string): void => {
    console.log(`[cloud-api] ${signal} received; shutting down.`);
    server.close(async () => {
      await hub.close().catch(() => undefined);
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
