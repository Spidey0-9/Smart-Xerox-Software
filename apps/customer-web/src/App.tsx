import { useEffect, useState, type FormEvent } from 'react';
import { AlertCircle, Printer, QrCode, Send, ShieldCheck } from 'lucide-react';
import { FileDropzone } from './components/FileDropzone.js';
import { SelectedFileList } from './components/SelectedFileList.js';
import { SubmissionConfirmation } from './components/SubmissionConfirmation.js';
import {
  fetchPublicShop,
  requestAnonymousUploadToken,
  uploadCustomerSubmission,
  type PublicShopRecord,
  type SubmissionCreatedResponse,
} from './lib/api.js';
import {
  validateSelectedFiles,
  type FileCheckError,
  type ValidatedCustomerFile,
} from './lib/file-check.js';

function resolveShopSlugFromLocation(): string | null {
  const params = new URLSearchParams(window.location.search);
  const querySlug = params.get('shop')?.trim();
  if (querySlug) return querySlug;

  const segments = window.location.pathname
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments[0] === 's' && segments[1]) {
    return decodeURIComponent(segments[1]);
  }
  if (segments[0] === 'shop' && segments[1]) {
    return decodeURIComponent(segments[1]);
  }
  if (segments.length === 1 && segments[0]) {
    return decodeURIComponent(segments[0]);
  }
  return null;
}

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `web-${crypto.randomUUID()}`;
  }
  return `web-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function App() {
  const [shopSlug, setShopSlug] = useState<string | null>(() => resolveShopSlugFromLocation());
  const [manualSlugInput, setManualSlugInput] = useState('');

  const [shop, setShop] = useState<PublicShopRecord | null>(null);
  const [loadingShop, setLoadingShop] = useState(false);
  const [shopError, setShopError] = useState<string | null>(null);

  const [selectedFiles, setSelectedFiles] = useState<ValidatedCustomerFile[]>([]);
  const [fileErrors, setFileErrors] = useState<FileCheckError[]>([]);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');

  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => createIdempotencyKey());
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<{
    response: SubmissionCreatedResponse;
    filenames: string[];
  } | null>(null);

  useEffect(() => {
    if (!shopSlug) {
      setShop(null);
      setShopError(null);
      return;
    }

    let cancelled = false;
    setLoadingShop(true);
    setShopError(null);

    fetchPublicShop(shopSlug)
      .then((resolved) => {
        if (!cancelled) {
          setShop(resolved);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setShop(null);
          setShopError(
            error instanceof Error
              ? error.message
              : 'This shop QR code could not be verified. Please scan the shop QR again.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingShop(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [shopSlug]);

  const handleFilesSelected = async (incoming: File[]) => {
    setSubmitError(null);
    const { accepted, errors } = await validateSelectedFiles(incoming, selectedFiles.length);
    if (accepted.length > 0) {
      setSelectedFiles((prev) => [...prev, ...accepted]);
      // New file set deserves a fresh idempotency key
      setIdempotencyKey(createIdempotencyKey());
    }
    setFileErrors(errors);
  };

  const handleRemoveFile = (id: string) => {
    setSelectedFiles((prev) => prev.filter((item) => item.id !== id));
    setIdempotencyKey(createIdempotencyKey());
  };

  const handleManualShopOpen = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleaned = manualSlugInput.trim().toLowerCase();
    if (!cleaned) return;
    window.history.pushState({}, '', `/s/${encodeURIComponent(cleaned)}`);
    setShopSlug(cleaned);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!shop || selectedFiles.length === 0 || uploading) return;

    setUploading(true);
    setUploadProgress(5);
    setSubmitError(null);

    try {
      const tokenRes = await requestAnonymousUploadToken(shop.slug);
      setUploadProgress(15);

      const response = await uploadCustomerSubmission({
        shopSlug: shop.slug,
        uploadToken: tokenRes.uploadToken,
        files: selectedFiles.map((item) => item.file),
        customerName,
        customerPhone,
        idempotencyKey,
        onProgress: (percent) => {
          setUploadProgress(Math.max(15, percent));
        },
      });

      setConfirmed({
        response,
        filenames: selectedFiles.map((item) => item.file.name),
      });
    } catch (error) {
      setSubmitError(
        error instanceof Error ? error.message : 'Upload failed. Please try again.',
      );
    } finally {
      setUploading(false);
    }
  };

  const handleSendMore = () => {
    setConfirmed(null);
    setSelectedFiles([]);
    setFileErrors([]);
    setUploadProgress(0);
    setSubmitError(null);
    setIdempotencyKey(createIdempotencyKey());
  };

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-6 sm:py-10">
      <div className="mx-auto w-full max-w-lg space-y-5">
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs">
              <Printer className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-bold tracking-tight text-slate-900">Smart Xerox</p>
              <p className="text-[11px] text-slate-500">Instant Document Upload</p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200">
            <ShieldCheck className="h-3.5 w-3.5" />
            No Login Needed
          </span>
        </header>

        {!shopSlug ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-xs">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-indigo-50 text-indigo-600">
              <QrCode className="h-6 w-6" />
            </div>
            <h1 className="mt-3 text-lg font-semibold text-slate-900">Scan a Shop QR Code</h1>
            <p className="mt-1 text-sm text-slate-600">
              Point your phone camera at the Smart Xerox QR code displayed at the photocopy shop
              counter to send documents over mobile data.
            </p>
            <form onSubmit={handleManualShopOpen} className="mt-5 flex gap-2">
              <input
                type="text"
                placeholder="Or enter shop code (e.g. campus-xerox)"
                value={manualSlugInput}
                onChange={(event) => setManualSlugInput(event.target.value)}
                className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                Open
              </button>
            </form>
          </div>
        ) : loadingShop ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-xs">
            <div className="mx-auto h-7 w-7 animate-spin rounded-full border-2 border-slate-200 border-t-indigo-600" />
            <p className="mt-3 text-sm text-slate-600">Connecting to shop...</p>
          </div>
        ) : shopError || !shop ? (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center">
            <AlertCircle className="mx-auto h-7 w-7 text-rose-600" />
            <h1 className="mt-2 text-base font-semibold text-rose-900">Shop Unavailable</h1>
            <p className="mt-1 text-sm text-rose-700">{shopError ?? 'Shop not found.'}</p>
          </div>
        ) : confirmed ? (
          <SubmissionConfirmation
            shopName={shop.name}
            submission={confirmed.response}
            submittedFilenames={confirmed.filenames}
            onSendMore={handleSendMore}
          />
        ) : (
          <form onSubmit={(event) => void handleSubmit(event)} className="space-y-5">
            <div className="rounded-2xl border border-indigo-100 bg-white p-4 shadow-2xs">
              <p className="text-[11px] font-semibold tracking-wider text-indigo-600 uppercase">
                Sending To Shop
              </p>
              <h1 className="mt-0.5 text-lg font-bold text-slate-900">{shop.name}</h1>
              <p className="mt-1 text-xs text-slate-500">
                Files transfer securely over mobile data. The shop operator will review before
                printing.
              </p>
            </div>

            <FileDropzone disabled={uploading} onFilesSelected={(files) => void handleFilesSelected(files)} />

            {fileErrors.length > 0 ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
                <p className="font-semibold">Some files could not be added:</p>
                <ul className="mt-1 space-y-1">
                  {fileErrors.map((err, idx) => (
                    <li key={`${err.filename}-${idx}`}>
                      <span className="font-medium">{err.filename}:</span> {err.reason}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <SelectedFileList
              files={selectedFiles}
              disabled={uploading}
              onRemove={handleRemoveFile}
            />

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs space-y-3">
              <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
                Your Details (Optional)
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="customerName" className="block text-xs font-medium text-slate-700">
                    Your Name
                  </label>
                  <input
                    id="customerName"
                    type="text"
                    maxLength={120}
                    disabled={uploading}
                    placeholder="e.g. Priya"
                    value={customerName}
                    onChange={(event) => setCustomerName(event.target.value)}
                    className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label htmlFor="customerPhone" className="block text-xs font-medium text-slate-700">
                    Phone Number
                  </label>
                  <input
                    id="customerPhone"
                    type="tel"
                    maxLength={40}
                    disabled={uploading}
                    placeholder="Optional"
                    value={customerPhone}
                    onChange={(event) => setCustomerPhone(event.target.value)}
                    className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none disabled:bg-slate-50"
                  />
                </div>
              </div>
            </div>

            {uploading ? (
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-4">
                <div className="flex items-center justify-between text-xs font-semibold text-indigo-900">
                  <span>Uploading documents securely...</span>
                  <span className="tabular-nums">{uploadProgress}%</span>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-indigo-200">
                  <div
                    className="h-full rounded-full bg-indigo-600 transition-all duration-200"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>
              </div>
            ) : null}

            {submitError ? (
              <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span>{submitError}</span>
              </div>
            ) : null}

            <button
              type="submit"
              disabled={selectedFiles.length === 0 || uploading}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-3.5 text-base font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 active:bg-indigo-800 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              <Send className="h-4 w-4" />
              {uploading
                ? `Uploading (${uploadProgress}%)...`
                : `Send ${selectedFiles.length || ''} Document${selectedFiles.length === 1 ? '' : 's'} to Shop`}
            </button>
          </form>
        )}

        <footer className="pt-2 text-center text-[11px] text-slate-400">
          Files are stored privately and automatically deleted after processing.
        </footer>
      </div>
    </div>
  );
}
