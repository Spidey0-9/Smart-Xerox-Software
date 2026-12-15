import type {
  CloudConnectionInfo,
  PrintConfig,
  PrinterConnectionInfo,
  PrinterRecord,
  UUID,
} from '@smart-xerox/shared-types';

/**
 * Contract for the Phase 2/3 Cloud Sync & Realtime Notification service.
 * In Phase 1, the desktop runs purely locally and reports an explicit
 * `not_configured` status until Supabase + Cloud API are connected.
 */
export interface CloudSyncService {
  getConnectionInfo(): CloudConnectionInfo;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
}

/**
 * Contract for the Phase 4 Windows Local Print Engine.
 * Must run exclusively in the Electron main process or a trusted local service.
 */
export interface WindowsPrintEngine {
  getConnectionSummary(): PrinterConnectionInfo;
  refreshInstalledPrinters(): Promise<PrinterRecord[]>;
  submitPrintJob(jobId: UUID, config: PrintConfig, idempotencyKey: string): Promise<void>;
}

export class UnconfiguredCloudSyncService implements CloudSyncService {
  private readonly getCloudUrl: () => string;

  constructor(getCloudUrl: () => string) {
    this.getCloudUrl = getCloudUrl;
  }

  getConnectionInfo(): CloudConnectionInfo {
    const endpoint = this.getCloudUrl().trim();
    return {
      state: 'not_configured',
      endpoint: endpoint.length > 0 ? endpoint : null,
      message:
        endpoint.length > 0
          ? 'Cloud endpoint saved. Realtime sync activates in Phase 2/3.'
          : 'Cloud API & Supabase realtime sync will be connected in Phase 2.',
      lastCheckedAt: new Date().toISOString(),
    };
  }

  async connect(): Promise<void> {
    // Implemented in Phase 2/3 with authenticated Supabase Realtime / WebSocket client.
  }

  async disconnect(): Promise<void> {
    // Implemented in Phase 2/3.
  }
}

export class DeferredWindowsPrintEngine implements WindowsPrintEngine {
  private readonly getStoredPrinters: () => PrinterRecord[];

  constructor(getStoredPrinters: () => PrinterRecord[]) {
    this.getStoredPrinters = getStoredPrinters;
  }

  getConnectionSummary(): PrinterConnectionInfo {
    const printers = this.getStoredPrinters();
    const defaultPrinter = printers.find((printer) => printer.isDefault) ?? null;
    const onlineCount = printers.filter((printer) => printer.isOnline).length;

    if (printers.length === 0) {
      return {
        state: 'not_configured',
        defaultPrinterName: null,
        detectedCount: 0,
        onlineCount: 0,
        message: 'Windows printer discovery and spooler integration activates in Phase 4.',
      };
    }

    return {
      state: onlineCount > 0 ? 'connected' : 'disconnected',
      defaultPrinterName: defaultPrinter?.displayName ?? null,
      detectedCount: printers.length,
      onlineCount,
      message:
        onlineCount > 0
          ? `${onlineCount} of ${printers.length} registered printer(s) online.`
          : 'No registered printers are currently online.',
    };
  }

  async refreshInstalledPrinters(): Promise<PrinterRecord[]> {
    return this.getStoredPrinters();
  }

  async submitPrintJob(): Promise<void> {
    throw new Error('Windows print engine submission is scheduled for Phase 4.');
  }
}
