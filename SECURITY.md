# Security Policy

## Supported Versions

Only the latest version on the `main` branch is actively maintained.

## Reporting a Vulnerability

**Please do not open a public GitHub issue for security vulnerabilities.**

Report vulnerabilities privately via [GitHub's private vulnerability reporting](../../security/advisories/new).

Include as much detail as possible:
- A description of the vulnerability and its potential impact
- Steps to reproduce the issue
- Any suggested remediation

You can expect an acknowledgement within 48 hours and a resolution or status update within 14 days.

## Scope

This project deploys an AWS Lambda function behind an API Gateway HTTP API. Relevant attack surfaces include:

- The `/convert` endpoint (input validation, HTML injection, token handling)
- The SAM/CloudFormation infrastructure definition
- Third-party dependencies (`@sparticuz/chromium`, `puppeteer-core`)

## Security Design Notes

- **Authentication:** The `/convert` endpoint requires a Bearer token (`ApiToken` CloudFormation parameter). Omitting this parameter disables auth and should only be done for private/internal deployments.
- **Throttling:** The API is rate-limited at 5 req/s (burst: 10) at the API Gateway level.
- **Concurrency cap:** The Lambda function has a reserved concurrency of 5 to limit blast radius.
- **No secrets in code:** The API token is passed as a `NoEcho` CloudFormation parameter and never appears in the repository.
- **Input size guard:** HTML payloads are rejected above 5MB.
