import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { google } from 'googleapis';
import { ROOT_DIR } from '../config.js';
import { createOAuth2Client } from './google-auth.js';
import { hasCrlf, isValidEmail, stripCrlf, validateSafeHttpUrl } from '../utils.js';

const DEFAULT_TEMPLATE_PATH = path.join(ROOT_DIR, 'templates', 'email.txt');

export function buildRfcMessageId(attemptId, senderEmail = '') {
  const domainPart = (senderEmail.includes('@') ? senderEmail.split('@')[1] : 'local.invalid')
    .replace(/[^a-zA-Z0-9.-]/g, '') || 'local.invalid';
  const safeId = String(attemptId || crypto.randomUUID()).replace(/[^a-zA-Z0-9._-]/g, '');
  return `<${safeId}@${domainPart}>`;
}

function encodeHeaderWord(text) {
  const clean = stripCrlf(text);
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderEmailHtml(plainWithMarkdown) {
  const escaped = escapeHtml(plainWithMarkdown);
  const withBold = escaped.replace(/\*\*([^\n*]+?)\*\*/g, '<strong>$1</strong>');
  const withLinks = withBold.replace(
    /https?:\/\/[^\s<"]+/g,
    (url) => `<a href="${url}" rel="noopener noreferrer">${url}</a>`
  );
  const paragraphs = withLinks
    .trim()
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 12px 0;line-height:1.5;">${p.replaceAll('\n', '<br />')}</p>`)
    .join('\n');
  return [
    '<!doctype html>',
    '<html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1f2937;">',
    paragraphs,
    '</body></html>',
  ].join('\n');
}

export function stripBoldMarkers(text) {
  return String(text ?? '').replace(/\*\*([^\n*]+?)\*\*/g, '$1');
}

export function renderEmailTemplate(templateText, { job, applicant, companyIsFallback = false }) {
  const jobTitle = stripCrlf(job.job_title || 'React Native Developer');
  const applicantName = stripCrlf(applicant.name || 'Candidate');
  const company = stripCrlf(job.company_name || '');
  const companyPhrase = !companyIsFallback && company ? ` at ${company}` : '';
  const portalName = stripCrlf(job.portal_name || '');
  const portalPhrase = portalName ? ` on ${portalName}` : '';
  const recruiterOrHiringTeam = 'Hiring Team';

  const verifiedSkills = Array.isArray(applicant.skills) && applicant.skills.length > 0
    ? applicant.skills.join(', ')
    : 'React Native and JavaScript';

  const portfolioSafe = validateSafeHttpUrl(applicant.portfolioUrl);
  const githubSafe = validateSafeHttpUrl(applicant.githubUrl);

  const optionalPortfolioLine = portfolioSafe ? `Portfolio: ${portfolioSafe}` : '';
  const optionalGitHubLine = githubSafe ? `GitHub: ${githubSafe}` : '';
  const optionalPhoneLine = applicant.phone ? `Phone: ${stripCrlf(applicant.phone)}` : '';
  const optionalEmailLine = isValidEmail(applicant.email) ? `Email: ${stripCrlf(applicant.email)}` : '';
  const highlightLine = applicant.highlightLine ? stripCrlf(applicant.highlightLine) : '';

  const expYears = applicant.experienceYears;
  const experienceDuration =
    typeof expYears === 'number' && Number.isFinite(expYears) && expYears >= 0
      ? `${expYears} ${expYears === 1 ? 'year' : 'years'}`
      : 'relevant';

  const rendered = templateText
    .replaceAll('{{jobTitle}}', jobTitle)
    .replaceAll('{{applicantName}}', applicantName)
    .replaceAll('{{recruiterOrHiringTeam}}', recruiterOrHiringTeam)
    .replaceAll('{{companyPhrase}}', companyPhrase)
    .replaceAll('{{portalName}}', portalName)
    .replaceAll('{{portalPhrase}}', portalPhrase)
    .replaceAll('{{verifiedRelevantSkills}}', verifiedSkills)
    .replaceAll('{{experienceDuration}}', experienceDuration)
    .replaceAll('{{highlightLine}}', highlightLine)
    .replaceAll('{{optionalPortfolioLine}}', optionalPortfolioLine)
    .replaceAll('{{optionalGitHubLine}}', optionalGitHubLine)
    .replaceAll('{{optionalPhoneLine}}', optionalPhoneLine)
    .replaceAll('{{optionalEmailLine}}', optionalEmailLine);

  const lines = rendered.split(/\r?\n/);
  let subject = `Application for ${jobTitle} — ${applicantName}`;
  let bodyLines = lines;

  if (lines[0]?.toLowerCase().startsWith('subject:')) {
    subject = stripCrlf(lines[0].slice('subject:'.length));
    bodyLines = lines.slice(1);
    while (bodyLines.length > 0 && bodyLines[0].trim() === '') {
      bodyLines.shift();
    }
  }

  // Collapse double spaces left by an empty inline placeholder (e.g. {{highlightLine}})
  // and collapse runs of 3+ blank lines created by omitted optional lines.
  const body =
    bodyLines
      .map((line) => line.replace(/[ \t]{2,}/g, ' ').trimEnd())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim() + '\n';
  return { subject, body };
}

export function buildMimeMessage({
  fromEmail,
  fromName = '',
  toEmail,
  subject,
  body,
  rfcMessageId,
  attemptId = '',
  pdfBuffer,
  pdfFilename = 'resume.pdf',
}) {
  if (!isValidEmail(toEmail)) {
    throw new Error('Invalid recipient email address.');
  }
  if (hasCrlf(toEmail) || hasCrlf(fromEmail) || hasCrlf(subject) || hasCrlf(pdfFilename)) {
    throw new Error('CR/LF or NUL character detected in email header field.');
  }
  if (!isValidEmail(fromEmail)) {
    throw new Error('Invalid sender (APPLICANT_EMAIL) address.');
  }
  if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) {
    throw new Error('Resume PDF buffer is missing or empty.');
  }

  const safeFilename = path.basename(pdfFilename).replace(/["\\;\r\n]/g, '_') || 'resume.pdf';
  const mixedBoundary = `----=_Mixed_${crypto.randomBytes(12).toString('hex')}`;
  const altBoundary = `----=_Alt_${crypto.randomBytes(12).toString('hex')}`;
  const fromHeader = fromName ? `${encodeHeaderWord(fromName)} <${fromEmail}>` : fromEmail;

  const plainBody = stripBoldMarkers(body);
  const htmlBody = renderEmailHtml(body);

  const headers = [
    `From: ${fromHeader}`,
    `To: ${toEmail.trim()}`,
    `Subject: ${encodeHeaderWord(subject)}`,
    `Message-ID: ${rfcMessageId}`,
    ...(attemptId && !hasCrlf(attemptId) ? [`X-Job-Attempt-Id: ${stripCrlf(attemptId)}`] : []),
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
  ];

  const altPart = [
    `--${mixedBoundary}`,
    `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    '',
    `--${altBoundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(plainBody, 'utf8').toString('base64').match(/.{1,76}/g)?.join('\r\n') || '',
    '',
    `--${altBoundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(htmlBody, 'utf8').toString('base64').match(/.{1,76}/g)?.join('\r\n') || '',
    `--${altBoundary}--`,
  ];

  const attachmentPart = [
    `--${mixedBoundary}`,
    `Content-Type: application/pdf; name="${safeFilename}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${safeFilename}"`,
    '',
    pdfBuffer.toString('base64').match(/.{1,76}/g)?.join('\r\n') || '',
    `--${mixedBoundary}--`,
  ];

  const mime = [...headers, '', ...altPart, '', ...attachmentPart, ''].join('\r\n');
  const rawBase64Url = Buffer.from(mime, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

  return { mime, rawBase64Url };
}

export async function verifyResumeReadable(resumePath) {
  if (!resumePath) {
    return { ok: false, error: 'RESUME_PATH is not configured.' };
  }
  try {
    const stat = await fs.stat(resumePath);
    if (!stat.isFile() || stat.size === 0) {
      return { ok: false, error: `Resume file is empty or not a regular file: ${resumePath}` };
    }
    const buffer = await fs.readFile(resumePath);
    const header = buffer.subarray(0, 5).toString('ascii');
    if (header !== '%PDF-') {
      return { ok: false, error: `Resume file does not appear to be a valid PDF: ${resumePath}` };
    }
    return { ok: true, buffer, filename: path.basename(resumePath), size: stat.size };
  } catch (err) {
    return { ok: false, error: `Resume file missing or unreadable (${resumePath}): ${err.message}` };
  }
}

export class GmailService {
  constructor(config, { gmailClient = null, templatePath = DEFAULT_TEMPLATE_PATH, mock = false } = {}) {
    this.config = config;
    this.templatePath = templatePath;
    this.isMock = Boolean(mock || config.mockMode);
    if (!this.isMock) {
      if (gmailClient) {
        this.gmail = gmailClient;
      } else {
        const auth = createOAuth2Client(config);
        this.gmail = google.gmail({ version: 'v1', auth });
      }
    }
  }

  async loadTemplate() {
    return fs.readFile(this.templatePath, 'utf8');
  }

  async prepareApplication({ job, attemptId }) {
    const template = await this.loadTemplate();
    const { subject, body } = renderEmailTemplate(template, {
      job,
      applicant: this.config.applicant,
      companyIsFallback: job.company_is_fallback === 'true',
    });
    const rfcMessageId = buildRfcMessageId(attemptId, this.config.applicant.email);
    return { subject, body, rfcMessageId };
  }

  async sendApplication({ toEmail, subject, body, rfcMessageId, attemptId = '', pdfBuffer, pdfFilename }) {
    if (this.isMock) {
      return {
        messageId: `mock_gmail_${crypto.randomBytes(6).toString('hex')}`,
        threadId: `mock_thread_${crypto.randomBytes(6).toString('hex')}`,
        rfcMessageId,
        mock: true,
      };
    }

    const { rawBase64Url } = buildMimeMessage({
      fromEmail: this.config.applicant.email,
      fromName: this.config.applicant.name,
      toEmail,
      subject,
      body,
      rfcMessageId,
      attemptId,
      pdfBuffer,
      pdfFilename,
    });

    const res = await this.gmail.users.messages.send({
      userId: 'me',
      requestBody: { raw: rawBase64Url },
    });

    return {
      messageId: res.data?.id || '',
      threadId: res.data?.threadId || '',
      rfcMessageId,
    };
  }

  /**
   * Reconcile an uncertain/UNKNOWN send attempt against Gmail Sent using the stable RFC Message-ID,
   * falling back to checking recent Sent messages for our custom X-Job-Attempt-Id header
   * (since Gmail replaces outgoing Message-ID with @mail.gmail.com).
   * Callers MUST NOT auto-resend when { found: false }.
   */
  async reconcileSentMessage(rfcMessageId, { toEmail = '', attemptId = '' } = {}) {
    if (this.isMock) {
      return { found: false, mock: true };
    }
    const cleanId = String(rfcMessageId || '').replace(/[<>]/g, '').trim();
    if (!cleanId && !attemptId) return { found: false, error: 'Missing RFC Message-ID' };

    if (cleanId) {
      const q = `in:sent rfc822msgid:${cleanId}`;
      const res = await this.gmail.users.messages.list({
        userId: 'me',
        q,
        maxResults: 5,
      });
      const messages = res.data?.messages || [];
      if (messages.length > 0) {
        return {
          found: true,
          messageId: messages[0].id || '',
          threadId: messages[0].threadId || '',
        };
      }
    }

    // Fallback: Gmail overwrites Message-ID with @mail.gmail.com, so scan recent Sent to recipient
    if (attemptId && isValidEmail(toEmail) && typeof this.gmail.users.messages.get === 'function') {
      const listRes = await this.gmail.users.messages.list({
        userId: 'me',
        q: `in:sent to:${toEmail.trim()}`,
        maxResults: 10,
      });
      const candidates = listRes.data?.messages || [];
      for (const item of candidates) {
        const meta = await this.gmail.users.messages.get({
          userId: 'me',
          id: item.id,
          format: 'metadata',
          metadataHeaders: ['X-Job-Attempt-Id'],
        });
        const match = (meta.data?.payload?.headers || []).find(
          (h) => h.name?.toLowerCase() === 'x-job-attempt-id' && h.value === attemptId
        );
        if (match) {
          return {
            found: true,
            messageId: item.id || '',
            threadId: item.threadId || '',
          };
        }
      }
    }

    return { found: false };
  }
}
