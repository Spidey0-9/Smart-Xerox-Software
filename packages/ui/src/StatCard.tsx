import type { ReactNode } from 'react';

export interface StatCardProps {
  label: string;
  value: number | string;
  caption?: string;
  icon?: ReactNode;
  accent?: 'slate' | 'amber' | 'blue' | 'emerald' | 'rose';
}

const ACCENT_CLASSES: Record<NonNullable<StatCardProps['accent']>, string> = {
  slate: 'bg-slate-100 text-slate-700',
  amber: 'bg-amber-50 text-amber-700',
  blue: 'bg-blue-50 text-blue-700',
  emerald: 'bg-emerald-50 text-emerald-700',
  rose: 'bg-rose-50 text-rose-700',
};

export function StatCard({ label, value, caption, icon, accent = 'slate' }: StatCardProps) {
  return (
    <div className="rounded-xl border border-slate-200/90 bg-white p-5 shadow-xs transition-colors hover:border-slate-300">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">{label}</p>
          <p className="mt-2 text-3xl font-semibold tracking-tight text-slate-900 tabular-nums">
            {value}
          </p>
        </div>
        {icon ? (
          <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${ACCENT_CLASSES[accent]}`}>
            {icon}
          </div>
        ) : null}
      </div>
      {caption ? <p className="mt-3 text-xs text-slate-500">{caption}</p> : null}
    </div>
  );
}
