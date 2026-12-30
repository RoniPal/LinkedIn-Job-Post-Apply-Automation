import { ELIGIBILITY } from './services/sheets.js';
import {
  normalizeForKey,
  normalizeWhitespace,
  parseTimestamp,
  sha256Short,
} from './utils.js';

const SENIOR_ROLE_REGEX = /\b(senior|sr\.?|lead|principal|staff|architect|engineering manager|tech lead|team lead|head of|vp|director)\b/i;
const INTERN_ROLE_REGEX = /\b(intern|internship|interns|trainee)\b/i;
const JUNIOR_ROLE_REGEX = /\b(junior|jr\.?)\b/i;
const REACT_NATIVE_REGEX = /\breact[\s\-_]*native\b/i;
const ROLE_WORD_REGEX = /\b(developer|engineer|programmer|sde|dev)\b/i;
const EXCLUDED_NON_DEV_REGEX = /\b(support|security|sales|marketing|recruiter|hr|analyst|admin|qa|test(?:er|ing)|devops|data\s+engineer)\b/i;
const TARGET_TITLE_REGEX = /\b(front[\s\-_]*end|ui\s+developer|react(?:\.?\s*js)?|mobile(?:\s*app(?:lication)?)?|application|app|ios|android)\b/i;
const NO_EMAIL_INSTRUCTION_REGEX = /\b(apply\s+only\s+(?:via|through|on|at)\s+(?:the\s+)?(?:portal|website|link|form|careers?\s+page)|portal\s+only|website\s+only|form\s+only|dm\s+only|no\s+emails?|do\s+not\s+email|don'?t\s+email|emails?\s+(?:will\s+)?not\s+(?:be\s+)?accepted|no\s+email\s+applications?)\b/i;

export function hasNoEmailInstruction(applicationInstructions, rawText = '') {
  const combined = `${applicationInstructions || ''}\n${rawText || ''}`;
  return NO_EMAIL_INSTRUCTION_REGEX.test(combined);
}

export function isReactNativeRole(job) {
  const title = job.jobTitle || '';
  const stack = Array.isArray(job.techStack) ? job.techStack.join(' ') : String(job.techStack || '');
  if (REACT_NATIVE_REGEX.test(title)) return true;
  if (!title && REACT_NATIVE_REGEX.test(stack)) return true;
  if (/\bmobile\s*(?:app)?\s*(?:developer|engineer|intern)\b/i.test(title) && REACT_NATIVE_REGEX.test(stack)) {
    return true;
  }
  return false;
}

export function isTargetRole(job) {
  if (isReactNativeRole(job)) return true;
  const title = normalizeWhitespace(job.jobTitle || '');
  const stack = Array.isArray(job.techStack) ? job.techStack.join(' ') : String(job.techStack || '');
  // Accept any role whose title contains "junior" / "jr." (senior/intern checked separately)
  if (title && JUNIOR_ROLE_REGEX.test(title)) {
    return true;
  }
  if (!title) {
    return /\b(react[\s\-_]*native|ios|android|front[\s\-_]*end)\b/i.test(stack);
  }
  if (EXCLUDED_NON_DEV_REGEX.test(title)) return false;
  if (TARGET_TITLE_REGEX.test(title) && ROLE_WORD_REGEX.test(title)) {
    return true;
  }
  // Allow concise bare titles like "Frontend", "iOS", "Android", "Mobile App"
  if (/^(?:junior|jr\.?|associate|entry[\s\-]*level)?\s*(?:front[\s\-_]*end|mobile(?:\s*app)?|ios|android|react(?:\.?\s*js)?)$/i.test(title)) {
    return true;
  }
  return false;
}

export function isSeniorRole(job) {
  return SENIOR_ROLE_REGEX.test(job.jobTitle || '');
}

export function isInternRole(job) {
  return INTERN_ROLE_REGEX.test(job.jobTitle || '');
}

export function resolveCompany(job, posterName = '') {
  const company = normalizeWhitespace(job.companyName);
  if (company) {
    return { companyName: company, companyIsFallback: false };
  }
  const poster = normalizeWhitespace(posterName);
  if (poster) {
    return { companyName: poster, companyIsFallback: true };
  }
  return { companyName: '', companyIsFallback: false };
}

export function buildVacancyKey(job, companyName, postId = '') {
  const companyKey = normalizeForKey(companyName || 'unknown');
  const titleKey = normalizeForKey(job.jobTitle || 'unknown-role');
  const locationKey = normalizeForKey(job.location || job.workMode || 'unspecified');
  const contactKey = normalizeForKey(
    job.email || job.phone || job.website || postId || 'no-contact'
  );
  return `${companyKey}|${titleKey}|${locationKey}|${contactKey}`;
}

export function buildChildJobId(postId, index) {
  if (index === 0) return `job_${sha256Short(`${postId}|0`, 16)}`;
  return `job_${sha256Short(`${postId}|${index}`, 16)}`;
}

export function evaluatePostRecency(postedAtInput, maxPostAgeHours = 24, referenceNow = new Date()) {
  if (!postedAtInput) {
    return { ok: false, reason: 'Posting time missing or unclear; manual review required.' };
  }
  const postedDate = parseTimestamp(postedAtInput);
  if (!postedDate) {
    return { ok: false, reason: 'Posting time unparseable; manual review required.' };
  }
  const ageHours = (referenceNow.getTime() - postedDate.getTime()) / (1000 * 60 * 60);
  if (ageHours < -1) {
    return { ok: false, reason: 'Posting time appears to be in the future; manual review required.' };
  }
  if (ageHours > maxPostAgeHours) {
    return {
      ok: false,
      ageHours: Number(ageHours.toFixed(1)),
      reason: `Post is stale (${ageHours.toFixed(1)}h old, limit ${maxPostAgeHours}h); manual review required.`,
    };
  }
  return { ok: true, ageHours: Number(Math.max(0, ageHours).toFixed(1)), reason: '' };
}

function checkMandatoryRequirements(mandatoryRequirements = [], applicant = {}) {
  if (!Array.isArray(mandatoryRequirements) || mandatoryRequirements.length === 0) {
    return { ok: true, unverified: [] };
  }

  const verifiedText = [
    ...(Array.isArray(applicant.skills) ? applicant.skills : []),
    applicant.location || '',
    applicant.workAuth || '',
  ]
    .join(' ')
    .toLowerCase();

  const unverified = [];
  for (const req of mandatoryRequirements) {
    const cleaned = normalizeWhitespace(req);
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    // Skip generic React Native or experience requirements already checked separately
    if (REACT_NATIVE_REGEX.test(lower) && !/\b(years?|yrs?|degree|visa|citizen|location|relocate)\b/i.test(lower)) {
      continue;
    }
    const tokens = lower.split(/[^a-z0-9.+#]+/).filter((t) => t.length >= 2);
    const matched = tokens.length > 0 && tokens.some((t) => verifiedText.includes(t));
    if (!matched) {
      unverified.push(cleaned);
    }
  }

  return {
    ok: unverified.length === 0,
    unverified,
  };
}

/**
 * Deterministic eligibility evaluator.
 * AI extracts fields; this JS function makes all eligibility and email-allowance decisions.
 */
export function evaluateJobEligibility({
  job,
  posterName = '',
  postId = '',
  postedAtIso = null,
  rawText = '',
  config,
  existingRecords = [],
  currentJobId = null,
  referenceNow = new Date(),
}) {
  const { companyName, companyIsFallback } = resolveCompany(job, posterName);
  const vacancyKey = buildVacancyKey(job, companyName, postId);
  const noEmailAllowed = hasNoEmailInstruction(job.applicationInstructions, rawText);

  const base = {
    companyName,
    companyIsFallback,
    vacancyKey,
    noEmailAllowed,
  };

  // Safety guard 1: block unverified/fabricated contacts extracted by AI
  if (job._fabricatedContact) {
    const warningText = (job._contactWarnings || []).join('; ');
    return {
      ...base,
      eligibility: ELIGIBILITY.REVIEW,
      reason: `Unverified or suspicious contact extracted: ${warningText || 'failed verification'}.`,
    };
  }

  // Safety guard 2: prevent duplicate applications to the exact same vacancy
  const peers = existingRecords.filter(
    (rec) =>
      rec.job_id !== currentJobId &&
      rec.eligibility !== ELIGIBILITY.EXPANDED &&
      rec.eligibility !== ELIGIBILITY.DUPLICATE
  );

  const exactVacancyDup = peers.find((rec) => rec.vacancy_key && rec.vacancy_key === vacancyKey);
  if (exactVacancyDup) {
    return {
      ...base,
      eligibility: ELIGIBILITY.DUPLICATE,
      reason: `Duplicate vacancy matching existing job_id="${exactVacancyDup.job_id}".`,
    };
  }

  // Owner manually selected this post — accept regardless of role title, seniority,
  // experience range, posting time, or mandatory requirements.
  const reasons = ['Accepted (owner-selected post)'];
  if (noEmailAllowed) {
    reasons.push('explicit portal-only / no-email instruction detected (email sending disabled)');
  }
  if (companyIsFallback) {
    reasons.push('company fallback to poster name');
  }

  return {
    ...base,
    eligibility: ELIGIBILITY.ELIGIBLE,
    reason: reasons.join('; ') + '.',
  };
}
