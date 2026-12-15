import { useCallback, useEffect, useState } from 'react';
import type {
  ApproveJobInput,
  DashboardSummary,
  DesktopCloudConnectInput,
  DesktopCloudSessionInfo,
  JobWithDetails,
  LocalAppSettings,
  NavigationSection,
  PrinterRecord,
  PrintQueueItem,
  RejectJobInput,
  SystemStatusSnapshot,
} from '@smart-xerox/shared-types';
import { AlertCircle, BellRing, CheckCircle2, X } from 'lucide-react';
import { Sidebar } from './components/Sidebar.js';
import { TopBar } from './components/TopBar.js';
import { DashboardView } from './views/DashboardView.js';
import { IncomingRequestsView } from './views/IncomingRequestsView.js';
import { JobsListView } from './views/JobsListView.js';
import { PrintersView } from './views/PrintersView.js';
import { PrintingQueueView } from './views/PrintingQueueView.js';
import { QrCodeView } from './views/QrCodeView.js';
import { SettingsView } from './views/SettingsView.js';

interface ToastNotice {
  kind: 'success' | 'warning' | 'error';
  message: string;
}

export function App() {
  const [activeSection, setActiveSection] = useState<NavigationSection>('dashboard');
  const [focusedIncomingJobId, setFocusedIncomingJobId] = useState<string | null>(null);
  const [systemStatus, setSystemStatus] = useState<SystemStatusSnapshot | null>(null);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [settings, setSettings] = useState<LocalAppSettings | null>(null);
  const [cloudSession, setCloudSession] = useState<DesktopCloudSessionInfo | null>(null);
  const [jobs, setJobs] = useState<JobWithDetails[]>([]);
  const [printQueue, setPrintQueue] = useState<PrintQueueItem[]>([]);
  const [printers, setPrinters] = useState<PrinterRecord[]>([]);
  const [incomingBannerJob, setIncomingBannerJob] = useState<JobWithDetails | null>(null);
  const [toast, setToast] = useState<ToastNotice | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const showToast = useCallback((notice: ToastNotice) => {
    setToast(notice);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const loadWorkspaceState = useCallback(async (isInitial = false) => {
    if (isInitial) {
      setIsLoading(true);
    } else {
      setIsRefreshing(true);
    }
    setLoadError(null);

    try {
      const [
        statusData,
        summaryData,
        settingsData,
        sessionData,
        jobsData,
        queueData,
        printersData,
      ] = await Promise.all([
        window.smartXerox.getSystemStatus(),
        window.smartXerox.getDashboardSummary(),
        window.smartXerox.getSettings(),
        window.smartXerox.getCloudSession(),
        window.smartXerox.listJobs({ limit: 150 }),
        window.smartXerox.listPrintQueue(),
        window.smartXerox.listPrinters(),
      ]);

      setSystemStatus(statusData);
      setSummary(summaryData);
      setSettings(settingsData);
      setCloudSession(sessionData);
      setJobs(jobsData);
      setPrintQueue(queueData);
      setPrinters(printersData);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : 'Unable to communicate with desktop main process.',
      );
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspaceState(true);
  }, [loadWorkspaceState]);

  // Subscribe to real-time main-process events (incoming jobs + cloud connectivity changes)
  useEffect(() => {
    const unsubscribeJob = window.smartXerox.onIncomingJob((job) => {
      setIncomingBannerJob(job);
      void loadWorkspaceState(false);
    });

    const unsubscribeStatus = window.smartXerox.onCloudStatusChange((cloudStatus) => {
      setSystemStatus((prev) => (prev ? { ...prev, cloud: cloudStatus } : prev));
    });

    return () => {
      unsubscribeJob();
      unsubscribeStatus();
    };
  }, [loadWorkspaceState]);

  const handleSaveSettings = async (patch: Partial<LocalAppSettings>) => {
    const updated = await window.smartXerox.updateSettings(patch);
    setSettings(updated);
    const updatedStatus = await window.smartXerox.getSystemStatus();
    setSystemStatus(updatedStatus);
  };

  const handleConnectCloud = async (input: DesktopCloudConnectInput) => {
    const session = await window.smartXerox.connectCloudStation(input);
    setCloudSession(session);
    await loadWorkspaceState(false);
  };

  const handleDisconnectCloud = async () => {
    const session = await window.smartXerox.disconnectCloudStation();
    setCloudSession(session);
    await loadWorkspaceState(false);
  };

  const handleSyncNow = async () => {
    const result = await window.smartXerox.syncCloudNow();
    await loadWorkspaceState(false);
    return result;
  };

  const handleApproveJob = async (input: ApproveJobInput) => {
    const result = await window.smartXerox.approveJob(input);
    await loadWorkspaceState(false);
    if (result.cloudSynced) {
      showToast({
        kind: 'success',
        message: `Job ${result.job.jobReference} approved and added to Printing Queue (synced with cloud).`,
      });
    } else {
      showToast({
        kind: 'warning',
        message:
          result.cloudSyncError ??
          `Job ${result.job.jobReference} approved & queued locally. Cloud sync will retry automatically.`,
      });
    }
  };

  const handleRejectJob = async (input: RejectJobInput) => {
    const result = await window.smartXerox.rejectJob(input);
    await loadWorkspaceState(false);
    if (result.cloudSynced) {
      showToast({
        kind: 'success',
        message: `Job ${result.job.jobReference} rejected and synced with cloud.`,
      });
    } else {
      showToast({
        kind: 'warning',
        message:
          result.cloudSyncError ??
          `Job ${result.job.jobReference} rejected locally. Cloud sync will retry automatically.`,
      });
    }
  };

  const renderMainContent = () => {
    if (isLoading) {
      return (
        <div className="flex h-full items-center justify-center">
          <div className="text-center">
            <div className="mx-auto h-7 w-7 animate-spin rounded-full border-2 border-slate-200 border-t-indigo-600" />
            <p className="mt-3 text-xs font-medium text-slate-500">
              Initializing Smart Xerox console...
            </p>
          </div>
        </div>
      );
    }

    if (loadError || !systemStatus || !summary || !settings) {
      return (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-800">
          <p className="font-semibold">Desktop initialization error</p>
          <p className="mt-1 text-xs">{loadError ?? 'Required system state could not be loaded.'}</p>
        </div>
      );
    }

    switch (activeSection) {
      case 'dashboard':
        return (
          <DashboardView
            summary={summary}
            systemStatus={systemStatus}
            recentJobs={jobs.slice(0, 8)}
            onNavigate={setActiveSection}
          />
        );

      case 'incoming':
        return (
          <IncomingRequestsView
            jobs={jobs.filter(
              (job) => job.status === 'uploaded' || job.status === 'pending_review',
            )}
            printers={printers}
            defaultPrinterName={settings.defaultPrinterName}
            initialSelectedJobId={focusedIncomingJobId}
            onApprove={handleApproveJob}
            onReject={handleRejectJob}
            onRefreshJobs={() => loadWorkspaceState(false)}
          />
        );

      case 'queue':
        return <PrintingQueueView queueItems={printQueue} />;

      case 'completed':
        return (
          <JobsListView
            title="Completed Jobs"
            description="History of print jobs with confirmed completion and full status transition audit logs."
            emptyTitle="No completed jobs yet"
            emptyDescription="Completed print jobs are archived here in SQLite and cannot be accidentally reprinted on app restart."
            jobs={jobs.filter((job) => job.status === 'completed')}
          />
        );

      case 'rejected':
        return (
          <JobsListView
            title="Rejected Jobs"
            description="Customer submissions declined by the shop operator with recorded rejection reasons."
            emptyTitle="No rejected jobs"
            emptyDescription="Declined submissions remain logged here for traceability and never enter the printing queue."
            jobs={jobs.filter((job) => job.status === 'rejected')}
          />
        );

      case 'printers':
        return <PrintersView printers={printers} connectionInfo={systemStatus.printer} />;

      case 'qr-code':
        return (
          <QrCodeView
            settings={settings}
            cloudSession={cloudSession}
            onNavigate={setActiveSection}
          />
        );

      case 'settings':
        return (
          <SettingsView
            settings={settings}
            cloudSession={cloudSession}
            cloudConnection={systemStatus.cloud}
            onSaveSettings={handleSaveSettings}
            onConnectCloud={handleConnectCloud}
            onDisconnectCloud={handleDisconnectCloud}
            onSyncNow={handleSyncNow}
          />
        );
    }
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-50 text-slate-900">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        summary={summary}
        dbInitialized={systemStatus?.database.initialized ?? false}
        appVersion={systemStatus?.appVersion ?? '0.1.0'}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          shopName={settings?.shopName ?? 'Smart Xerox Station'}
          systemStatus={systemStatus}
          isRefreshing={isRefreshing}
          onRefresh={() => void loadWorkspaceState(false)}
        />

        {incomingBannerJob ? (
          <div className="flex items-center justify-between gap-3 border-b border-indigo-200 bg-indigo-50 px-6 py-2.5 text-xs text-indigo-900">
            <div className="flex min-w-0 items-center gap-2">
              <BellRing className="h-4 w-4 shrink-0 text-indigo-600" />
              <span className="truncate">
                New submission{' '}
                <span className="font-mono font-semibold">{incomingBannerJob.jobReference}</span>
                {incomingBannerJob.customerName ? ` from ${incomingBannerJob.customerName}` : ''} (
                {incomingBannerJob.files.length} verified file
                {incomingBannerJob.files.length === 1 ? '' : 's'}) downloaded locally.
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setFocusedIncomingJobId(incomingBannerJob.id);
                  setActiveSection('incoming');
                  setIncomingBannerJob(null);
                }}
                className="rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700"
              >
                Review Request
              </button>
              <button
                type="button"
                onClick={() => setIncomingBannerJob(null)}
                aria-label="Dismiss notification"
                className="rounded p-1 text-indigo-500 hover:bg-indigo-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ) : null}

        {toast ? (
          <div
            className={`flex items-center justify-between gap-3 border-b px-6 py-2.5 text-xs ${
              toast.kind === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : toast.kind === 'warning'
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            <div className="flex items-center gap-2">
              {toast.kind === 'success' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0" />
              )}
              <span>{toast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              aria-label="Dismiss message"
              className="rounded p-0.5 opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        <main className="flex-1 overflow-y-auto p-6 lg:p-8">{renderMainContent()}</main>
      </div>
    </div>
  );
}
