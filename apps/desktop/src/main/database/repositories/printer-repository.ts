import type { PrinterAvailability, PrinterRecord } from '@smart-xerox/shared-types';
import type { DatabaseManager } from '../database-manager.js';

interface PrinterRow {
  name: string;
  display_name: string;
  status: PrinterAvailability;
  is_default: number;
  is_online: number;
  capabilities_json: string | null;
  last_seen_at: string;
}

export class PrinterRepository {
  private readonly dbManager: DatabaseManager;

  constructor(dbManager: DatabaseManager) {
    this.dbManager = dbManager;
  }

  public listPrinters(): PrinterRecord[] {
    const conn = this.dbManager.getConnection();
    const rows = conn
      .prepare('SELECT * FROM printers ORDER BY is_default DESC, display_name ASC')
      .all<PrinterRow>();

    return rows.map((row) => ({
      name: row.name,
      displayName: row.display_name,
      status: row.status,
      isDefault: row.is_default === 1,
      isOnline: row.is_online === 1,
      capabilitiesJson: row.capabilities_json,
      lastSeenAt: row.last_seen_at,
    }));
  }

  public upsertPrinter(printer: PrinterRecord): void {
    const conn = this.dbManager.getConnection();
    conn
      .prepare(
        `INSERT INTO printers (
          name, display_name, status, is_default, is_online, capabilities_json, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET
          display_name = excluded.display_name,
          status = excluded.status,
          is_default = excluded.is_default,
          is_online = excluded.is_online,
          capabilities_json = excluded.capabilities_json,
          last_seen_at = excluded.last_seen_at`,
      )
      .run(
        printer.name,
        printer.displayName,
        printer.status,
        printer.isDefault ? 1 : 0,
        printer.isOnline ? 1 : 0,
        printer.capabilitiesJson,
        printer.lastSeenAt,
      );
  }
}
