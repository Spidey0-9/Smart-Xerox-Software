import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, Notification, safeStorage } from 'electron';
import { IPC_CHANNELS } from '@smart-xerox/shared-types';
import {
  CloudSessionRepository,
  DatabaseManager,
  JobRepository,
  plainSecretProtector,
  PrinterRepository,
  SettingsRepository,
  type SecretProtector,
} from './database/index.js';
import { registerIpcHandlers } from './ipc-handlers.js';
import { LiveCloudSyncService } from './services/cloud-sync-service.js';
import { DeferredWindowsPrintEngine } from './services/contracts.js';

app.setName('Smart Xerox');

let dbManager: DatabaseManager | null = null;
let cloudSyncService: LiveCloudSyncService | null = null;

function createElectronSecretProtector(): SecretProtector {
  return {
    protect(plaintext: string): string {
      if (safeStorage.isEncryptionAvailable()) {
        const encrypted = safeStorage.encryptString(plaintext);
        return `enc:${encrypted.toString('base64')}`;
      }
      return plainSecretProtector.protect(plaintext);
    },
    unprotect(stored: string): string {
      if (stored.startsWith('enc:') && safeStorage.isEncryptionAvailable()) {
        const buf = Buffer.from(stored.slice('enc:'.length), 'base64');
        return safeStorage.decryptString(buf);
      }
      return plainSecretProtector.unprotect(stored);
    },
  };
}

function resolveDatabasePath(): string {
  const envPath = process.env['SMART_XEROX_DB_PATH']?.trim();
  if (envPath && envPath.length > 0) {
    return envPath;
  }
  return join(app.getPath('userData'), 'data', 'smart-xerox.sqlite');
}

function resolveDownloadDirectory(): string {
  const envPath = process.env['SMART_XEROX_DOWNLOAD_DIR']?.trim();
  if (envPath && envPath.length > 0) {
    return envPath;
  }
  return join(app.getPath('userData'), 'downloads');
}

function createMainWindow(): BrowserWindow {
  const mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: '#f8fafc',
    title: 'Smart Xerox — Print Management Console',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  // Security hardening: prevent renderer from navigating away or opening arbitrary popups.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const allowedDevOrigin = process.env['ELECTRON_RENDERER_URL'];
    if (allowedDevOrigin && targetUrl.startsWith(allowedDevOrigin)) {
      return;
    }
    event.preventDefault();
  });

  mainWindow.on('ready-to-show', () => {
    mainWindow.show();
  });

  return mainWindow;
}

function loadRendererContent(mainWindow: BrowserWindow): void {
  if (process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

function broadcastToWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

app.whenReady().then(() => {
  const dbPath = resolveDatabasePath();
  dbManager = new DatabaseManager(dbPath);
  const dbHealth = dbManager.initialize();

  console.info(
    `[Smart Xerox] SQLite initialized at ${dbHealth.dbPath} (schema v${dbHealth.schemaVersion}, tables=${dbHealth.tableCount}, mode=${dbHealth.journalMode})`,
  );

  const jobRepository = new JobRepository(dbManager);
  const printerRepository = new PrinterRepository(dbManager);
  const sessionRepository = new CloudSessionRepository(dbManager, createElectronSecretProtector());
  const retentionFromEnv = Number(process.env['SMART_XEROX_LOCAL_RETENTION_HOURS'] ?? '24');
  const settingsRepository = new SettingsRepository(dbManager, {
    downloadDirectory: resolveDownloadDirectory(),
    fileRetentionHours:
      Number.isFinite(retentionFromEnv) && retentionFromEnv >= 1 ? retentionFromEnv : 24,
    cloudApiUrl: process.env['CLOUD_API_BASE_URL'] ?? '',
  });

  cloudSyncService = new LiveCloudSyncService({
    sessionRepository,
    jobRepository,
    settingsRepository,
    onIncomingJob: (job) => {
      broadcastToWindows(IPC_CHANNELS.EVENT_INCOMING_JOB, job);
      if (Notification.isSupported()) {
        const customer = job.customerName ? ` from ${job.customerName}` : '';
        const count = job.files.length;
        const notification = new Notification({
          title: `New Print Request (${job.jobReference})`,
          body: `${count} verified document${count === 1 ? '' : 's'} received${customer}. Review in Incoming Requests.`,
        });
        notification.on('click', () => {
          const win = BrowserWindow.getAllWindows()[0];
          if (win) {
            if (win.isMinimized()) win.restore();
            win.focus();
          }
        });
        notification.show();
      }
    },
    onStatusChange: (status) => {
      broadcastToWindows(IPC_CHANNELS.EVENT_CLOUD_STATUS, status);
    },
  });

  const printEngine = new DeferredWindowsPrintEngine(() => printerRepository.listPrinters());

  registerIpcHandlers({
    dbManager,
    jobRepository,
    printerRepository,
    settingsRepository,
    cloudSyncService,
    printEngine,
  });

  const mainWindow = createMainWindow();

  // Auto-connect outbound realtime channel if station was previously paired
  if (sessionRepository.getSession() && process.env['SMART_XEROX_SMOKE_TEST'] !== '1') {
    void cloudSyncService.connect().then(() => cloudSyncService?.syncPendingJobs()).catch((err) => {
      console.error('[Smart Xerox] Initial cloud sync failed:', err);
    });
  }

  // Optional automated smoke-test verification hook (attached BEFORE loading renderer)
  if (process.env['SMART_XEROX_SMOKE_TEST'] === '1') {
    const rendererErrors: string[] = [];
    const reportPath = process.env['SMART_XEROX_SMOKE_REPORT_PATH'];
    const writeReport = (payload: Record<string, unknown>, exitCode: number) => {
      const serialized = JSON.stringify(payload, null, 2);
      process.stderr.write(`[Smart Xerox] SMOKE_REPORT ${serialized}\n`);
      if (reportPath) {
        writeFileSync(reportPath, serialized, 'utf8');
      }
      if (cloudSyncService) {
        void cloudSyncService.disconnect();
        cloudSyncService = null;
      }
      if (dbManager) {
        dbManager.close();
        dbManager = null;
      }
      app.exit(exitCode);
    };

    mainWindow.webContents.on('console-message', (_event, level, message) => {
      if (level >= 3) {
        rendererErrors.push(message);
      }
    });

    mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
      writeReport({ ok: false, stage: 'did-fail-load', errorCode, errorDescription }, 1);
    });

    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const domCheck = await mainWindow.webContents.executeJavaScript(`
            (() => {
              const text = (document.body.innerText || '').toLowerCase();
              return {
                hasBridge: typeof window.smartXerox === 'object' && typeof window.smartXerox.getSystemStatus === 'function' && typeof window.smartXerox.connectCloudStation === 'function',
                hasNodeGlobal: typeof window.require !== 'undefined' || typeof window.process !== 'undefined',
                hasDashboardHeading: text.includes('dashboard'),
                hasSubmissionsMetric: text.includes('submissions today'),
                hasSqliteInitialized: text.includes('initialized'),
                navItemCount: document.querySelectorAll('nav button').length,
              };
            })()
          `);
          const ok =
            domCheck.hasBridge &&
            !domCheck.hasNodeGlobal &&
            domCheck.hasDashboardHeading &&
            domCheck.hasSubmissionsMetric &&
            domCheck.hasSqliteInitialized &&
            domCheck.navItemCount === 8 &&
            rendererErrors.length === 0;
          writeReport(
            {
              ok,
              windowVisible: mainWindow.isVisible(),
              windowTitle: mainWindow.getTitle(),
              database: dbHealth,
              domCheck,
              rendererErrors,
            },
            ok ? 0 : 1,
          );
        } catch (error) {
          writeReport(
            { ok: false, stage: 'executeJavaScript', error: String(error), rendererErrors },
            1,
          );
        }
      }, 1000);
    });
  }

  loadRendererContent(mainWindow);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      const nextWindow = createMainWindow();
      loadRendererContent(nextWindow);
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (cloudSyncService) {
    void cloudSyncService.disconnect();
    cloudSyncService = null;
  }
  if (dbManager) {
    dbManager.close();
    dbManager = null;
  }
});
