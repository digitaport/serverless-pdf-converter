# CLAUDE.md — AI Context for serverless-pdf-converter

## Project Overview

Serverless HTML-to-PDF conversion service on AWS.

- **Trigger:** HTTP POST `/convert` via API Gateway HTTP API
- **Runtime:** Node.js 22 Lambda function
- **PDF engine:** Puppeteer + `@sparticuz/chromium` (Lambda-optimised headless Chromium)
- **IaC:** AWS SAM (`template.yaml` + `samconfig.toml`)
- **Credentials:** `aws-vault exec <profile> --no-session`

---

## Architecture

```
Client
  → POST /convert  { html: string }  Authorization: Bearer <token>
  → API Gateway HTTP API (payload format v2.0, StageName: $default)
  → Lambda (Node.js 22, 1024MB, 30s timeout)
      → checkAuthorization()  [validates Bearer token from API_TOKEN env var]
      → chromium.executablePath()  [decompresses chromium.br to /tmp on cold start]
      → puppeteer.launch({ args: chromium.args, headless: chromium.headless })
      → page.setContent(html, { waitUntil: "networkidle0" })
      → page.pdf({ format: "A4", printBackground: true })
      → browser.close()  [always, in finally block]
  → { statusCode: 200, body: base64PDF, isBase64Encoded: true }
  → Client receives application/pdf binary
```

---

## Key Files

| File | Purpose |
|------|---------|
| [src/handler.mjs](src/handler.mjs) | Lambda handler: input validation, PDF generation |
| [template.yaml](template.yaml) | SAM IaC: HTTP API, Lambda, IAM |
| [samconfig.toml](samconfig.toml) | SAM deployment configuration |
| [package.json](package.json) | Dependencies and npm scripts |

---

## Critical Decisions

### `@sparticuz/chromium` + `puppeteer-core` (not full `puppeteer`)
`puppeteer` downloads its own Chromium during `npm install`, which doubles package size and breaks
in Lambda. `puppeteer-core` has no bundled browser — it only provides the control API.
`@sparticuz/chromium` provides a Lambda-optimised binary (~62MB compressed, ~150MB unzipped).

### Version pinning: `chromium@143.0.4` + `puppeteer-core@24.34.0`
The `@sparticuz/chromium` major version mirrors the Chrome major version (143).
`puppeteer-core@24.34.0` is the minimum supporting Chrome 143 per the pptr.dev compatibility table.
Do not mix versions arbitrarily — Chrome/DevTools Protocol mismatches cause silent failures.

### `headless: chromium.headless` (resolves to `"shell"`)
`@sparticuz/chromium` ships `headless_shell`, a stripped binary for headless use only.
The `chromium.headless` property returns the correct string for this binary. The newer
`headless: true` ("new") mode requires the full Chromium build and is not supported.

### `chromium.setGraphicsMode = false`
Disables WebGL/SwiftShader. PDF generation does not use GPU features. Skips decompression of
`swiftshader.tar.br` (~10MB unzipped), saving `/tmp` space and cold-start time.

### `page.setContent()` instead of `page.goto("data:text/html,...")`
`data:` URIs have URL length limits that break for HTML larger than a few KB.
`setContent()` passes HTML through the DevTools protocol — no length limit.

### `waitUntil: "networkidle0"` in `setContent()`
Waits until no network requests for 500ms. For self-contained HTML this resolves in ~100ms.
**Important:** external resources (CDN fonts, stylesheets, images) will fail to load — Lambda
has no outbound internet by default. Always inline all CSS and assets in the HTML payload.

### HTTP API over REST API
- HTTP API: ~$1.00/million requests
- REST API: ~$3.50/million requests
- HTTP API supports binary responses via `isBase64Encoded: true` natively — no extra config needed.

### `isBase64Encoded: true` in Lambda response
API Gateway HTTP API (payload v2.0) decodes the base64 `body` before sending to the client.
`Content-Type: application/pdf` tells the client how to interpret the bytes.

### `resolve_s3 = true` in samconfig.toml
The Lambda zip exceeds 50MB (Chromium `.br` file = ~62MB). SAM cannot upload >50MB directly;
it must use S3. `resolve_s3 = true` auto-creates and manages a deployment S3 bucket.

### `browser.close()` in `finally` block
Without this, a Chromium crash causes the Lambda process to hang until the 30s timeout fires,
billing maximum duration on every error invocation.

### Bearer token auth via `API_TOKEN` env var (CloudFormation `ApiToken` parameter)
HTTP API Gateway does not natively support API keys (that's a REST API feature). Auth is
implemented in the Lambda handler: `checkAuthorization()` reads `process.env.API_TOKEN` and
validates the `Authorization: Bearer <token>` header (header name is lowercased by HTTP API).
If `API_TOKEN` is empty/unset, auth is skipped — useful for private deployments or local dev.
The token is passed as a CloudFormation parameter (`NoEcho: true`) so it never appears in
plaintext in the console or template. It must be supplied at every `sam deploy` via
`--parameter-overrides ApiToken=<value>`.

---

## Cold Start Behaviour

On first invocation Lambda must:
1. Download and mount the Lambda package (~180MB unzipped)
2. Start the Node.js 22 runtime
3. Import `@sparticuz/chromium` and `puppeteer-core`
4. On first `chromium.executablePath()`: decompress `chromium.br` → `/tmp/chromium` (~130MB)

**Cold start: 8–15 seconds.** Subsequent warm invocations skip step 4 and take 2–5 seconds.

---

## Operational Limits

| Limit | Value | Notes |
|-------|-------|-------|
| Lambda timeout | 30s | PDF generation for 2–5 pages typically 3–10s |
| Lambda memory | 1024MB | Minimum for Chromium; increase to 1536MB for large docs |
| Lambda /tmp | 512MB | Chromium binary uses ~130MB; 512MB is comfortable |
| Request payload | 10MB | API Gateway HTTP API limit |
| Response payload | 6MB | Lambda response limit; ~4MB PDF → ~5.3MB base64 — fits for 2–5 pages |
| HTML input guard | 5MB | Enforced in handler `parseAndValidate()` |

---

## Known Gotchas

1. **External resources fail silently.** Lambda cannot reach the internet by default (no VPC + NAT).
   External CSS/fonts/images will time out. Inline everything.

2. **Font rendering.** `@sparticuz/chromium` ships only a minimal font set. For custom fonts,
   embed them as base64 data URIs inside a `<style>` tag.

3. **`--no-sandbox` is mandatory.** Lambda runs as root; Chromium refuses to start without it.
   It is included in `chromium.args` — do not remove it.

4. **`--disable-dev-shm-usage` is mandatory.** `/dev/shm` is absent or tiny in Lambda.
   Without this flag Chromium crashes immediately. Included in `chromium.args`.

5. **`executablePath` must be awaited.** It is async — it decompresses `chromium.br` to `/tmp` on
   first call. Omitting `await` passes a `Promise` object as the path, causing an ENOENT error.

6. **`sam build` must run before `sam deploy`.** SAM separates these steps explicitly.
   `sam build` outputs to `.aws-sam/build/`; `sam deploy` packages from that directory.

7. **`.aws-sam/` must not be committed.** It contains the full Chromium binary (~150MB unzipped).
   It is listed in `.gitignore`.

---

## Deployment Workflow

```bash
nvm use                                                                      # Node 22
npm install                                                                  # install deps
sam build                                                                    # build package
aws-vault exec <profile> --no-session -- sam deploy --guided                 # first time
aws-vault exec <profile> --no-session -- sam deploy                          # subsequent
aws-vault exec <profile> --no-session -- sam logs -n PdfConverterFunction --tail
```
