# Smart Xerox — Customer Web (`apps/customer-web`)

Mobile-first, anonymous customer document upload website built with React, TypeScript, Vite, and Tailwind CSS.

## Customer Workflow

1. Customer scans the shop's unique QR code (`https://<customer-web>/s/<shop-slug>`).
2. The page resolves the shop via `GET /api/public/shops/:shopSlug` (no account, password, or shop Wi-Fi required).
3. Customer selects or drops one or more documents (PDF, JPG, JPEG, PNG, DOC, DOCX — up to 25 MB each).
4. Client pre-validates extension, size, and binary file signature (`@smart-xerox/validation`) before uploading.
5. On submit, requests a short-lived anonymous upload token (`POST /api/public/shops/:shopSlug/upload-token`), uploads via `POST /api/public/shops/:shopSlug/submissions` with live progress tracking and an `Idempotency-Key`, and displays the unique job reference + status checker (`GET /api/public/submissions/:submissionId/status`).

## Commands

```powershell
# Development server (port 5174)
pnpm --filter @smart-xerox/customer-web dev

# Typecheck, test, and production build
pnpm --filter @smart-xerox/customer-web typecheck
pnpm --filter @smart-xerox/customer-web test
pnpm --filter @smart-xerox/customer-web build
```

Set `VITE_CLOUD_API_BASE_URL` (default `http://localhost:4000`) to point to your deployed Cloud API.
