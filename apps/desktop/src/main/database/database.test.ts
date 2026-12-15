import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { InvalidJobStatusTransitionError } from '@smart-xerox/shared-types';
import {
  CloudSessionRepository,
  DatabaseManager,
  JobRepository,
  PrinterRepository,
  SettingsRepository,
} from './index.js';

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'smart-xerox-db-test-'));
  tempDirs.push(dir);
  return join(dir, 'smart-xerox.sqlite');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('SQLite DatabaseManager & Repositories', () => {
  it('initializes schema migrations idempotently and enables WAL mode on disk', () => {
    const dbPath = createTempDbPath();
    const manager = new DatabaseManager(dbPath);
    const health = manager.initialize();

    expect(health.initialized).toBe(true);
    expect(health.schemaVersion).toBe(3);
    expect(health.appliedMigrations).toEqual([
      '001_initial_schema',
      '002_cloud_session',
      '003_print_queue',
    ]);
    expect(health.journalMode.toLowerCase()).toBe('wal');
    expect(health.tableCount).toBe(11); // 10 domain tables + schema_migrations

    // Re-opening the same DB file should not re-run migrations or fail
    manager.close();
    const reopened = new DatabaseManager(dbPath);
    const reopenedHealth = reopened.initialize();
    expect(reopenedHealth.schemaVersion).toBe(3);
    expect(reopenedHealth.appliedMigrations).toEqual([
      '001_initial_schema',
      '002_cloud_session',
      '003_print_queue',
    ]);
    reopened.close();
  });

  it('persists jobs across restarts, enforces validated status transitions, and records event history', () => {
    const dbPath = createTempDbPath();
    const manager = new DatabaseManager(dbPath);
    manager.initialize();

    const jobs = new JobRepository(manager);
    const jobId = randomUUID();
    const shopId = randomUUID();
    const fileId = randomUUID();

    const created = jobs.createJob({
      id: jobId,
      shopId,
      jobReference: 'SX-2026-0001',
      customerName: 'Aarav Patel',
      customerPhone: '+919876543210',
      initialStatus: 'uploaded',
      files: [
        {
          id: fileId,
          originalFilename: 'assignment.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 245_000,
          pageCount: 12,
          downloadStatus: 'downloaded',
        },
      ],
    });

    expect(created.status).toBe('uploaded');
    expect(created.files).toHaveLength(1);
    expect(created.printConfig?.copies).toBe(1);
    expect(created.statusEvents).toHaveLength(1);

    // Valid transitions: uploaded -> pending_review -> approved -> queued -> printing -> completed
    jobs.transitionJobStatus(jobId, 'pending_review', { actor: 'system', note: 'Files downloaded' });
    jobs.transitionJobStatus(jobId, 'approved', { actor: 'owner', note: 'Verified PDF preview' });
    jobs.transitionJobStatus(jobId, 'queued', { actor: 'print-engine' });
    jobs.transitionJobStatus(jobId, 'printing', { actor: 'print-engine' });
    const completed = jobs.transitionJobStatus(jobId, 'completed', {
      actor: 'print-engine',
      note: 'Spooler confirmed completion',
    });

    expect(completed.status).toBe('completed');
    expect(completed.statusEvents).toHaveLength(6);

    // Prevent accidental re-printing of a completed job
    expect(() => jobs.transitionJobStatus(jobId, 'printing')).toThrow(
      InvalidJobStatusTransitionError,
    );

    const summary = jobs.getDashboardSummary();
    expect(summary.totalSubmissionsToday).toBe(1);
    expect(summary.completedJobs).toBe(1);
    expect(summary.pendingApprovals).toBe(0);

    // Verify persistence across restart
    manager.close();
    const restartedManager = new DatabaseManager(dbPath);
    restartedManager.initialize();
    const restartedJobs = new JobRepository(restartedManager);
    const persisted = restartedJobs.getJobById(jobId);

    expect(persisted?.id).toBe(jobId);
    expect(persisted?.status).toBe('completed');
    expect(persisted?.statusEvents).toHaveLength(6);
    restartedManager.close();
  });

  it('persists local settings and printer records', () => {
    const dbPath = createTempDbPath();
    const manager = new DatabaseManager(dbPath);
    manager.initialize();

    const settingsRepo = new SettingsRepository(manager, {
      downloadDirectory: 'C:\\SmartXerox\\downloads',
      fileRetentionHours: 24,
      cloudApiUrl: '',
    });

    const initial = settingsRepo.getSettings();
    expect(initial.shopName).toBe('Smart Xerox Station');
    expect(initial.fileRetentionHours).toBe(24);

    const updated = settingsRepo.updateSettings({
      shopName: 'Campus Print Hub',
      fileRetentionHours: 48,
      cloudApiUrl: 'https://api.smartxerox.local',
    });
    expect(updated.shopName).toBe('Campus Print Hub');
    expect(updated.fileRetentionHours).toBe(48);

    const printerRepo = new PrinterRepository(manager);
    printerRepo.upsertPrinter({
      name: 'HP_LaserJet_M404',
      displayName: 'HP LaserJet Pro M404dn',
      status: 'online',
      isDefault: true,
      isOnline: true,
      capabilitiesJson: JSON.stringify({ duplex: true, color: false }),
      lastSeenAt: new Date().toISOString(),
    });

    const printers = printerRepo.listPrinters();
    expect(printers).toHaveLength(1);
    expect(printers[0]?.isDefault).toBe(true);

    const sessionRepo = new CloudSessionRepository(manager);
    expect(sessionRepo.getSession()).toBeNull();
    sessionRepo.saveSession({
      cloudApiUrl: 'http://localhost:4000',
      shopId: randomUUID(),
      shopName: 'Campus Print Hub',
      shopSlug: 'campus-print-hub',
      uploadUrl: 'http://localhost:5174/s/campus-print-hub',
      deviceId: randomUUID(),
      deviceName: 'Counter PC',
      deviceSecret: 'super-secret-device-key',
      adminEmail: 'owner@campus.local',
      lastSyncedAt: null,
    });
    const loadedSession = sessionRepo.getSession();
    expect(loadedSession?.deviceSecret).toBe('super-secret-device-key');
    expect(sessionRepo.getPublicSessionInfo().paired).toBe(true);

    manager.close();
  });
});
