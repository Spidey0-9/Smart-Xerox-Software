import { app, BrowserWindow, ipcMain } from 'electron';
import { IPC_CHANNELS, type SystemStatusSnapshot } from '@smart-xerox/shared-types';
import {
  approveJobInputSchema,
  desktopCloudConnectInputSchema,
  filePreviewRequestSchema,
  listJobsQuerySchema,
  printConfigInputSchema,
  rejectJobInputSchema,
  updateSettingsInputSchema,
  uuidSchema,
} from '@smart-xerox/validation';
import type {
  DatabaseManager,
  JobRepository,
  PrinterRepository,
  SettingsRepository,
} from './database/index.js';
import type { LiveCloudSyncService } from './services/cloud-sync-service.js';
import { loadJobFilePreview } from './services/document-preview.js';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
import type { WindowsPrintEngine } from './services/contracts.js';

export interface IpcContext {
  dbManager: DatabaseManager;
  jobRepository: JobRepository;
  printerRepository: PrinterRepository;
  settingsRepository: SettingsRepository;
  cloudSyncService: LiveCloudSyncService;
  printEngine: WindowsPrintEngine;
}

export function registerIpcHandlers(ctx: IpcContext): void {
  ipcMain.handle(IPC_CHANNELS.SYSTEM_GET_STATUS, (): SystemStatusSnapshot => {
    return {
      appVersion: app.getVersion(),
      platform: `${process.platform} (${process.arch})`,
      database: ctx.dbManager.getHealth(),
      cloud: ctx.cloudSyncService.getConnectionInfo(),
      printer: ctx.printEngine.getConnectionSummary(),
    };
  });

  ipcMain.handle(IPC_CHANNELS.DASHBOARD_GET_SUMMARY, () => {
    return ctx.jobRepository.getDashboardSummary();
  });

  ipcMain.handle(IPC_CHANNELS.JOBS_LIST, (_event, rawQuery: unknown) => {
    const parsedQuery = listJobsQuerySchema.parse(rawQuery);
    return ctx.jobRepository.listJobs(parsedQuery);
  });

  ipcMain.handle(IPC_CHANNELS.JOBS_GET_BY_ID, (_event, rawJobId: unknown) => {
    const jobId = uuidSchema.parse(rawJobId);
    return ctx.jobRepository.getJobById(jobId);
  });

  ipcMain.handle(IPC_CHANNELS.JOBS_GET_FILE_PREVIEW, async (_event, rawPayload: unknown) => {
    const { jobId, fileId } = filePreviewRequestSchema.parse(rawPayload);
    return loadJobFilePreview(
      ctx.jobRepository,
      jobId,
      fileId,
      ctx.settingsRepository.getSettings().downloadDirectory,
    );
  });

  ipcMain.handle(
    IPC_CHANNELS.JOBS_UPDATE_PRINT_CONFIG,
    (_event, rawJobId: unknown, rawConfig: unknown) => {
      const jobId = uuidSchema.parse(rawJobId);
      const config = printConfigInputSchema.parse(rawConfig);
      return ctx.jobRepository.updatePrintConfig(jobId, config);
    },
  );

  ipcMain.handle(IPC_CHANNELS.JOBS_APPROVE, async (_event, rawInput: unknown) => {
    const parsed = approveJobInputSchema.parse(rawInput);
    return ctx.cloudSyncService.approveAndSyncJob(parsed);
  });

  ipcMain.handle(IPC_CHANNELS.JOBS_REJECT, async (_event, rawInput: unknown) => {
    const parsed = rejectJobInputSchema.parse(rawInput);
    return ctx.cloudSyncService.rejectAndSyncJob(parsed);
  });

  ipcMain.handle(IPC_CHANNELS.QUEUE_LIST, () => {
    return ctx.jobRepository.listPrintQueue();
  });

  // Prints a clean shop QR poster (QR + shop name + upload URL) from a
  // hidden window so only the poster — not the whole console — prints.
  ipcMain.handle(IPC_CHANNELS.QR_PRINT, async () => {
    const qr = await ctx.cloudSyncService.getShopQrCode();
    if (!qr) {
      throw new Error('Connect this station to Cloud API before printing the shop QR code.');
    }
    const posterWindow = new BrowserWindow({
      show: false,
      width: 640,
      height: 760,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    try {
      const html = [
        '<!doctype html><html><head><meta charset="utf-8"><title>Smart Xerox QR</title>',
        '<style>body{font-family:Arial,Helvetica,sans-serif;text-align:center;padding:48px 32px;color:#0f172a}',
        'svg{width:360px;height:360px}h1{font-size:26px;margin:0 0 8px}p{font-size:14px;color:#475569}</style></head><body>',
        `<h1>${escapeHtml(qr.shopName)}</h1>`,
        qr.qrSvg,
        '<p>Scan with your phone camera to upload documents over mobile data.<br>No login needed.</p>',
        `<p>${escapeHtml(qr.uploadUrl)}</p>`,
        '</body></html>',
      ].join('');
      await posterWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('QR print timed out.')), 30_000);
        posterWindow.webContents.print({ silent: false, printBackground: true }, () => {
          clearTimeout(timer);
          resolve();
        });
      });
    } finally {
      if (!posterWindow.isDestroyed()) posterWindow.close();
    }
  });

  ipcMain.handle(IPC_CHANNELS.PRINTERS_LIST, () => {
    return ctx.printerRepository.listPrinters();
  });

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET, () => {
    return ctx.settingsRepository.getSettings();
  });

  ipcMain.handle(IPC_CHANNELS.SETTINGS_UPDATE, (_event, rawPatch: unknown) => {
    const parsedPatch = updateSettingsInputSchema.parse(rawPatch);
    return ctx.settingsRepository.updateSettings(parsedPatch);
  });

  ipcMain.handle(IPC_CHANNELS.CLOUD_GET_SESSION, () => {
    return ctx.cloudSyncService.getSessionInfo();
  });

  ipcMain.handle(IPC_CHANNELS.CLOUD_CONNECT, async (_event, rawInput: unknown) => {
    const parsed = desktopCloudConnectInputSchema.parse(rawInput);
    return ctx.cloudSyncService.connectWithAdminCredentials(parsed);
  });

  ipcMain.handle(IPC_CHANNELS.CLOUD_DISCONNECT, async () => {
    return ctx.cloudSyncService.unpair();
  });

  ipcMain.handle(IPC_CHANNELS.CLOUD_SYNC_NOW, async () => {
    return ctx.cloudSyncService.syncPendingJobs();
  });

  ipcMain.handle(IPC_CHANNELS.QR_GET_CONFIG, async () => {
    return ctx.cloudSyncService.getShopQrCode();
  });

  ipcMain.handle(IPC_CHANNELS.QR_ROTATE, async () => {
    const qr = await ctx.cloudSyncService.getShopQrCode();
    if (!qr) {
      throw new Error('Connect this station to Cloud API before managing shop QR codes.');
    }
    return qr;
  });
}
