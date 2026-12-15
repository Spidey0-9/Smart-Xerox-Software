import type { PrinterConnectionInfo, PrinterRecord } from '@smart-xerox/shared-types';
import { ConnectionBadge, EmptyState, SectionHeader, SurfaceCard } from '@smart-xerox/ui';
import { Printer } from 'lucide-react';

export interface PrintersViewProps {
  printers: PrinterRecord[];
  connectionInfo: PrinterConnectionInfo;
}

export function PrintersView({ printers, connectionInfo }: PrintersViewProps) {
  return (
    <div className="space-y-6">
      <SectionHeader
        title="Printer Management"
        description="Local Windows printers persisted in SQLite and managed through the Electron main-process print service."
      />

      <SurfaceCard
        title="Installed Printers"
        description={connectionInfo.message}
        action={<ConnectionBadge state={connectionInfo.state} />}
      >
        {printers.length === 0 ? (
          <EmptyState
            icon={<Printer className="h-5 w-5" />}
            title="No printers registered yet"
            description="Automated Windows printer enumeration, default printer selection, and spooler tracking will be activated in Phase 4 inside the Electron main-process print engine."
          />
        ) : (
          <div className="divide-y divide-slate-100">
            {printers.map((printer) => (
              <div key={printer.name} className="flex items-center justify-between py-3.5">
                <div>
                  <p className="text-sm font-medium text-slate-900">
                    {printer.displayName}
                    {printer.isDefault ? (
                      <span className="ml-2 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                        Default
                      </span>
                    ) : null}
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-slate-500">{printer.name}</p>
                </div>
                <ConnectionBadge
                  state={printer.isOnline ? 'connected' : 'disconnected'}
                  labelOverride={printer.status}
                />
              </div>
            ))}
          </div>
        )}
      </SurfaceCard>
    </div>
  );
}
