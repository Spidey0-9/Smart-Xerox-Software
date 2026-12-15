import { useEffect, useState, type FormEvent } from 'react';
import type {
  CloudConnectionInfo,
  CloudSyncTriggerResult,
  DesktopCloudConnectInput,
  DesktopCloudSessionInfo,
  LocalAppSettings,
} from '@smart-xerox/shared-types';
import { ConnectionBadge, SectionHeader, SurfaceCard } from '@smart-xerox/ui';
import { Check, Cloud, Link2, RefreshCw, Save, Unlink } from 'lucide-react';

export interface SettingsViewProps {
  settings: LocalAppSettings;
  cloudSession: DesktopCloudSessionInfo | null;
  cloudConnection: CloudConnectionInfo;
  onSaveSettings: (patch: Partial<LocalAppSettings>) => Promise<void>;
  onConnectCloud: (input: DesktopCloudConnectInput) => Promise<void>;
  onDisconnectCloud: () => Promise<void>;
  onSyncNow: () => Promise<CloudSyncTriggerResult>;
}

export function SettingsView({
  settings,
  cloudSession,
  cloudConnection,
  onSaveSettings,
  onConnectCloud,
  onDisconnectCloud,
  onSyncNow,
}: SettingsViewProps) {
  // Local settings state
  const [shopName, setShopName] = useState(settings.shopName);
  const [downloadDirectory, setDownloadDirectory] = useState(settings.downloadDirectory);
  const [fileRetentionHours, setFileRetentionHours] = useState(String(settings.fileRetentionHours));
  const [cloudApiUrl, setCloudApiUrl] = useState(settings.cloudApiUrl);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Cloud pairing state
  const [pairUrl, setPairUrl] = useState(
    cloudSession?.cloudApiUrl || settings.cloudApiUrl || 'http://localhost:4000',
  );
  const [adminEmail, setAdminEmail] = useState(cloudSession?.adminEmail || '');
  const [adminPassword, setAdminPassword] = useState('');
  const [deviceName, setDeviceName] = useState(cloudSession?.deviceName || 'Counter Desktop');
  const [pairing, setPairing] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  useEffect(() => {
    setShopName(settings.shopName);
    setDownloadDirectory(settings.downloadDirectory);
    setFileRetentionHours(String(settings.fileRetentionHours));
    setCloudApiUrl(settings.cloudApiUrl);
  }, [settings]);

  const handleSubmitSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setSavedNotice(false);
    setErrorMessage(null);

    try {
      const parsedRetention = Number.parseInt(fileRetentionHours, 10);
      if (!Number.isFinite(parsedRetention) || parsedRetention < 1 || parsedRetention > 720) {
        throw new Error('File retention must be between 1 and 720 hours.');
      }

      await onSaveSettings({
        shopName: shopName.trim(),
        downloadDirectory: downloadDirectory.trim(),
        fileRetentionHours: parsedRetention,
        cloudApiUrl: cloudApiUrl.trim(),
      });
      setSavedNotice(true);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handlePairSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPairing(true);
    setPairError(null);
    setSyncMessage(null);
    try {
      await onConnectCloud({
        cloudApiUrl: pairUrl.trim(),
        email: adminEmail.trim(),
        password: adminPassword,
        deviceName: deviceName.trim() || undefined,
      });
      setAdminPassword('');
      setSyncMessage('Station registered and connected to outbound realtime channel.');
    } catch (error) {
      setPairError(error instanceof Error ? error.message : 'Cloud pairing failed.');
    } finally {
      setPairing(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncing(true);
    setPairError(null);
    setSyncMessage(null);
    try {
      const result = await onSyncNow();
      setSyncMessage(
        `Sync complete: ${result.syncedCount} new job(s) downloaded, ${result.skippedCount} already local${
          result.errors.length > 0 ? `, ${result.errors.length} error(s)` : ''
        }.`,
      );
      if (result.errors.length > 0) {
        setPairError(result.errors.join(' | '));
      }
    } catch (error) {
      setPairError(error instanceof Error ? error.message : 'Sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  const handleDisconnect = async () => {
    setPairError(null);
    setSyncMessage(null);
    await onDisconnectCloud();
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Settings"
        description="Pair this Windows desktop with your Smart Xerox Cloud shop account and configure local SQLite storage."
      />

      <SurfaceCard
        title="Cloud Station Connection"
        description="Outbound-only connection to apps/cloud-api. No desktop ports are exposed publicly."
        action={<ConnectionBadge state={cloudConnection.state} />}
      >
        {cloudSession?.paired ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <p className="text-slate-400">Connected Shop</p>
                <p className="mt-1 font-semibold text-slate-900">{cloudSession.shopName}</p>
              </div>
              <div>
                <p className="text-slate-400">Registered Device</p>
                <p className="mt-1 font-semibold text-slate-900">{cloudSession.deviceName}</p>
                <p className="truncate font-mono text-[11px] text-slate-500">
                  {cloudSession.deviceId}
                </p>
              </div>
              <div>
                <p className="text-slate-400">Cloud Endpoint</p>
                <p className="mt-1 truncate font-mono text-slate-800">{cloudSession.cloudApiUrl}</p>
              </div>
              <div>
                <p className="text-slate-400">Last Sync</p>
                <p className="mt-1 text-slate-700">
                  {cloudSession.lastSyncedAt
                    ? new Date(cloudSession.lastSyncedAt).toLocaleString()
                    : 'Waiting for first sync'}
                </p>
              </div>
            </div>

            <p className="text-xs text-slate-600">{cloudConnection.message}</p>

            {syncMessage ? (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
                {syncMessage}
              </div>
            ) : null}

            {pairError ? (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
                {pairError}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void handleSyncNow()}
                disabled={syncing}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Syncing...' : 'Sync Pending Jobs Now'}
              </button>

              <button
                type="button"
                onClick={() => void handleDisconnect()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-4 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50"
              >
                <Unlink className="h-3.5 w-3.5" />
                Unpair Station
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(event) => void handlePairSubmit(event)} className="max-w-2xl space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="pairUrl" className="block text-xs font-semibold text-slate-700">
                  Cloud API URL
                </label>
                <input
                  id="pairUrl"
                  type="url"
                  required
                  placeholder="http://localhost:4000"
                  value={pairUrl}
                  onChange={(event) => setPairUrl(event.target.value)}
                  className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="deviceName" className="block text-xs font-semibold text-slate-700">
                  Desktop Station Name
                </label>
                <input
                  id="deviceName"
                  type="text"
                  required
                  value={deviceName}
                  onChange={(event) => setDeviceName(event.target.value)}
                  className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="adminEmail" className="block text-xs font-semibold text-slate-700">
                  Shop Admin Email
                </label>
                <input
                  id="adminEmail"
                  type="email"
                  required
                  placeholder="owner@shop.com"
                  value={adminEmail}
                  onChange={(event) => setAdminEmail(event.target.value)}
                  className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="adminPassword"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Shop Admin Password
                </label>
                <input
                  id="adminPassword"
                  type="password"
                  required
                  value={adminPassword}
                  onChange={(event) => setAdminPassword(event.target.value)}
                  className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
                />
              </div>
            </div>

            <p className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
              <Cloud className="h-3.5 w-3.5 text-slate-400" />
              Signs in via Supabase Auth on Cloud API and registers a scoped shop device secret
              protected by Windows OS encryption.
            </p>

            {pairError ? (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
                {pairError}
              </div>
            ) : null}

            <div>
              <button
                type="submit"
                disabled={pairing}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-50"
              >
                <Link2 className="h-3.5 w-3.5" />
                {pairing ? 'Registering & Connecting...' : 'Sign In & Register Desktop'}
              </button>
            </div>
          </form>
        )}
      </SurfaceCard>

      <SurfaceCard
        title="Local Station Configuration"
        description="Validated in the Electron main process and stored in local SQLite."
      >
        <form onSubmit={(event) => void handleSubmitSettings(event)} className="max-w-2xl space-y-5">
          <div>
            <label htmlFor="shopName" className="block text-xs font-semibold text-slate-700">
              Shop Display Name
            </label>
            <input
              id="shopName"
              type="text"
              required
              value={shopName}
              onChange={(event) => setShopName(event.target.value)}
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 shadow-2xs focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="downloadDirectory" className="block text-xs font-semibold text-slate-700">
              Local Document Storage Directory
            </label>
            <input
              id="downloadDirectory"
              type="text"
              required
              value={downloadDirectory}
              onChange={(event) => setDownloadDirectory(event.target.value)}
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 shadow-2xs focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Downloaded customer files are verified with SHA-256 and magic-byte checks before saving here.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="fileRetentionHours" className="block text-xs font-semibold text-slate-700">
                Local File Retention (Hours)
              </label>
              <input
                id="fileRetentionHours"
                type="number"
                min={1}
                max={720}
                required
                value={fileRetentionHours}
                onChange={(event) => setFileRetentionHours(event.target.value)}
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 shadow-2xs focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="cloudApiUrl" className="block text-xs font-semibold text-slate-700">
                Default Cloud API Endpoint
              </label>
              <input
                id="cloudApiUrl"
                type="text"
                placeholder="http://localhost:4000"
                value={cloudApiUrl}
                onChange={(event) => setCloudApiUrl(event.target.value)}
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 shadow-2xs focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
              />
            </div>
          </div>

          {errorMessage ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
              {errorMessage}
            </div>
          ) : null}

          <div className="flex items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-700 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? 'Saving...' : 'Save Settings'}
            </button>
            {savedNotice ? (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                <Check className="h-3.5 w-3.5" />
                Saved to SQLite
              </span>
            ) : null}
          </div>
        </form>
      </SurfaceCard>
    </div>
  );
}
