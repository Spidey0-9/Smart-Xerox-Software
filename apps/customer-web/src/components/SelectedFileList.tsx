import { FileText, Image as ImageIcon, Trash2 } from 'lucide-react';
import { formatFileSize, type ValidatedCustomerFile } from '../lib/file-check.js';

export interface SelectedFileListProps {
  files: ValidatedCustomerFile[];
  disabled?: boolean;
  onRemove: (id: string) => void;
}

export function SelectedFileList({ files, disabled = false, onRemove }: SelectedFileListProps) {
  if (files.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
          Selected Documents ({files.length})
        </h2>
        <span className="text-xs text-slate-500 tabular-nums">
          Total: {formatFileSize(files.reduce((sum, item) => sum + item.file.size, 0))}
        </span>
      </div>

      <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
        {files.map((item) => {
          const isImage =
            item.extension === 'jpg' || item.extension === 'jpeg' || item.extension === 'png';
          return (
            <li key={item.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                  {isImage ? <ImageIcon className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-900">{item.file.name}</p>
                  <p className="text-xs text-slate-500">
                    <span className="uppercase">{item.extension}</span> ·{' '}
                    {formatFileSize(item.file.size)}
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={disabled}
                onClick={() => onRemove(item.id)}
                aria-label={`Remove ${item.file.name}`}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
