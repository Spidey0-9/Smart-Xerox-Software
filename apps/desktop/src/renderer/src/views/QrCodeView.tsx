import { useEffect, useState } from 'react';
import type {
  DesktopCloudSessionInfo,
  LocalAppSettings,
  NavigationSection,
  ShopQrCodePayload,
} from '@smart-xerox/shared-types';
import { EmptyState, SectionHeader, SurfaceCard } from '@smart-xerox/ui';
import { Check, Copy, Download, Printer, QrCode, RefreshCw, Settings } from 'lucide-react';

export interface QrCodeViewProps {
  settings: LocalAppSettings;
  cloudSession: DesktopCloudSessionInfo | null;
  onNavigate: (section: NavigationSection) => void;
}

export function QrCodeView({ settings, cloudSession, onNavigate }: QrCodeViewProps) {
  const [qrPayload, setQrPayload] = useState<ShopQrCodePayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadQrCode = async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = await window.smartXerox.getShopQrCode();
      setQrPayload(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load shop QR code.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (cloudSession?.paired) {
      void loadQrCode();
    } else {
      setQrPayload(null);
    }
  }, [cloudSession?.paired, cloudSession?.shopId]);

  const handleCopyUrl = async () => {
    if (!qrPayload) return;
    try {
      await navigator.clipboard.writeText(qrPayload.uploadUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  const [printing, setPrinting] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);

  const handlePrintQr = async () => {
    setPrinting(true);
    setPrintError(null);
    try {
      await window.smartXerox.printShopQrCode();
    } catch (err) {
      setPrintError(err instanceof Error ? err.message : 'Unable to print the QR poster.');
    } finally {
      setPrinting(false);
    }
  };

  const handleDownloadSvg = () => {
    if (!qrPayload) return;
    const blob = new Blob([qrPayload.qrSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `smart-xerox-qr-${qrPayload.qrSlug}.svg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title="QR Code Management"
        description="Display this unique shop QR code at your counter so customers can upload documents over mobile data without accounts or shop Wi-Fi."
        action={
          cloudSession?.paired ? (
            <button
              type="button"
              onClick={() => void loadQrCode()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh QR
            </button>
          ) : null
        }
      />

      {!cloudSession?.paired ? (
        <SurfaceCard
          title="Shop Upload QR Code"
          description="Connect this desktop station to your shop account to load your unique QR code."
        >
          <EmptyState
            icon={<QrCode className="h-5 w-5" />}
            title="Station not paired with Cloud API"
            description={`Station "${settings.shopName}" is not yet connected to a cloud shop account. Open Settings to sign in as your shop ADMIN and register this desktop.`}
            action={
              <button
                type="button"
                onClick={() => onNavigate('settings')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                <Settings className="h-3.5 w-3.5" />
                Open Cloud Pairing in Settings
              </button>
            }
          />
        </SurfaceCard>
      ) : loading && !qrPayload ? (
        <SurfaceCard title="Loading Shop QR Code">
          <p className="text-xs text-slate-500">Generating QR code from registered shop slug...</p>
        </SurfaceCard>
      ) : error ? (
        <SurfaceCard title="QR Code Error">
          <p className="text-xs text-rose-700">{error}</p>
        </SurfaceCard>
      ) : qrPayload ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <SurfaceCard
            title={qrPayload.shopName}
            description="Scannable customer upload QR code (SVG vector ready for counter printing)"
          >
            <div className="flex flex-col items-center">
              <div
                className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
                dangerouslySetInnerHTML={{ __html: qrPayload.qrSvg }}
              />
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copied ? 'URL Copied' : 'Copy Upload URL'}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSvg}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download SVG Poster
                </button>
                <button
                  type="button"
                  onClick={() => void handlePrintQr()}
                  disabled={printing}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-xs hover:bg-slate-50 disabled:opacity-50"
                >
                  <Printer className="h-3.5 w-3.5" />
                  {printing ? 'Opening Print...' : 'Print QR Poster'}
                </button>
                {printError ? (
                  <p className="w-full text-center text-xs text-rose-700">{printError}</p>
                ) : null}
              </div>
            </div>
          </SurfaceCard>

          <SurfaceCard
            title="Shop QR Details"
            description="Customers who scan this QR code upload strictly to your shop"
          >
            <dl className="space-y-4 text-xs">
              <div>
                <dt className="font-semibold text-slate-500 uppercase">Unique Upload URL</dt>
                <dd className="mt-1 break-all rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-slate-800">
                  {qrPayload.uploadUrl}
                </dd>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <dt className="font-semibold text-slate-500 uppercase">Shop Slug</dt>
                  <dd className="mt-1 font-mono font-medium text-slate-900">{qrPayload.qrSlug}</dd>
                </div>
                <div>
                  <dt className="font-semibold text-slate-500 uppercase">Shop Tenant ID</dt>
                  <dd className="mt-1 truncate font-mono text-slate-700" title={qrPayload.shopId}>
                    {qrPayload.shopId}
                  </dd>
                </div>
              </div>
              <div className="rounded-lg border border-indigo-100 bg-indigo-50/60 p-3.5 text-slate-700 leading-relaxed">
                <p className="font-semibold text-indigo-900">How customer submission works:</p>
                <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-xs text-slate-600">
                  <li>Customer scans the QR code on mobile data (no login or Wi-Fi needed).</li>
                  <li>Cloud API validates file signatures, computes SHA-256, and stores files privately.</li>
                  <li>This desktop downloads &amp; verifies files into Incoming Requests automatically.</li>
                  <li>Printing never starts automatically — you review and approve first.</li>
                </ol>
              </div>
            </dl>
          </SurfaceCard>
        </div>
      ) : null}
    </div>
  );
}
