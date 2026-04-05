import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";

// Disable GPU/WebGL — not needed for PDF generation, saves /tmp space and cold-start time
chromium.setGraphicsMode = false;

/**
 * Parses and validates the API Gateway event body.
 * Handles base64-encoded bodies sent by API Gateway HTTP API.
 *
 * @param {object} event - API Gateway HTTP API (payload v2.0) event
 * @returns {{ html: string }}
 * @throws {Error} with .statusCode if invalid
 */
function parseAndValidate(event) {
  let body = event.body ?? "";

  if (event.isBase64Encoded) {
    body = Buffer.from(body, "base64").toString("utf-8");
  }

  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    const err = new Error("Request body must be valid JSON");
    err.statusCode = 400;
    throw err;
  }

  if (!parsed.html || typeof parsed.html !== "string") {
    const err = new Error('Request body must include a non-empty "html" string field');
    err.statusCode = 400;
    throw err;
  }

  if (parsed.html.length > 5_000_000) {
    const err = new Error("HTML payload too large (max 5MB)");
    err.statusCode = 413;
    throw err;
  }

  let filename = "document.pdf";
  if (parsed.filename != null) {
    if (typeof parsed.filename !== "string" || !parsed.filename.trim()) {
      const err = new Error('"filename" must be a non-empty string');
      err.statusCode = 400;
      throw err;
    }
    // Strip path separators and ensure .pdf extension
    const base = parsed.filename.trim().replace(/[/\\]/g, "");
    filename = base.endsWith(".pdf") ? base : `${base}.pdf`;
  }

  return { html: parsed.html, filename };
}

/**
 * Converts an HTML string to a PDF Buffer using Puppeteer + Chromium.
 * The browser is always closed in the finally block to prevent Lambda hangs.
 *
 * @param {string} html
 * @returns {Promise<Buffer>}
 */
async function convertHtmlToPdf(html) {
  let browser = null;
  try {
    browser = await puppeteer.launch({
      args: chromium.args,
      defaultViewport: chromium.defaultViewport,
      executablePath: await chromium.executablePath(),
      headless: chromium.headless,
    });

    const page = await browser.newPage();

    // setContent is preferred over goto("data:text/html,...") — data: URIs have URL length limits
    // networkidle0: wait until no network requests for 500ms (fast for self-contained HTML)
    await page.setContent(html, { waitUntil: "networkidle0" });

    // page.pdf() returns Uint8Array in puppeteer-core v22+, not a Buffer.
    // Buffer.from() is required — Uint8Array.toString("base64") returns "37,80,68,..." not base64.
    const pdfBuffer = Buffer.from(
      await page.pdf({
        format: "A4",
        printBackground: true,
        margin: {
          top: "20mm",
          bottom: "20mm",
          left: "15mm",
          right: "15mm",
        },
      })
    );

    return pdfBuffer;
  } finally {
    // Always close — if omitted, Lambda hangs until the 30s timeout on every error
    if (browser !== null) {
      await browser.close();
    }
  }
}

/**
 * Validates the Bearer token in the Authorization header.
 * Skipped entirely when API_TOKEN env var is not set (useful for local dev).
 *
 * HTTP API Gateway lowercases all header names, so we read `authorization`.
 *
 * @param {object} event - API Gateway HTTP API (payload v2.0) event
 * @throws {Error} with .statusCode = 401 if token is missing or wrong
 */
function checkAuthorization(event) {
  const expected = process.env.API_TOKEN;
  if (!expected) return; // no token configured — open access

  const authHeader = event.headers?.authorization ?? "";
  const provided = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7)
    : authHeader;

  if (!provided || provided !== expected) {
    const err = new Error("Unauthorized");
    err.statusCode = 401;
    throw err;
  }
}

/**
 * AWS Lambda handler for API Gateway HTTP API (payload format v2.0).
 * POST /convert — accepts { html: string }, returns application/pdf binary.
 */
export const handler = async (event) => {
  if (event.requestContext?.http?.method === "OPTIONS") {
    return { statusCode: 200, body: "" };
  }

  try {
    checkAuthorization(event);
  } catch (err) {
    return {
      statusCode: 401,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: err.message }),
    };
  }

  let html, filename;
  try {
    ({ html, filename } = parseAndValidate(event));
  } catch (err) {
    console.error("Validation error:", err.message);
    return {
      statusCode: err.statusCode ?? 400,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: err.message }),
    };
  }

  try {
    console.log("Starting PDF conversion, HTML length:", html.length);
    const startTime = Date.now();

    const pdfBuffer = await convertHtmlToPdf(html);

    console.log(`PDF generated in ${Date.now() - startTime}ms, size: ${pdfBuffer.length} bytes`);

    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(pdfBuffer.length),
      },
      // API Gateway HTTP API decodes this base64 body before sending to the client
      body: pdfBuffer.toString("base64"),
      isBase64Encoded: true,
    };
  } catch (err) {
    console.error("PDF conversion failed:", err);
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: "PDF generation failed", detail: err.message }),
    };
  }
};
