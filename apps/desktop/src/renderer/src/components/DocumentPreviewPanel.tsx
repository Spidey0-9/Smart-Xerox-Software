import { useCallback, useEffect, useRef, useState } from 'react';
import type { JobFilePreviewPayload, JobWithDetails } from '@smart-xerox/shared-types';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  FileText,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface DocumentPreviewPanelProps {
  job: JobWithDetails;
  selectedFileId: string | null;
  onSelectFile: (fileId: string) => void;
  onPageCountDiscovered?: (fileId: string, pageCount: number) => void;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2.5;
const ZOOM_STEP = 0.25;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function DocumentPreviewPanel({
  job,
  selectedFileId,
  onSelectFile,
  onPageCountDiscovered,
}: DocumentPreviewPanelProps) {
  const activeFile =
    job.files.find((f) => f.id === selectedFileId) ?? job.files[0] ?? null;

  const [preview, setPreview] = useState<JobFilePreviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [currentPage, setCurrentPage] = useState(1);
  const [numPages, setNumPages] = useState<number>(1);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);

  const loadFileBytes = useCallback(async () => {
    if (!activeFile) {
      setPreview(null);
      return;
    }
    setLoading(true);
    setError(null);
    setCurrentPage(1);
    setZoom(1);

    try {
      const payload = await window.smartXerox.getJobFilePreview(job.id, activeFile.id);
      setPreview(payload);
      if (payload.pageCount && payload.pageCount > 0) {
        setNumPages(payload.pageCount);
      } else {
        setNumPages(1);
      }
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : 'Unable to load document preview.');
    } finally {
      setLoading(false);
    }
  }, [activeFile?.id, job.id]);

  useEffect(() => {
    void loadFileBytes();
  }, [loadFileBytes]);

  // Close fullscreen on Escape key
  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen]);

  // Load PDF document via PDF.js safely (isEvalSupported: false, never runs document scripts)
  useEffect(() => {
    let cancelled = false;

    const cleanupPdf = async () => {
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {
          // ignore
        }
        renderTaskRef.current = null;
      }
      if (pdfDocRef.current) {
        try {
          await pdfDocRef.current.destroy();
        } catch {
          // ignore
        }
        pdfDocRef.current = null;
      }
    };

    if (!preview || preview.kind !== 'pdf' || !preview.base64Data) {
      void cleanupPdf();
      return;
    }

    const loadPdf = async () => {
      await cleanupPdf();
      try {
        const bytes = base64ToUint8Array(preview.base64Data as string);
        const loadingTask = pdfjsLib.getDocument({
          data: bytes,
          isEvalSupported: false,
          disableAutoFetch: true,
        });
        const doc = await loadingTask.promise;
        if (cancelled) {
          await doc.destroy();
          return;
        }
        pdfDocRef.current = doc;
        setNumPages(doc.numPages);
        setCurrentPage(1);
        if (activeFile && activeFile.pageCount !== doc.numPages) {
          onPageCountDiscovered?.(activeFile.id, doc.numPages);
        }
        await renderPdfPage(doc, 1, zoom);
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? `PDF preview error: ${err.message}`
              : 'Unable to render PDF document.',
          );
        }
      }
    };

    void loadPdf();

    return () => {
      cancelled = true;
      void cleanupPdf();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview?.fileId, preview?.base64Data]);

  const renderPdfPage = useCallback(
    async (doc: pdfjsLib.PDFDocumentProxy, pageNum: number, scaleFactor: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {
          // ignore
        }
      }

      const page = await doc.getPage(pageNum);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: scaleFactor * 1.15 });
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const task = page.render({ canvasContext: ctx, viewport });
      renderTaskRef.current = task;

      try {
        await task.promise;
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        if (name !== 'RenderingCancelledException') {
          throw err;
        }
      }
    },
    [],
  );

  // Re-render current PDF page when page number, zoom, or fullscreen toggles
  useEffect(() => {
    const doc = pdfDocRef.current;
    if (!doc || preview?.kind !== 'pdf') return;
    void renderPdfPage(doc, currentPage, zoom).catch((err) => {
      setError(err instanceof Error ? err.message : 'PDF page rendering failed.');
    });
  }, [currentPage, zoom, isFullscreen, preview?.kind, renderPdfPage]);

  const handleZoomOut = () => setZoom((z) => Math.max(MIN_ZOOM, Number((z - ZOOM_STEP).toFixed(2))));
  const handleZoomIn = () => setZoom((z) => Math.min(MAX_ZOOM, Number((z + ZOOM_STEP).toFixed(2))));
  const handleResetZoom = () => setZoom(1);

  const previewBody = (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
      {/* Multi-document selector tabs */}
      {job.files.length > 0 ? (
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-200 bg-slate-50/80 px-3 py-2">
          {job.files.map((file) => {
            const isSelected = activeFile?.id === file.id;
            const isImage =
              file.mimeType.startsWith('image/') || /\.(png|jpe?g)$/i.test(file.originalFilename);
            return (
              <button
                key={file.id}
                type="button"
                onClick={() => onSelectFile(file.id)}
                className={`inline-flex max-w-60 shrink-0 items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  isSelected
                    ? 'border-indigo-200 bg-white text-indigo-700 shadow-2xs'
                    : 'border-transparent text-slate-600 hover:bg-slate-200/50 hover:text-slate-900'
                }`}
              >
                {isImage ? (
                  <ImageIcon className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <FileText className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className="truncate">{file.originalFilename}</span>
                <span className="shrink-0 text-[10px] text-slate-400">
                  {file.pageCount ? `${file.pageCount}p` : formatBytes(file.fileSizeBytes)}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Preview Controls Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-white px-4 py-2.5">
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold text-slate-800">
            {activeFile?.originalFilename ?? 'No document selected'}
          </p>
          {activeFile ? (
            <p className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-500">
              <span>{formatBytes(activeFile.fileSizeBytes)}</span>
              <span>·</span>
              <span>
                {preview?.kind === 'pdf'
                  ? `${numPages} page${numPages === 1 ? '' : 's'}`
                  : activeFile.pageCount
                    ? `${activeFile.pageCount} page${activeFile.pageCount === 1 ? '' : 's'}`
                    : 'Page count N/A'}
              </span>
              {activeFile.sha256Hash ? (
                <>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1 text-emerald-700">
                    <ShieldCheck className="h-3 w-3" />
                    SHA-256 Verified
                  </span>
                </>
              ) : null}
            </p>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          {preview?.kind === 'pdf' ? (
            <div className="mr-1 inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                aria-label="Previous page"
                className="rounded-md p-1 text-slate-600 hover:bg-white disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="px-2 text-xs font-medium text-slate-700 tabular-nums">
                {currentPage} / {numPages}
              </span>
              <button
                type="button"
                disabled={currentPage >= numPages}
                onClick={() => setCurrentPage((p) => Math.min(numPages, p + 1))}
                aria-label="Next page"
                className="rounded-md p-1 text-slate-600 hover:bg-white disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          ) : null}

          {preview && preview.kind !== 'unsupported' ? (
            <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                disabled={zoom <= MIN_ZOOM}
                onClick={handleZoomOut}
                aria-label="Zoom out"
                className="rounded-md p-1 text-slate-600 hover:bg-white disabled:opacity-40"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <span className="min-w-11 text-center text-xs font-medium text-slate-700 tabular-nums">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                disabled={zoom >= MAX_ZOOM}
                onClick={handleZoomIn}
                aria-label="Zoom in"
                className="rounded-md p-1 text-slate-600 hover:bg-white disabled:opacity-40"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={handleResetZoom}
                title="Reset zoom to 100%"
                aria-label="Reset zoom"
                className="rounded-md p-1 text-slate-500 hover:bg-white hover:text-slate-800"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => setIsFullscreen((prev) => !prev)}
            title={isFullscreen ? 'Exit full screen (Esc)' : 'Full-screen preview'}
            aria-label={isFullscreen ? 'Exit full screen' : 'Full-screen preview'}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="h-3.5 w-3.5" />
                Exit
              </>
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Viewport */}
      <div className="relative flex-1 overflow-auto bg-slate-100/90 p-5">
        {loading ? (
          <div className="flex h-full min-h-72 flex-col items-center justify-center">
            <div className="h-7 w-7 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-600" />
            <p className="mt-3 text-xs font-medium text-slate-500">
              Loading verified document preview...
            </p>
          </div>
        ) : error ? (
          <div className="flex h-full min-h-72 flex-col items-center justify-center text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-rose-100 text-rose-600">
              <AlertCircle className="h-5 w-5" />
            </div>
            <p className="mt-3 text-sm font-semibold text-slate-800">Preview Unavailable</p>
            <p className="mt-1 max-w-md text-xs text-slate-600">{error}</p>
            <button
              type="button"
              onClick={() => void loadFileBytes()}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry Preview
            </button>
          </div>
        ) : !preview ? (
          <div className="flex h-full min-h-72 items-center justify-center text-xs text-slate-500">
            Select a document above to preview.
          </div>
        ) : preview.kind === 'pdf' ? (
          <div className="flex min-h-full items-start justify-center">
            <canvas
              ref={canvasRef}
              className="rounded-md bg-white shadow-md ring-1 ring-slate-200"
            />
          </div>
        ) : preview.kind === 'image' && preview.base64Data ? (
          <div className="flex min-h-full items-center justify-center">
            <img
              src={`data:${preview.mimeType};base64,${preview.base64Data}`}
              alt={preview.originalFilename}
              style={{
                transform: `scale(${zoom})`,
                transformOrigin: 'center top',
              }}
              className="max-h-[70vh] max-w-full rounded-md bg-white object-contain shadow-md ring-1 ring-slate-200 transition-transform duration-150"
            />
          </div>
        ) : (
          <div className="flex h-full min-h-72 flex-col items-center justify-center text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-amber-50 text-amber-600 ring-1 ring-amber-200">
              <ShieldAlert className="h-6 w-6" />
            </div>
            <h3 className="mt-3 text-sm font-semibold text-slate-900">
              {preview.originalFilename}
            </h3>
            <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-600">
              In-app sandboxed preview supports PDF, JPG, and PNG documents. Word documents
              ({formatBytes(preview.fileSizeBytes)}) are verified and stored safely without
              executing macros or launching external Office applications.
            </p>
          </div>
        )}
      </div>
    </div>
  );

  if (isFullscreen) {
    return (
      <div
        className="fixed inset-0 z-50 flex flex-col bg-slate-900/70 p-4 backdrop-blur-xs sm:p-6"
        role="dialog"
        aria-modal="true"
        aria-label={`Full-screen preview of ${activeFile?.originalFilename ?? 'document'}`}
      >
        <div className="h-full w-full">{previewBody}</div>
      </div>
    );
  }

  return previewBody;
}
