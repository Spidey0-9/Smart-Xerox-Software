import { describe, it } from 'vitest';
import { runPhase3E2E } from './phase3-e2e.engine.mjs';

/**
 * Phase 3 live end-to-end workflow (Milestone 7).
 *
 * Gated behind PHASE3_E2E=1 because it launches a real browser (Edge),
 * the real Electron GUI, and does full HTTP uploads — too heavy for the
 * default unit suite. Prerequisites: customer-web + desktop built (see
 * docs/phase3-integration.md for exact commands).
 */
const enabled = process.env['PHASE3_E2E'] === '1';

describe.skipIf(!enabled)('Phase 3 end-to-end: browser upload -> cloud -> desktop', () => {
  it('completes the full customer-to-desktop workflow', async () => {
    await runPhase3E2E();
  }, 300_000);
});
