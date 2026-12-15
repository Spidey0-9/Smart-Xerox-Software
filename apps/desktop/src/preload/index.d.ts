import type { DesktopApi } from '@smart-xerox/shared-types';

declare global {
  interface Window {
    readonly smartXerox: DesktopApi;
  }
}

export {};
