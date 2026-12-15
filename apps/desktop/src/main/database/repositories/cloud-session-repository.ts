import type { DesktopCloudSessionInfo, ISODateString, UUID } from '@smart-xerox/shared-types';
import type { DatabaseManager } from '../database-manager.js';

export interface SecretProtector {
  protect(plaintext: string): string;
  unprotect(stored: string): string;
}

export const plainSecretProtector: SecretProtector = {
  protect: (plaintext) => `plain:${plaintext}`,
  unprotect: (stored) => (stored.startsWith('plain:') ? stored.slice('plain:'.length) : stored),
};

export interface StoredCloudSession {
  cloudApiUrl: string;
  shopId: UUID;
  shopName: string;
  shopSlug: string;
  uploadUrl: string;
  deviceId: UUID;
  deviceName: string;
  deviceSecret: string;
  adminEmail: string | null;
  lastSyncedAt: ISODateString | null;
  updatedAt: ISODateString;
}

interface CloudSessionRow {
  id: string;
  cloud_api_url: string;
  shop_id: string;
  shop_name: string;
  shop_slug: string;
  upload_url: string;
  device_id: string;
  device_name: string;
  device_secret: string;
  admin_email: string | null;
  last_synced_at: string | null;
  updated_at: string;
}

export class CloudSessionRepository {
  private readonly dbManager: DatabaseManager;
  private readonly protector: SecretProtector;

  constructor(dbManager: DatabaseManager, protector: SecretProtector = plainSecretProtector) {
    this.dbManager = dbManager;
    this.protector = protector;
  }

  public getSession(): StoredCloudSession | null {
    const conn = this.dbManager.getConnection();
    const row = conn
      .prepare('SELECT * FROM cloud_device_sessions WHERE id = ?')
      .get<CloudSessionRow>('primary');
    if (!row) {
      return null;
    }

    return {
      cloudApiUrl: row.cloud_api_url,
      shopId: row.shop_id,
      shopName: row.shop_name,
      shopSlug: row.shop_slug,
      uploadUrl: row.upload_url,
      deviceId: row.device_id,
      deviceName: row.device_name,
      deviceSecret: this.protector.unprotect(row.device_secret),
      adminEmail: row.admin_email,
      lastSyncedAt: row.last_synced_at,
      updatedAt: row.updated_at,
    };
  }

  public getPublicSessionInfo(): DesktopCloudSessionInfo {
    const session = this.getSession();
    if (!session) {
      return {
        paired: false,
        cloudApiUrl: null,
        shopId: null,
        shopName: null,
        deviceId: null,
        deviceName: null,
        adminEmail: null,
        lastSyncedAt: null,
      };
    }

    return {
      paired: true,
      cloudApiUrl: session.cloudApiUrl,
      shopId: session.shopId,
      shopName: session.shopName,
      deviceId: session.deviceId,
      deviceName: session.deviceName,
      adminEmail: session.adminEmail,
      lastSyncedAt: session.lastSyncedAt,
    };
  }

  public saveSession(input: Omit<StoredCloudSession, 'updatedAt'>): StoredCloudSession {
    const now = new Date().toISOString();
    const protectedSecret = this.protector.protect(input.deviceSecret);

    const conn = this.dbManager.getConnection();
    conn
      .prepare(
        `INSERT INTO cloud_device_sessions (
          id, cloud_api_url, shop_id, shop_name, shop_slug, upload_url,
          device_id, device_name, device_secret, admin_email, last_synced_at, updated_at
        ) VALUES ('primary', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          cloud_api_url = excluded.cloud_api_url,
          shop_id = excluded.shop_id,
          shop_name = excluded.shop_name,
          shop_slug = excluded.shop_slug,
          upload_url = excluded.upload_url,
          device_id = excluded.device_id,
          device_name = excluded.device_name,
          device_secret = excluded.device_secret,
          admin_email = excluded.admin_email,
          last_synced_at = excluded.last_synced_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        input.cloudApiUrl,
        input.shopId,
        input.shopName,
        input.shopSlug,
        input.uploadUrl,
        input.deviceId,
        input.deviceName,
        protectedSecret,
        input.adminEmail,
        input.lastSyncedAt,
        now,
      );

    return { ...input, updatedAt: now };
  }

  public updateSyncTimestamp(timestampIso: ISODateString): void {
    const conn = this.dbManager.getConnection();
    conn
      .prepare('UPDATE cloud_device_sessions SET last_synced_at = ?, updated_at = ? WHERE id = ?')
      .run(timestampIso, timestampIso, 'primary');
  }

  public updateShopMetadata(shopName: string, shopSlug: string, uploadUrl: string): void {
    const now = new Date().toISOString();
    const conn = this.dbManager.getConnection();
    conn
      .prepare(
        'UPDATE cloud_device_sessions SET shop_name = ?, shop_slug = ?, upload_url = ?, updated_at = ? WHERE id = ?',
      )
      .run(shopName, shopSlug, uploadUrl, now, 'primary');
  }

  public clearSession(): void {
    const conn = this.dbManager.getConnection();
    conn.prepare('DELETE FROM cloud_device_sessions WHERE id = ?').run('primary');
  }
}
