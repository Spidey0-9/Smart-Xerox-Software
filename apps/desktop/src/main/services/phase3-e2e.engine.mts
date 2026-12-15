/**
 * Phase 3 end-to-end harness (verification script, not production code).
 *
 * Exercises the REAL production code paths:
 *   customer-web (built dist, served over HTTP, driven in Microsoft Edge
 *   via CDP file-input upload) -> cloud-api Express routes + WS hub ->
 *   desktop LiveCloudSyncService (login, device registration, WS,
 *   signed download, SHA-256 + signature verification, SQLite) ->
 *   Electron GUI showing the incoming job.
 *
 * The only substituted boundary is Supabase itself (Docker Desktop is
 * unavailable in this environment): repository/storage/auth are the
 * interface-identical test doubles from apps/cloud-api/tests/fakes.ts,
 * with signed URLs served over real local HTTP. Everything else —
 * routes, authz policy checks, WS protocol, desktop sync, downloader,
 * SQLite persistence — is production code.
 *
 * Run (gated): PHASE3_E2E=1 pnpm --filter @smart-xerox/desktop exec vitest run src/main/services/phase3-e2e.test.ts
 * (customer-web + desktop must be built first; customer-web with
 *  VITE_CLOUD_API_BASE_URL=http://127.0.0.1:4100 — see docs/phase3-integration.md)
 */
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { createApp } from '../../../../cloud-api/src/app.js';
import { loadConfig } from '../../../../cloud-api/src/config.js';
import { FakeAuthService, FakeCloudRepository } from '../../../../cloud-api/tests/fakes.js';
import {
  CloudSessionRepository,
  DatabaseManager,
  JobRepository,
  SettingsRepository,
  plainSecretProtector,
} from '../database/index.js';
import { LiveCloudSyncService } from './cloud-sync-service.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(HERE, '../../../../..');
const SHOTS_DIR = join(ROOT, 'docs', 'phase3-screenshots');
const WORK_DIR = join(tmpdir(), `sx-phase3-e2e-${Date.now()}`);
mkdirSync(SHOTS_DIR, { recursive: true });
mkdirSync(WORK_DIR, { recursive: true });

/** Builds a structurally valid one-page PDF (correct xref offsets) so the
 *  desktop PDF preview renders a real page in screenshots. */
function buildValidPdf(): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const content = 'BT /F1 24 Tf 72 720 Td (Smart Xerox Phase 3 E2E Test) Tj ET';
  objects[3] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  let pdf = '%PDF-1.7\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefStart = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}
const PDF_BYTES = buildValidPdf();
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const PDF_PATH = join(WORK_DIR, 'thesis.pdf');
const PNG_PATH = join(WORK_DIR, 'id-card.png');
writeFileSync(PDF_PATH, PDF_BYTES);
writeFileSync(PNG_PATH, PNG_BYTES);

const results: Array<{ step: string; ok: boolean; detail: string }> = [];
function record(step: string, ok: boolean, detail = '') {
  results.push({ step, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? ` — ${detail}` : ''}`);
}
function assert(step: string, condition: boolean, detail = '') {
  record(step, condition, detail);
  if (!condition) throw new Error(`E2E assertion failed: ${step} ${detail}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function listenExact(server: Server, port: number, label: string): Promise<number> {
  // Exact ports are required: customer-web defaults to
  // http://localhost:4000 (or VITE_CLOUD_API_BASE_URL baked at build time
  // to http://127.0.0.1:4100 in older builds), so the harness API must
  // listen on 4000 for the browser flow to reach it.
  await new Promise<void>((res, rej) => {
    server.once('error', rej);
    server.listen(port, '127.0.0.1', () => res());
  }).catch((error) => {
    throw new Error(
      `${label} port ${port} is unavailable (${String(error)}). ` +
        'Kill leftover harness processes (headless Edge/Electron from a previous E2E run) and retry.',
    );
  });
  return port;
}

/** Kill leftover headless browsers from previous harness runs, identified
 *  by our unique temp profile marker / debug port (never user browsers). */
function killLeftovers(marker: string): void {
  try {
    execFileSync(
      'powershell',
      [
        '-NoProfile', '-Command',
        `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.Name -ne 'powershell.exe' -and $_.CommandLine -like '*${marker}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ],
      { stdio: 'ignore', timeout: 30_000 },
    );
  } catch {
    /* best effort */
  }
}

// ---------------------------------------------------------------------------
// Harness storage: real HTTP serving of stored bytes (signed-URL stand-in)
// ---------------------------------------------------------------------------
class HarnessStorage {
  objects = new Map<string, { body: Buffer; contentType: string }>();
  baseUrl = '';
  async upload(input: { path: string; body: Buffer; contentType: string }): Promise<void> {
    this.objects.set(input.path, { body: input.body, contentType: input.contentType });
  }
  async createSignedUrl(path: string, ttlSeconds: number) {
    void ttlSeconds;
    return {
      url: `${this.baseUrl}/${path.split('/').map(encodeURIComponent).join('/')}`,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    };
  }
  async delete(paths: string[]): Promise<void> {
    for (const p of paths) this.objects.delete(p);
  }
}

// ---------------------------------------------------------------------------
// Minimal CDP client
// ---------------------------------------------------------------------------
class Cdp {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id) as any;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      }
    });
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.once('open', () => res());
      this.ws.once('error', rej);
    });
  }
  call(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate<T>(expression: string): Promise<T> {
    const res = await this.call('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`evaluate failed: ${JSON.stringify(res.exceptionDetails).slice(0, 400)}`);
    }
    return res.result.value as T;
  }
  async screenshot(path: string): Promise<void> {
    const res = await this.call('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path, Buffer.from(res.data, 'base64'));
  }
  close(): void {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

async function waitForHttpJson(url: string, timeoutMs = 30_000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
      lastError = new Error(`HTTP ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(400);
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastError)}`);
}

export async function runPhase3E2E(): Promise<void> {
  // --- Servers --------------------------------------------------------------
  const repo = new FakeCloudRepository();
  const auth = new FakeAuthService();
  const storage = new HarnessStorage();

  const storageServer = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname).replace(/^\//, '');
    const obj = storage.objects.get(path);
    if (!obj) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': obj.contentType, 'content-length': obj.body.length });
    res.end(obj.body);
  });
  const storagePort = await listenExact(storageServer, 4111, 'storage');
  storage.baseUrl = `http://127.0.0.1:${storagePort}`;

  const config = loadConfig(
    { NODE_ENV: 'test' } as NodeJS.ProcessEnv,
    {
      anonymousUploadTokenSecret: 'test-only-anonymous-token-secret-32chars!',
      publicRateLimitPerMinute: 100_000,
      adminRateLimitPerMinute: 100_000,
      customerWebBaseUrl: 'http://127.0.0.1:4174',
      corsOrigins: ['http://127.0.0.1:4174', 'http://localhost:5174', 'http://localhost:4174'],
    },
  );
  const { app, hub } = createApp({ config, repo, storage: storage as never, auth, provisioning: auth });
  const apiServer = createServer(app);
  hub.attach(apiServer);
  const apiPort = await listenExact(apiServer, 4000, 'cloud-api');
  const cloudApiUrl = `http://127.0.0.1:${apiPort}`;
  console.log(`[e2e] cloud-api on ${cloudApiUrl}, storage on ${storage.baseUrl}, work dir ${WORK_DIR}`);

  // Seed shop + shop admin (backend boundary setup; everything after this
  // point goes through real HTTP login/device/WS flows).
  const now = new Date().toISOString();
  const shopId = randomUUID();
  const adminId = randomUUID();
  await repo.createShopAtomic({
    shop: { id: shopId, slug: 'campus-xerox', name: 'Campus Xerox', status: 'active', config: {}, createdAt: now, updatedAt: now },
    subscription: { id: randomUUID(), shopId, status: 'active', currentPeriodStart: null, currentPeriodEnd: null, createdAt: now, updatedAt: now },
    audit: null,
  });
  await repo.createUserAccount({
    id: adminId, email: 'owner@campus-xerox.test', role: 'ADMIN', shopId, status: 'active',
    mfaEnrolled: false, createdAt: now, updatedAt: now,
  });
  auth.registerUser({ id: adminId, email: 'owner@campus-xerox.test', password: 'campus-owner-password' });

  // Static customer-web dist
  const webDist = join(ROOT, 'apps/customer-web/dist');
  assert('customer-web dist built', existsSync(join(webDist, 'index.html')), webDist);
  const webServer = createServer((req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    const filePath = urlPath === '/' || !urlPath.includes('.')
      ? join(webDist, 'index.html')
      : join(webDist, urlPath);
    if (!existsSync(filePath)) {
      res.writeHead(404).end('not found');
      return;
    }
    const ext = filePath.split('.').pop();
    const type = ext === 'js' ? 'text/javascript' : ext === 'css' ? 'text/css' : ext === 'html' ? 'text/html' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    res.end(readFileSync(filePath));
  });
  const webPort = await listenExact(webServer, 4174, 'customer-web');
  const customerUrl = `http://127.0.0.1:${webPort}/s/campus-xerox`;
  record('static customer-web served', true, customerUrl);

  // --- Desktop (Node service = same code Electron main runs) ----------------
  const dbPath = join(WORK_DIR, 'smart-xerox.sqlite');
  const downloadDir = join(WORK_DIR, 'downloads');
  let dbManager = new DatabaseManager(dbPath);
  dbManager.initialize();
  let jobRepository = new JobRepository(dbManager);
  const settingsRepository = new SettingsRepository(dbManager, {
    downloadDirectory: downloadDir,
    fileRetentionHours: 24,
    cloudApiUrl,
  });
  const sessionRepository = new CloudSessionRepository(dbManager, plainSecretProtector);
  const incoming: string[] = [];
  const syncService = new LiveCloudSyncService({
    sessionRepository,
    jobRepository,
    settingsRepository,
    heartbeatIntervalMs: 5000,
    reconnectBaseDelayMs: 500,
    onIncomingJob: (job) => incoming.push(job.jobReference),
  });

  const sessionInfo = await syncService.connectWithAdminCredentials({
    cloudApiUrl,
    email: 'owner@campus-xerox.test',
    password: 'campus-owner-password',
    deviceName: 'E2E Counter Desktop',
  });
  assert('desktop pairing (login + device registration)', sessionInfo.paired && sessionInfo.shopId === shopId,
    `shop=${sessionInfo.shopName} device=${sessionInfo.deviceName}`);
  record('desktop WS connected', syncService.getConnectionInfo().state === 'connected', syncService.getConnectionInfo().message);

  // --- Negative checks via raw HTTP ------------------------------------------
  const badTokenRes = await fetch(`${cloudApiUrl}/api/public/shops/campus-xerox/submissions`, {
    method: 'POST',
    headers: { 'x-anonymous-upload-token': 'v1.bad.bad', 'content-type': 'application/json' },
    body: '{}',
  });
  assert('invalid upload token rejected (401)', badTokenRes.status === 401, `status ${badTokenRes.status}`);

  // --- Browser upload via Edge CDP --------------------------------------------
  const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  assert('Microsoft Edge available', existsSync(edgePath), edgePath);
  killLeftovers('sx-phase3-e2e');
  await sleep(500);
  const edgeProc = spawn(edgePath, [
    '--headless=new', '--remote-debugging-port=9222', '--no-first-run',
    `--user-data-dir=${join(WORK_DIR, 'edge-profile')}`,
    '--window-size=420,920', 'about:blank',
  ], { stdio: 'ignore' });
  const edgeTargets = await waitForHttpJson('http://127.0.0.1:9222/json/list');
  const edgePage = edgeTargets.find((t: any) => t.type === 'page');
  const edge = new Cdp(edgePage.webSocketDebuggerUrl);
  await edge.open();
  await edge.call('Page.enable');
  await edge.call('Runtime.enable');
  await edge.call('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
  });
  const preflight = await fetch(`${cloudApiUrl}/api/public/shops/campus-xerox`).then(
    async (r) => `node-fetch status=${r.status} body=${(await r.text()).slice(0, 120)}`,
    (e) => `node-fetch error=${String(e)}`,
  );
  record('pre-navigation API diagnostics', true, preflight);
  await edge.call('Page.navigate', { url: customerUrl });
  // Wait for shop name + file input. The app fetches the shop once on
  // mount; if that first fetch races browser startup, reload (exactly
  // what a customer does by reopening the QR link) and retry.
  let shopSeen = false;
  for (let attempt = 0; attempt < 4 && !shopSeen; attempt += 1) {
    for (let i = 0; i < 12; i += 1) {
      await sleep(500);
      shopSeen = await edge.evaluate<boolean>(`document.body.innerText.includes('Campus Xerox')`);
      if (shopSeen) break;
    }
    if (!shopSeen && attempt < 3) {
      await edge.call('Page.reload');
    }
  }
  if (!shopSeen) {
    const browserFetch = await edge
      .evaluate<string>(`fetch('${cloudApiUrl}/api/public/shops/campus-xerox').then(async r => 'status='+r.status+' body='+(await r.text()).slice(0,160)).catch(e => 'fetch-error: '+String(e))`)
      .catch((e) => `evaluate-error: ${String(e)}`);
    record('in-browser fetch diagnostic', false, browserFetch);
    const pageText = await edge.evaluate<string>(`document.body.innerText.slice(0, 400)`).catch(() => '(no page text)');
    await edge.screenshot(join(SHOTS_DIR, 'customer-upload-debug.png')).catch(() => undefined);
    record('customer-web page diagnostic', false, pageText.replace(/\s+/g, ' '));
  }
  assert('customer-web shows shop after QR URL', shopSeen);
  await edge.screenshot(join(SHOTS_DIR, 'customer-upload-mobile.png'));
  record('screenshot: customer upload (mobile)', true, 'docs/phase3-screenshots/customer-upload-mobile.png');

  // Set files on the hidden input via CDP, then click Send.
  await edge.call('DOM.enable');
  const doc = await edge.call('DOM.getDocument');
  const inputNode = await edge.call('DOM.querySelector', {
    nodeId: doc.root.nodeId, selector: 'input[type="file"]',
  });
  assert('file input present in customer-web', inputNode.nodeId > 0);
  await edge.call('DOM.setFileInputFiles', { files: [PDF_PATH, PNG_PATH], nodeId: inputNode.nodeId });
  await sleep(800);
  await edge.evaluate(`(() => {
    const btns = [...document.querySelectorAll('button')];
    const send = btns.find((b) => b.textContent && b.textContent.includes('Send'));
    if (!send) throw new Error('Send button not found');
    (send).click();
  })()`);

  // Poll desktop SQLite for ingestion of the browser-uploaded job.
  let jobId = '';
  let jobReference = '';
  for (let i = 0; i < 40 && !jobId; i += 1) {
    await sleep(500);
    const jobs = jobRepository.listJobs({ limit: 10 });
    const found = jobs.find((j) => j.files.length === 2);
    if (found) {
      jobId = found.id;
      jobReference = found.jobReference;
    }
  }
  assert('browser upload created cloud submission ingested by desktop', jobId.length > 0,
    `job=${jobReference} incomingEvents=${incoming.join(',')}`);

  // Confirmation screen in browser
  let confirmed = false;
  for (let i = 0; i < 20 && !confirmed; i += 1) {
    await sleep(500);
    confirmed = await edge.evaluate<boolean>(
      `document.body.innerText.includes('${jobReference}')`,
    );
  }
  assert('customer confirmation shows job reference', confirmed, jobReference);
  await edge.screenshot(join(SHOTS_DIR, 'customer-confirmation-mobile.png'));
  record('screenshot: customer confirmation', true, 'docs/phase3-screenshots/customer-confirmation-mobile.png');
  edge.close();
  edgeProc.kill();

  // File integrity on desktop disk
  const ingested = jobRepository.getJobById(jobId) as NonNullable<ReturnType<typeof jobRepository.getJobById>>;
  assert('job persisted in SQLite with 2 files', ingested !== null && ingested.files.length === 2);
  for (const file of ingested.files) {
    assert(`downloaded: ${file.originalFilename}`, file.downloadStatus === 'downloaded' && Boolean(file.localFilePath));
    const localBytes = readFileSync(file.localFilePath as string);
    const sha = createHash('sha256').update(localBytes).digest('hex');
    assert(`SHA-256 verified: ${file.originalFilename}`, sha === file.sha256Hash, sha.slice(0, 12));
  }
  const pdfLocal = ingested.files.find((f) => f.originalFilename.endsWith('.pdf'));
  assert('local PDF bytes identical to upload',
    pdfLocal !== undefined && readFileSync(pdfLocal.localFilePath as string).equals(PDF_BYTES));

  // Duplicate submission (same idempotency key) via HTTP: same job, no new SQLite job.
  const tokenRes = await fetch(`${cloudApiUrl}/api/public/shops/campus-xerox/upload-token`, { method: 'POST' });
  const { uploadToken } = (await tokenRes.json()) as { uploadToken: string };
  const dupForm = new FormData();
  dupForm.append('files', new Blob([PDF_BYTES], { type: 'application/pdf' }), 'thesis.pdf');
  const dupKey = 'phase3-e2e-duplicate-check';
  const dupHeaders = { 'x-anonymous-upload-token': uploadToken, 'idempotency-key': dupKey };
  const first = await fetch(`${cloudApiUrl}/api/public/shops/campus-xerox/submissions`, { method: 'POST', headers: dupHeaders, body: dupForm });
  const firstBody = (await first.json()) as { submissionId: string };
  const dupForm2 = new FormData();
  dupForm2.append('files', new Blob([PDF_BYTES], { type: 'application/pdf' }), 'thesis.pdf');
  const second = await fetch(`${cloudApiUrl}/api/public/shops/campus-xerox/submissions`, { method: 'POST', headers: dupHeaders, body: dupForm2 });
  const secondBody = (await second.json()) as { submissionId: string; replayed: boolean };
  assert('duplicate submission deduplicated', secondBody.replayed === true && secondBody.submissionId === firstBody.submissionId);
  await sleep(1500);

  // Suspended shop blocks token issuance
  await repo.updateShop(shopId, { status: 'suspended' });
  const suspendedRes = await fetch(`${cloudApiUrl}/api/public/shops/campus-xerox/upload-token`, { method: 'POST' });
  assert('suspended shop blocks upload token (403)', suspendedRes.status === 403, `status ${suspendedRes.status}`);
  await repo.updateShop(shopId, { status: 'active' });

  // Stop Node-side desktop service; Electron will take over the same DB.
  await syncService.disconnect();
  dbManager.close();

  // --- Electron GUI -------------------------------------------------------------
  const electronExe = join(ROOT, 'apps/desktop/node_modules/electron/dist/electron.exe');
  let electronProc: ChildProcess | null = null;
  let electronOk = false;
  try {
    assert('electron binary present (desktop built)', existsSync(electronExe), electronExe);
    killLeftovers('remote-debugging-port=9229');
    await sleep(500);
    electronProc = spawn(electronExe, [
      '--remote-debugging-port=9229', '--no-sandbox', '.',
    ], {
      cwd: join(ROOT, 'apps/desktop'),
      env: {
        ...process.env,
        SMART_XEROX_DB_PATH: dbPath,
        SMART_XEROX_DOWNLOAD_DIR: downloadDir,
        CLOUD_API_BASE_URL: cloudApiUrl,
      },
      stdio: 'ignore',
    });
    const targets = await waitForHttpJson('http://127.0.0.1:9229/json/list', 45_000);
    const page = targets.find((t: any) => t.type === 'page');
    assert('electron CDP page target found', Boolean(page?.webSocketDebuggerUrl));
    const cdp = new Cdp(page.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.call('Page.enable');
    await cdp.call('Runtime.enable');
    await sleep(2500);
    await cdp.screenshot(join(SHOTS_DIR, 'desktop-dashboard.png'));
    // Navigate to Incoming Requests
    await cdp.evaluate(`(() => {
      const btns = [...document.querySelectorAll('button')];
      const nav = btns.find((b) => b.textContent && b.textContent.trim().startsWith('Incoming'));
      if (!nav) throw new Error('Incoming nav not found: ' + btns.map(b=>b.textContent).join('|'));
      nav.click();
    })()`);
    await sleep(2000);
    const incomingText = await cdp.evaluate<string>(`document.body.innerText`);
    assert('electron incoming view shows browser job', incomingText.includes(jobReference), jobReference);
    await cdp.screenshot(join(SHOTS_DIR, 'desktop-incoming-requests.png'));
    record('screenshot: desktop incoming requests', true, 'docs/phase3-screenshots/desktop-incoming-requests.png');

    // QR Code Management view (real shop QR from the backend)
    await cdp.evaluate(`(() => {
      const btns = [...document.querySelectorAll('button')];
      const nav = btns.find((b) => b.textContent && b.textContent.includes('QR Code'));
      if (!nav) throw new Error('QR Code nav not found');
      nav.click();
    })()`);
    await sleep(2500);
    const qrText = await cdp.evaluate<string>(`document.body.innerText`);
    assert('electron QR view shows shop upload URL', qrText.includes('/s/campus-xerox'));
    await cdp.screenshot(join(SHOTS_DIR, 'desktop-qr-code.png'));
    record('screenshot: desktop QR code', true, 'docs/phase3-screenshots/desktop-qr-code.png');
    cdp.close();
    electronOk = true;
  } catch (error) {
    record('electron GUI phase', false, error instanceof Error ? error.message : String(error));
  } finally {
    if (electronProc && !electronProc.killed) {
      execFileSync('taskkill', ['/PID', String(electronProc.pid), '/T', '/F'], { stdio: 'ignore' });
    }
  }

  // --- Restart persistence -------------------------------------------------------
  await sleep(2000); // let the killed Electron process release SQLite WAL locks
  let lastDbError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      dbManager = new DatabaseManager(dbPath);
      dbManager.initialize();
      lastDbError = null;
      break;
    } catch (error) {
      lastDbError = error;
      try { dbManager.close(); } catch { /* ignore */ }
      await sleep(1500);
    }
  }
  if (lastDbError) throw lastDbError;
  jobRepository = new JobRepository(dbManager);
  const afterRestart = jobRepository.listJobs({ limit: 50 });
  assert('jobs remain available after restart (new DB connection)',
    afterRestart.some((j) => j.id === jobId) && afterRestart.some((j) => j.id === firstBody.submissionId),
    `${afterRestart.length} job(s) in SQLite`);
  dbManager.close();

  await hub.close().catch(() => undefined);
  apiServer.close();
  webServer.close();
  storageServer.close();

  const failed = results.filter((r) => !r.ok);
  console.log(`\n[e2e] ${results.filter((r) => r.ok).length} passed, ${failed.length} failed; electron=${electronOk}`);
  console.log(`[e2e] screenshots in ${SHOTS_DIR}`);
  if (failed.length > 0) throw new Error(`Phase 3 E2E failed steps: ${failed.map((f) => f.step).join('; ')}`);
}

