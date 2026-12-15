import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC_CHANNELS,
  type ApproveJobInput,
  type CloudConnectionInfo,
  type DesktopApi,
  type DesktopCloudConnectInput,
  type JobWithDetails,
  type ListJobsQuery,
  type LocalAppSettings,
  type PrintConfigDraft,
  type RejectJobInput,
} from '@smart-xerox/shared-types';

const desktopApi: DesktopApi = {
  getSystemStatus: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_GET_STATUS),
  getDashboardSummary: () => ipcRenderer.invoke(IPC_CHANNELS.DASHBOARD_GET_SUMMARY),
  listJobs: (query?: ListJobsQuery) => ipcRenderer.invoke(IPC_CHANNELS.JOBS_LIST, query),
  getJobById: (jobId: string) => ipcRenderer.invoke(IPC_CHANNELS.JOBS_GET_BY_ID, jobId),
  getJobFilePreview: (jobId: string, fileId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.JOBS_GET_FILE_PREVIEW, { jobId, fileId }),
  updateJobPrintConfig: (jobId: string, config: PrintConfigDraft) =>
    ipcRenderer.invoke(IPC_CHANNELS.JOBS_UPDATE_PRINT_CONFIG, jobId, config),
  approveJob: (input: ApproveJobInput) => ipcRenderer.invoke(IPC_CHANNELS.JOBS_APPROVE, input),
  rejectJob: (input: RejectJobInput) => ipcRenderer.invoke(IPC_CHANNELS.JOBS_REJECT, input),
  listPrintQueue: () => ipcRenderer.invoke(IPC_CHANNELS.QUEUE_LIST),
  printShopQrCode: () => ipcRenderer.invoke(IPC_CHANNELS.QR_PRINT),
  listPrinters: () => ipcRenderer.invoke(IPC_CHANNELS.PRINTERS_LIST),
  getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
  updateSettings: (patch: Partial<LocalAppSettings>) =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_UPDATE, patch),
  getCloudSession: () => ipcRenderer.invoke(IPC_CHANNELS.CLOUD_GET_SESSION),
  connectCloudStation: (input: DesktopCloudConnectInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.CLOUD_CONNECT, input),
  disconnectCloudStation: () => ipcRenderer.invoke(IPC_CHANNELS.CLOUD_DISCONNECT),
  syncCloudNow: () => ipcRenderer.invoke(IPC_CHANNELS.CLOUD_SYNC_NOW),
  getShopQrCode: () => ipcRenderer.invoke(IPC_CHANNELS.QR_GET_CONFIG),
  rotateShopQrCode: () => ipcRenderer.invoke(IPC_CHANNELS.QR_ROTATE),
  onIncomingJob: (listener: (job: JobWithDetails) => void) => {
    const handler = (_event: IpcRendererEvent, job: JobWithDetails) => listener(job);
    ipcRenderer.on(IPC_CHANNELS.EVENT_INCOMING_JOB, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.EVENT_INCOMING_JOB, handler);
    };
  },
  onCloudStatusChange: (listener: (status: CloudConnectionInfo) => void) => {
    const handler = (_event: IpcRendererEvent, status: CloudConnectionInfo) => listener(status);
    ipcRenderer.on(IPC_CHANNELS.EVENT_CLOUD_STATUS, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.EVENT_CLOUD_STATUS, handler);
    };
  },
};

contextBridge.exposeInMainWorld('smartXerox', desktopApi);
