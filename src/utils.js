import crypto from 'node:crypto';

export function nowIso() {
  return new Date().toISOString();
}

export function sha256Short(input, length = 16) {
  return crypto.createHash('sha256').update(String(input)).digest('hex').slice(0, length);
}

export function normalizeWhitespace(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\s+/g, ' ').trim();
}

export function normalizeForKey(value) {
  return normalizeWhitespace(value)
    .toLowerCase()
    .replace(/[^a-z0-9@.+]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-');
}

export function stripCrlf(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

export function hasCrlf(value) {
  return /[\r\n\0]/.test(String(value ?? ''));
}

export function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatIst(dateInput, tz = 'Asia/Kolkata') {
  if (!dateInput) return '';
  const date = parseTimestamp(dateInput);
  if (!date) return String(dateInput);
  const parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: tz,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(date);
  const day = parts.find((p) => p.type === 'day')?.value || '';
  const month = parts.find((p) => p.type === 'month')?.value || '';
  const year = parts.find((p) => p.type === 'year')?.value || '';
  const hour = parts.find((p) => p.type === 'hour')?.value || '';
  const minute = parts.find((p) => p.type === 'minute')?.value || '';
  const dayPeriod = (parts.find((p) => p.type === 'dayPeriod')?.value || '').toUpperCase();
  const label = tz === 'Asia/Kolkata' ? ' IST' : '';
  return `${day} ${month} ${year}, ${hour}:${minute} ${dayPeriod}${label}`;
}

export function nowIst(tz = 'Asia/Kolkata') {
  return formatIst(new Date(), tz);
}

export function parseTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  const str = String(value).trim();
  if (!str) return null;

  // Format: "30 Dec 2026, 06:07 PM IST" or "30 Dec 2026, 06:07 pm"
  const istWordMatch = str.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)(?:\s*IST)?$/i);
  if (istWordMatch) {
    const day = Number(istWordMatch[1]);
    const monIdx = MONTH_ABBR.findIndex((m) => m.toLowerCase() === istWordMatch[2].toLowerCase());
    const year = Number(istWordMatch[3]);
    let hour = Number(istWordMatch[4]);
    const minute = Number(istWordMatch[5]);
    const second = istWordMatch[6] ? Number(istWordMatch[6]) : 0;
    const ampm = istWordMatch[7].toUpperCase();
    if (monIdx >= 0 && hour >= 1 && hour <= 12 && minute >= 0 && minute <= 59) {
      if (ampm === 'AM' && hour === 12) hour = 0;
      else if (ampm === 'PM' && hour !== 12) hour += 12;
      // Convert IST (+05:30) wall time to UTC
      const utcMs = Date.UTC(year, monIdx, day, hour - 5, minute - 30, second);
      return new Date(utcMs);
    }
  }

  // Format: "30/12/2026, 06:07 PM" (DD/MM/YYYY assumed IST)
  const istSlashMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)(?:\s*IST)?$/i);
  if (istSlashMatch) {
    const day = Number(istSlashMatch[1]);
    const monIdx = Number(istSlashMatch[2]) - 1;
    const year = Number(istSlashMatch[3]);
    let hour = Number(istSlashMatch[4]);
    const minute = Number(istSlashMatch[5]);
    const second = istSlashMatch[6] ? Number(istSlashMatch[6]) : 0;
    const ampm = istSlashMatch[7].toUpperCase();
    if (monIdx >= 0 && monIdx <= 11 && hour >= 1 && hour <= 12 && minute >= 0 && minute <= 59) {
      if (ampm === 'AM' && hour === 12) hour = 0;
      else if (ampm === 'PM' && hour !== 12) hour += 12;
      const utcMs = Date.UTC(year, monIdx, day, hour - 5, minute - 30, second);
      return new Date(utcMs);
    }
  }

  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function getDateKeyInTz(dateInput, tz = 'Asia/Kolkata') {
  const date = parseTimestamp(dateInput);
  if (!date) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  if (!year || !month || !day) return '';
  return `${year}-${month}-${day}`;
}

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'rcm',
  'trk',
  'trkinfo',
  'lipi',
  'licu',
  'trackingid',
  'originalSubdomain'.toLowerCase(),
  'refid',
  'midtoken',
  'midsig',
  'upsellorderorigin',
]);

export function validateSafeHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let candidate = rawUrl.trim();
  if (!candidate) return null;
  // Reject control chars or embedded whitespace
  if (/[\r\n\t\0]/.test(candidate)) return null;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  if (!parsed.hostname || !parsed.hostname.includes('.')) {
    return null;
  }
  // Remove trailing punctuation sometimes captured from prose
  return parsed.toString();
}

export function canonicalizePostUrl(rawUrl) {
  const safe = validateSafeHttpUrl(rawUrl);
  if (!safe) return null;
  const parsed = new URL(safe);
  const host = parsed.hostname.toLowerCase();
  if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) {
    // Normalize regional subdomains like in.linkedin.com -> www.linkedin.com
    parsed.hostname = 'www.linkedin.com';
  } else if (host === 'lnkd.in') {
    parsed.hostname = 'lnkd.in';
  }
  parsed.hash = '';
  for (const key of [...parsed.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) {
      parsed.searchParams.delete(key);
    }
  }
  // Keep deterministic query param ordering
  parsed.searchParams.sort();
  return parsed.toString().replace(/\/$/, parsed.pathname === '/' ? '/' : '');
}

export function extractPostId(postUrl, rawText = '', author = '') {
  const canonical = canonicalizePostUrl(postUrl);
  if (canonical) {
    // Match LinkedIn activity / ugcPost / share URNs
    const urnMatch = canonical.match(/urn:li:(activity|ugcPost|share):(\d+)/i);
    if (urnMatch) {
      return `li_${urnMatch[1].toLowerCase()}_${urnMatch[2]}`;
    }
    const activityMatch = canonical.match(/activity[:-](\d{6,})/i);
    if (activityMatch) {
      return `li_activity_${activityMatch[1]}`;
    }
    const ugcMatch = canonical.match(/ugcPost[:-](\d{6,})/i);
    if (ugcMatch) {
      return `li_ugcpost_${ugcMatch[1]}`;
    }
    const shareMatch = canonical.match(/share[:-](\d{6,})/i);
    if (shareMatch) {
      return `li_share_${shareMatch[1]}`;
    }
    // Never deduplicate by a generic listing/search/feed URL (multiple distinct posts share it!)
    const parsed = new URL(canonical);
    const isGenericListing =
      parsed.pathname.startsWith('/search/') ||
      parsed.pathname === '/feed' ||
      parsed.pathname === '/feed/' ||
      parsed.pathname === '/';
    if (!isGenericListing) {
      return `url_${sha256Short(canonical, 16)}`;
    }
  }
  const fallback = `${normalizeForKey(author)}|${normalizeWhitespace(rawText).toLowerCase().slice(0, 500)}`;
  return `txt_${sha256Short(fallback, 16)}`;
}

export function parsePostedAt(rawPostedAt, referenceNow = new Date()) {
  if (rawPostedAt === null || rawPostedAt === undefined) {
    return { iso: null, confidence: 'missing' };
  }
  const trimmed = String(rawPostedAt).trim();
  if (!trimmed) return { iso: null, confidence: 'missing' };

  // Handle relative LinkedIn timestamps like "2h", "3h ago", "45m", "1d", "2w", "just now"
  const relMatch = trimmed.match(/^(?:about\s+)?(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|mon|month|months|y|yr|yrs|year|years)\b(?:\s*ago)?$/i);
  if (relMatch) {
    const amount = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    const refMs = referenceNow.getTime();
    let deltaMs = null;
    if (/^(s|sec)/.test(unit)) deltaMs = amount * 1000;
    else if (/^(m|min)/.test(unit) && !/^mo/.test(unit)) deltaMs = amount * 60 * 1000;
    else if (/^(h|hr)/.test(unit)) deltaMs = amount * 60 * 60 * 1000;
    else if (/^d/.test(unit)) deltaMs = amount * 24 * 60 * 60 * 1000;
    else if (/^w/.test(unit)) deltaMs = amount * 7 * 24 * 60 * 60 * 1000;
    else if (/^mo/.test(unit)) deltaMs = amount * 30 * 24 * 60 * 60 * 1000;
    else if (/^y/.test(unit)) deltaMs = amount * 365 * 24 * 60 * 60 * 1000;

    if (deltaMs !== null && Number.isFinite(deltaMs)) {
      return { iso: new Date(refMs - deltaMs).toISOString(), confidence: 'relative' };
    }
  }

  if (/^(just now|now|today)$/i.test(trimmed)) {
    return { iso: referenceNow.toISOString(), confidence: 'relative' };
  }
  if (/^yesterday$/i.test(trimmed)) {
    return { iso: new Date(referenceNow.getTime() - 24 * 60 * 60 * 1000).toISOString(), confidence: 'relative' };
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    return { iso: parsed.toISOString(), confidence: 'exact' };
  }

  return { iso: null, confidence: 'unparseable' };
}

/**
 * Safely extract a visible LinkedIn relative timestamp from the first few lines
 * of selected post text (e.g. "2h •", "5h ago", "45m • Edited", "1d").
 */
export function extractPostedAtFromText(rawText, referenceNow = new Date()) {
  if (!rawText) return { iso: null, confidence: 'missing' };
  const headText = String(rawText).slice(0, 600);
  const headLines = headText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 6);

  for (const line of headLines) {
    // 1. Standalone or LinkedIn header-style "2h •", "3h ago", "45m • Edited", "1d"
    const m = line.match(
      /^(\d+\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|mon|month|months|y|yr|yrs|year|years)\b(?:\s*ago)?)(?:\s*[•·|].*)?$/i
    );
    if (m) {
      const parsed = parsePostedAt(m[1], referenceNow);
      if (parsed.iso) return parsed;
    }
    if (/^(just now|today|yesterday)(?:\s*[•·|].*)?$/i.test(line)) {
      const token = line.match(/^(just now|today|yesterday)/i)[1];
      const parsed = parsePostedAt(token, referenceNow);
      if (parsed.iso) return parsed;
    }
  }

  // 2. Inline LinkedIn copied header: "...Follow 5h · ..." or "... • 2h • ..."
  const inlineMatch = headText.match(
    /(?:Follow\s+|[•·]\s*)(\d+\s*(?:m|min|mins|h|hr|hrs|d|w|wk|mo|y|yr)(?:\s*ago)?)(?=\s*[•·|\s]|$)/i
  );
  if (inlineMatch) {
    const parsed = parsePostedAt(inlineMatch[1], referenceNow);
    if (parsed.iso) return parsed;
  }

  return { iso: null, confidence: 'missing' };
}

const KNOWN_PORTALS = [
  ['linkedin.com', 'LinkedIn'],
  ['lnkd.in', 'LinkedIn'],
  ['naukri.com', 'Naukri'],
  ['wellfound.com', 'Wellfound'],
  ['angel.co', 'Wellfound'],
  ['indeed.com', 'Indeed'],
  ['indeed.co.in', 'Indeed'],
  ['glassdoor.com', 'Glassdoor'],
  ['glassdoor.co.in', 'Glassdoor'],
  ['internshala.com', 'Internshala'],
  ['instahyre.com', 'Instahyre'],
  ['cutshort.io', 'Cutshort'],
  ['hirist.tech', 'Hirist'],
  ['hirist.com', 'Hirist'],
  ['foundit.in', 'Foundit'],
  ['monsterindia.com', 'Foundit'],
  ['monster.com', 'Monster'],
  ['workatastartup.com', 'Y Combinator'],
  ['ycombinator.com', 'Y Combinator'],
  ['x.com', 'X'],
  ['twitter.com', 'X'],
  ['reddit.com', 'Reddit'],
  ['stackoverflow.com', 'Stack Overflow'],
  ['hiring.cafe', 'HiringCafe'],
  ['remotive.com', 'Remotive'],
  ['remoteok.com', 'RemoteOK'],
  ['arbeitnow.com', 'Arbeitnow'],
  ['dice.com', 'Dice'],
  ['ziprecruiter.com', 'ZipRecruiter'],
  ['shine.com', 'Shine'],
  ['timesjobs.com', 'TimesJobs'],
  ['hirect.in', 'Hirect'],
  ['apna.co', 'Apna'],
  ['unstop.com', 'Unstop'],
  ['greenhouse.io', 'Greenhouse'],
  ['lever.co', 'Lever'],
  ['ashbyhq.com', 'Ashby'],
  ['myworkdayjobs.com', 'Workday'],
  ['workday.com', 'Workday'],
];

export function detectPortalName(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return '';
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (!host) return '';
  for (const [domain, label] of KNOWN_PORTALS) {
    if (host === domain || host.endsWith(`.${domain}`)) {
      return label;
    }
  }
  return host;
}

export function sanitizeSheetCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  // Sheets uses RAW input mode, which already prevents formula evaluation.
  // Keeping raw text intact avoids corrupting data while preserving safety.
  return str;
}

export function redactSecret(value) {
  if (!value) return '[unset]';
  return '[configured]';
}

export function buildSearchUrl(keyword = 'react native hiring') {
  const params = new URLSearchParams({
    keywords: keyword,
    datePosted: '"past-24h"',
    sortBy: '"date_posted"',
  });
  return `https://www.linkedin.com/search/results/content/?${params.toString()}`;
}

export function extractUrlsFromText(text) {
  if (!text) return [];
  const matches = String(text).match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/gi) || [];
  return matches
    .map((m) => m.replace(/[),.;:!?]+$/g, ''))
    .map((m) => validateSafeHttpUrl(m))
    .filter(Boolean);
}

export function extractEmailsFromText(text) {
  if (!text) return [];
  const matches = String(text).match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
  return [...new Set(matches.map((e) => e.toLowerCase().trim()))];
}

export function extractPhonesFromText(text) {
  if (!text) return [];
  const matches = String(text).match(/(?:\+?\d[\d\s\-().]{6,}\d)/g) || [];
  return matches
    .map((m) => m.trim())
    .filter((m) => {
      const digits = m.replace(/\D/g, '');
      return digits.length >= 7 && digits.length <= 15;
    });
}

export function normalizeDigits(phone) {
  if (!phone) return '';
  return String(phone).replace(/\D/g, '');
}

export function isValidEmail(email) {
  if (!email || typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (hasCrlf(trimmed)) return false;
  return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(trimmed);
}

export function isRetryableError(err) {
  if (!err) return false;
  const status = err.status || err.code || err.response?.status;
  if ([429, 500, 502, 503, 504].includes(Number(status))) return true;
  const msg = String(err.message || err).toLowerCase();
  return (
    msg.includes('rate limit') ||
    msg.includes('quota') ||
    msg.includes('temporarily') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('"code":503') ||
    msg.includes('"code":429') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('enotfound') ||
    msg.includes('socket hang up') ||
    msg.includes('fetch failed')
  );
}

export async function withRetry(fn, { retries = 2, baseDelayMs = 250, shouldRetry = isRetryableError } = {}) {
  let attempt = 0;
  while (true) {
    try {
      return await fn(attempt);
    } catch (err) {
      attempt += 1;
      if (attempt > retries || !shouldRetry(err)) {
        throw err;
      }
      const delay = baseDelayMs * Math.pow(2, attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

export function truncate(str, maxLen = 500) {
  const s = String(str ?? '');
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 3) + '...';
}
