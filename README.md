# serverless-pdf-converter

AWS Lambda function that converts HTML to PDF. Accepts a POST request with an HTML string and returns a PDF binary.

**Stack:** HTTP API Gateway · Lambda (Node.js 22) · `@sparticuz/chromium` · AWS SAM

---

## Prerequisites

1. **Node.js 22** via [nvm](https://github.com/nvm-sh/nvm):
   ```bash
   nvm install 22
   nvm use
   ```

2. **AWS SAM CLI** — choose the method for your OS:

   **macOS** (Homebrew):
   ```bash
   brew install aws-sam-cli
   ```

   **Linux** (official installer):
   ```bash
   curl -Lo sam.zip https://github.com/aws/aws-sam-cli/releases/latest/download/aws-sam-cli-linux-x86_64.zip
   unzip sam.zip -d sam-install
   sudo ./sam-install/install
   rm -rf sam.zip sam-install
   ```

   **Windows** — download and run the [MSI installer](https://github.com/aws/aws-sam-cli/releases/latest/download/AWS_SAM_CLI_64_PY3.msi).

   Verify the installation:
   ```bash
   sam --version
   ```

3. **aws-vault** configured with your AWS profile:
   ```bash
   aws-vault list   # should show <profile>
   ```

---

## Setup

```bash
# Switch to the correct Node version
nvm use

# Install dependencies
npm install
```

---

## Build

SAM runs `npm install --production` and packages the Lambda artifact into `.aws-sam/build/`.

```bash
sam build
```

> The first build takes 1–2 minutes — `@sparticuz/chromium` includes a ~62MB Brotli-compressed
> Chromium binary. Subsequent builds are cached.

For a clean rebuild:
```bash
sam build --no-cached
```

---

## Deploy

### First-time (guided)

```bash
aws-vault exec <profile> --no-session -- sam deploy --guided
```

SAM will prompt for stack name, region, and the `ApiToken` parameter. Accept the other defaults
from `samconfig.toml`. SAM will create a managed S3 bucket for the deployment artifact (required
because the package exceeds 50MB).

> **`PdfConverterFunction has no authentication. Is this okay? [y/N]`**
> Answer `y`. SAM is checking for an AWS-native authorizer (Cognito, IAM). Authentication is
> handled inside the function via the Bearer token check — this is intentional.

### Subsequent deployments

```bash
aws-vault exec <profile> --no-session -- sam deploy \
  --parameter-overrides ApiToken=<your-token>
```

> Store the token in a password manager or secret store — do not commit it to version control.

After deploy, SAM prints the endpoint:

```
Outputs
-------
ApiEndpoint: https://{id}.execute-api.us-east-1.amazonaws.com/convert
```

---

## API Token

The `/convert` endpoint requires a Bearer token in the `Authorization` header.

Set the token at deploy time via the `ApiToken` SAM parameter (see Deploy section above).
To rotate the token, redeploy with a new value — no code changes required.

Omitting `ApiToken` (or setting it to an empty string) disables authentication. This is only
appropriate for private/internal deployments.

---

## Usage

### Request body

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `html` | string | Yes | HTML content to convert. Max 5MB. Inline all assets — no external URLs. |
| `filename` | string | No | Output filename. `.pdf` is appended automatically if omitted. Defaults to `document.pdf`. |

### Convert HTML to PDF

```bash
curl -X POST https://{id}.execute-api.us-east-1.amazonaws.com/convert \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <your-token>" \
  -d '{"html": "<html><body><h1>Hello</h1><p>World</p></body></html>"}' \
  --output document.pdf
```

### With a custom filename

```bash
curl -X POST https://{id}.execute-api.us-east-1.amazonaws.com/convert \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <your-token>" \
  -d '{"html": "<html><body><h1>Invoice</h1></body></html>", "filename": "invoice-2026-04"}' \
  --output invoice-2026-04.pdf
```

### From a local HTML file

```bash
HTML=$(python3 -c "import sys,json; print(json.dumps(open('my-doc.html').read()))")
curl -X POST https://{id}.execute-api.us-east-1.amazonaws.com/convert \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <your-token>" \
  -d "{\"html\": ${HTML}}" \
  --output document.pdf
```

### Response codes

| Status | Meaning                                          |
|--------|--------------------------------------------------|
| `200`  | PDF returned as `application/pdf` binary         |
| `400`  | Invalid JSON, missing `html`, or invalid `filename` |
| `401`  | Missing or invalid `Authorization` token         |
| `413`  | HTML payload exceeds 5MB                         |
| `500`  | Chromium/Puppeteer internal error                |

> **Note:** External resources (CDN fonts, stylesheets, images) will fail to load — Lambda has no
> outbound internet access by default. Inline all CSS and assets into the HTML payload.

---

## Logs

Tail live Lambda logs:
```bash
aws-vault exec <profile> --no-session -- sam logs -n PdfConverterFunction --tail
```

---

## Tear Down

```bash
aws-vault exec <profile> --no-session -- \
  aws cloudformation delete-stack --stack-name serverless-pdf-converter
```

---

## Cost Estimate (light usage)

| Service           | Cost                                         |
|-------------------|----------------------------------------------|
| Lambda            | ~$0.0001/request at 1024MB × ~10s avg        |
| HTTP API Gateway  | $1.00 per million requests                   |
| CloudWatch Logs   | $0.50 per GB ingested                        |
| **Total**         | Effectively free within AWS Free Tier limits |
