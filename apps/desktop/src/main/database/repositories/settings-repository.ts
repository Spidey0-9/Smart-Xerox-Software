import type { LocalAppSettings } from '@smart-xerox/shared-types';
import type { DatabaseManager } from '../database-manager.js';

interface SettingRow {
  key: string;
  value: string;
}

export interface SettingsDefaults {
  downloadDirectory: string;
  fileRetentionHours: number;
  cloudApiUrl: string;
}

export class SettingsRepository {
  private readonly dbManager: DatabaseManager;
  private readonly defaults: SettingsDefaults;

  constructor(dbManager: DatabaseManager, defaults: SettingsDefaults) {
    this.dbManager = dbManager;
    this.defaults = defaults;
  }

  public getSettings(): LocalAppSettings {
    const conn = this.dbManager.getConnection();
    const rows = conn.prepare('SELECT key, value FROM app_settings').all<SettingRow>();
    const map = new Map<string, string>();
    for (const row of rows) {
      map.set(row.key, row.value);
    }

    const retentionParsed = Number(map.get('fileRetentionHours') ?? this.defaults.fileRetentionHours);

    return {
      shopName: map.get('shopName') ?? 'Smart Xerox Station',
      shopId: map.get('shopId') ?? '',
      defaultPrinterName: map.get('defaultPrinterName') ?? '',
      downloadDirectory: map.get('downloadDirectory') ?? this.defaults.downloadDirectory,
      fileRetentionHours: Number.isFinite(retentionParsed) && retentionParsed >= 1
        ? retentionParsed
        : this.defaults.fileRetentionHours,
      cloudApiUrl: map.get('cloudApiUrl') ?? this.defaults.cloudApiUrl,
    };
  }

  public updateSettings(patch: Partial<LocalAppSettings>): LocalAppSettings {
    const now = new Date().toISOString();
    this.dbManager.transaction(() => {
      const conn = this.dbManager.getConnection();
      const upsert = conn.prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`,
      );

      for (const [key, value] of Object.entries(patch)) {
        if (value !== undefined) {
          upsert.run(key, String(value), now);
        }
      }
    });

    return this.getSettings();
  }
}
