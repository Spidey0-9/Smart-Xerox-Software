import { useEffect, useState } from 'react';
import type {
  ApproveJobInput,
  ColorMode,
  DuplexMode,
  JobWithDetails,
  PaperSize,
  PrinterRecord,
  RejectJobInput,
} from '@smart-xerox/shared-types';
import { JobStatusBadge } from '@smart-xerox/ui';
import {
  AlertTriangle,
  CheckCircle2,
  Minus,
  Plus,
  Printer,
  XCircle,
} from 'lucide-react';

export interface ReviewConfigPanelProps {
  job: JobWithDetails;
  printers: PrinterRecord[];
  defaultPrinterName: string;
  onApprove: (input: ApproveJobInput) => Promise<void>;
  onReject: (input: RejectJobInput) => Promise<void>;
}

const PAGE_RANGE_REGEX = /^(all|\d+(-\d+)?(,\s*\d+(-\d+)?)*)$/i;

export function ReviewConfigPanel({
  job,
  printers,
  defaultPrinterName,
  onApprove,
  onReject,
}: ReviewConfigPanelProps) {
  const [copies, setCopies] = useState<number>(job.printConfig?.copies ?? 1);
  const [pageRange, setPageRange] = useState<string>(job.printConfig?.pageRange ?? 'all');
  const [paperSize, setPaperSize] = useState<PaperSize>(job.printConfig?.paperSize ?? 'A4');
  const [colorMode, setColorMode] = useState<ColorMode>(job.printConfig?.colorMode ?? 'bw');
  const [duplexMode, setDuplexMode] = useState<DuplexMode>(job.printConfig?.duplexMode ?? 'single');
  const [targetPrinterName, setTargetPrinterName] = useState<string>(
    job.printConfig?.targetPrinterName ?? defaultPrinterName ?? '',
  );

  const [submitting, setSubmitting] = useState<'approve' | 'reject' | null>(null);
  const [showRejectConfirm, setShowRejectConfirm] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  // Sync draft settings whenever the operator switches to a different incoming job
  useEffect(() => {
    setCopies(job.printConfig?.copies ?? 1);
    setPageRange(job.printConfig?.pageRange ?? 'all');
    setPaperSize(job.printConfig?.paperSize ?? 'A4');
    setColorMode(job.printConfig?.colorMode ?? 'bw');
    setDuplexMode(job.printConfig?.duplexMode ?? 'single');
    setTargetPrinterName(job.printConfig?.targetPrinterName ?? defaultPrinterName ?? '');
    setShowRejectConfirm(false);
    setRejectionReason('');
    setActionError(null);
    setSubmitting(null);
  }, [job.id, job.printConfig, defaultPrinterName]);

  const trimmedRange = pageRange.trim();
  const isRangeValid = trimmedRange.length > 0 && PAGE_RANGE_REGEX.test(trimmedRange);
  const isCopiesValid = Number.isInteger(copies) && copies >= 1 && copies <= 999;
  const canReview = job.status === 'pending_review';

  const totalPages = job.files.reduce((sum, f) => sum + (f.pageCount ?? 0), 0);
  const hasKnownPages = job.files.some((f) => f.pageCount !== null);

  const handleAccept = async () => {
    if (!canReview || submitting) return;
    if (!isCopiesValid) {
      setActionError('Copies must be a whole number between 1 and 999.');
      return;
    }
    if (!isRangeValid) {
      setActionError('Page range must be "all" or valid numbers/ranges like "1-3, 5".');
      return;
    }

    setSubmitting('approve');
    setActionError(null);
    try {
      await onApprove({
        jobId: job.id,
        printConfig: {
          copies,
          pageRange: trimmedRange,
          colorMode,
          duplexMode,
          paperSize,
          targetPrinterName: targetPrinterName.trim() ? targetPrinterName.trim() : null,
        },
        idempotencyKey: `ui-approve:${job.id}`,
      });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Failed to approve job.');
    } finally {
      setSubmitting(null);
    }
  };

  const handleConfirmReject = async () => {
    if (!canReview || submitting) return;
    setSubmitting('reject');
    setActionError(null);
    try {
      await onReject({
        jobId: job.id,
        reason: rejectionReason.trim() || undefined,
        idempotencyKey: `ui-reject:${job.id}`,
      });
      setShowRejectConfirm(false);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Failed to reject job.');
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xs">
      {/* Header */}
      <div className="border-b border-slate-100 px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-sm font-bold text-slate-900">{job.jobReference}</span>
          <JobStatusBadge status={job.status} />
        </div>
        <div className="mt-1.5 space-y-0.5 text-xs text-slate-600">
          <p className="font-medium text-slate-800">
            {job.customerName ?? 'Anonymous Customer'}
            {job.customerPhone ? ` · ${job.customerPhone}` : ''}
          </p>
          <p className="text-[11px] text-slate-500">
            Submitted {new Date(job.createdAt).toLocaleString()} · {job.files.length} file
            {job.files.length === 1 ? '' : 's'}
            {hasKnownPages ? ` · ${totalPages} page${totalPages === 1 ? '' : 's'}` : ''}
          </p>
        </div>
      </div>

      {/* Print Settings Configuration */}
      <div className="flex-1 space-y-4 p-4">
        <p className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
          Print Configuration
        </p>

        {/* Copies Stepper */}
        <div>
          <label htmlFor="copiesInput" className="block text-xs font-semibold text-slate-700">
            Copies
          </label>
          <div className="mt-1.5 flex items-center gap-2">
            <button
              type="button"
              disabled={!canReview || copies <= 1}
              onClick={() => setCopies((c) => Math.max(1, c - 1))}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              aria-label="Decrease copies"
            >
              <Minus className="h-4 w-4" />
            </button>
            <input
              id="copiesInput"
              type="number"
              min={1}
              max={999}
              disabled={!canReview}
              value={copies}
              onChange={(event) => {
                const parsed = Number.parseInt(event.target.value, 10);
                setCopies(Number.isFinite(parsed) ? parsed : 1);
              }}
              className="h-9 w-20 rounded-lg border border-slate-300 bg-white text-center text-sm font-semibold text-slate-900 tabular-nums focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none disabled:bg-slate-50"
            />
            <button
              type="button"
              disabled={!canReview || copies >= 999}
              onClick={() => setCopies((c) => Math.min(999, c + 1))}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              aria-label="Increase copies"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Page Range */}
        <div>
          <label htmlFor="pageRangeInput" className="block text-xs font-semibold text-slate-700">
            Page Range
          </label>
          <input
            id="pageRangeInput"
            type="text"
            disabled={!canReview}
            placeholder="all or 1-3, 5"
            value={pageRange}
            onChange={(event) => setPageRange(event.target.value)}
            className={`mt-1.5 block w-full rounded-lg border bg-white px-3 py-2 text-xs text-slate-900 focus:ring-2 focus:outline-none disabled:bg-slate-50 ${
              isRangeValid
                ? 'border-slate-300 focus:border-indigo-500 focus:ring-indigo-100'
                : 'border-rose-300 focus:border-rose-500 focus:ring-rose-100'
            }`}
          />
          {!isRangeValid ? (
            <p className="mt-1 text-[11px] text-rose-600">
              Use &ldquo;all&rdquo; or comma-separated pages/ranges (e.g. 1-4, 7).
            </p>
          ) : null}
        </div>

        {/* Paper Size */}
        <div>
          <label htmlFor="paperSizeSelect" className="block text-xs font-semibold text-slate-700">
            Paper Size
          </label>
          <select
            id="paperSizeSelect"
            disabled={!canReview}
            value={paperSize}
            onChange={(event) => setPaperSize(event.target.value as PaperSize)}
            className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none disabled:bg-slate-50"
          >
            <option value="A4">A4 (210 × 297 mm)</option>
            <option value="A3">A3 (297 × 420 mm)</option>
            <option value="Letter">Letter (8.5 × 11 in)</option>
            <option value="Legal">Legal (8.5 × 14 in)</option>
          </select>
        </div>

        {/* Colour / Black & White */}
        <div>
          <span className="block text-xs font-semibold text-slate-700">Colour Mode</span>
          <div className="mt-1.5 grid grid-cols-2 gap-2">
            {(
              [
                { id: 'bw', label: 'Black & White' },
                { id: 'color', label: 'Colour' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={!canReview}
                onClick={() => setColorMode(opt.id)}
                className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                  colorMode === opt.id
                    ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                } disabled:opacity-50`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Duplex Mode */}
        <div>
          <span className="block text-xs font-semibold text-slate-700">Sides</span>
          <div className="mt-1.5 grid grid-cols-2 gap-2">
            {(
              [
                { id: 'single', label: 'Single-Sided' },
                { id: 'double', label: 'Double-Sided' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={!canReview}
                onClick={() => setDuplexMode(opt.id)}
                className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                  duplexMode === opt.id
                    ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                } disabled:opacity-50`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Printer Selector */}
        <div>
          <label htmlFor="printerSelect" className="block text-xs font-semibold text-slate-700">
            Target Printer
          </label>
          <div className="relative mt-1.5">
            <select
              id="printerSelect"
              disabled={!canReview}
              value={targetPrinterName}
              onChange={(event) => setTargetPrinterName(event.target.value)}
              className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none disabled:bg-slate-50"
            >
              <option value="">Default Printer (Assign in Print Engine)</option>
              {printers.map((printer) => (
                <option key={printer.name} value={printer.name}>
                  {printer.displayName} {printer.isDefault ? '(Default)' : ''} — {printer.status}
                </option>
              ))}
              {defaultPrinterName &&
              !printers.some((p) => p.name === defaultPrinterName) ? (
                <option value={defaultPrinterName}>{defaultPrinterName} (Configured Default)</option>
              ) : null}
            </select>
          </div>
          <p className="mt-1 flex items-center gap-1 text-[11px] text-slate-500">
            <Printer className="h-3 w-3 shrink-0 text-slate-400" />
            Accept queues the job locally; physical printing connects in Phase 4.
          </p>
        </div>

        {actionError ? (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {actionError}
          </div>
        ) : null}

        {/* Confirmation Dialog before Rejection */}
        {showRejectConfirm ? (
          <div className="space-y-3 rounded-xl border border-rose-200 bg-rose-50/70 p-3.5">
            <div className="flex items-start gap-2 text-xs text-rose-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <div>
                <p className="font-semibold">Confirm Rejection</p>
                <p className="mt-0.5 text-[11px] text-rose-700">
                  This request will be marked rejected and will never enter the printing queue.
                </p>
              </div>
            </div>
            <div>
              <label
                htmlFor="rejectionReasonInput"
                className="block text-[11px] font-semibold text-rose-900"
              >
                Reason (Optional)
              </label>
              <textarea
                id="rejectionReasonInput"
                rows={2}
                maxLength={500}
                placeholder="e.g. Blurry scan, wrong document, customer cancelled"
                value={rejectionReason}
                onChange={(event) => setRejectionReason(event.target.value)}
                className="mt-1 block w-full rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-rose-400 focus:ring-2 focus:ring-rose-100 focus:outline-none"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={submitting !== null}
                onClick={() => void handleConfirmReject()}
                className="flex-1 rounded-lg bg-rose-600 px-3 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {submitting === 'reject' ? 'Rejecting...' : 'Confirm Reject'}
              </button>
              <button
                type="button"
                disabled={submitting !== null}
                onClick={() => setShowRejectConfirm(false)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Primary Review Actions Footer */}
      <div className="border-t border-slate-100 bg-slate-50/60 p-4">
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={!canReview || submitting !== null}
            onClick={() => setShowRejectConfirm(true)}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-2.5 text-xs font-bold tracking-wide text-rose-700 uppercase transition-colors hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <XCircle className="h-4 w-4" />
            Reject
          </button>

          <button
            type="button"
            disabled={!canReview || submitting !== null || !isCopiesValid || !isRangeValid}
            onClick={() => void handleAccept()}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2.5 text-xs font-bold tracking-wide text-white uppercase shadow-xs transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <CheckCircle2 className="h-4 w-4" />
            {submitting === 'approve' ? 'Queuing...' : 'Accept'}
          </button>
        </div>
      </div>
    </div>
  );
}
