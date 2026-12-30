import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');

function parseBool(value, fallback = false) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return fallback;
  }
  const normalized = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function parseNumber(value, fallback = null) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseList(value) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function loadConfig(env = process.env) {
  const resumeRaw = env.RESUME_PATH || './storage/resume.pdf';
  const resumePath = path.isAbsolute(resumeRaw)
    ? resumeRaw
    : path.resolve(ROOT_DIR, resumeRaw);

  const applicantExperienceYears = parseNumber(env.APPLICANT_EXPERIENCE_YEARS, null);
  const primaryGeminiModel = (env.GEMINI_MODEL || '').trim();
  const fallbackGeminiModels = parseList(env.GEMINI_FALLBACK_MODELS);
  const geminiModels = [primaryGeminiModel, ...fallbackGeminiModels]
    .filter(Boolean)
    .filter((model, idx, arr) => arr.indexOf(model) === idx)
    .slice(0, 3);

  return {
    port: parseNumber(env.PORT, 4000),
    host: '127.0.0.1',
    localApiToken: (env.LOCAL_API_TOKEN || '').trim(),
    extensionAllowedOrigins: parseList(env.EXTENSION_ALLOWED_ORIGINS),

    googleClientId: (env.GOOGLE_CLIENT_ID || '').trim(),
    googleClientSecret: (env.GOOGLE_CLIENT_SECRET || '').trim(),
    googleRedirectUri: (env.GOOGLE_REDIRECT_URI || 'http://127.0.0.1:4000/oauth/callback').trim(),
    googleRefreshToken: (env.GOOGLE_REFRESH_TOKEN || '').trim(),
    googleSpreadsheetId: (env.GOOGLE_SPREADSHEET_ID || '').trim(),
    googleSheetsTab: (env.GOOGLE_SHEETS_TAB || 'Jobs').trim() || 'Jobs',

    geminiApiKey: (env.GEMINI_API_KEY || '').trim(),
    geminiModel: primaryGeminiModel,
    geminiFallbackModels: geminiModels.slice(1),
    geminiModels,

    telegramBotToken: (env.TELEGRAM_BOT_TOKEN || '').trim(),
    telegramChatId: (env.TELEGRAM_CHAT_ID || '').trim(),

    resumePath,
    applicant: {
      name: (env.APPLICANT_NAME || '').trim(),
      email: (env.APPLICANT_EMAIL || '').trim(),
      experienceYears: applicantExperienceYears,
      skills: parseList(env.APPLICANT_SKILLS),
      location: (env.APPLICANT_LOCATION || '').trim(),
      workAuth: (env.APPLICANT_WORK_AUTH || '').trim(),
      portfolioUrl: (env.PORTFOLIO_URL || '').trim(),
      githubUrl: (env.GITHUB_URL || '').trim(),
      phone: (env.APPLICANT_PHONE || '').trim(),
      highlightLine: (env.APPLICANT_HIGHLIGHT || '').trim(),
    },

    searchKeyword: (env.SEARCH_KEYWORD || 'react native hiring').trim() || 'react native hiring',
    maxPostAgeHours: Math.max(1, parseNumber(env.MAX_POST_AGE_HOURS, 24)),
    maxDailyApplications: Math.max(0, Math.floor(parseNumber(env.MAX_DAILY_APPLICATIONS, 15))),
    processIntervalMinutes: Math.max(1, parseNumber(env.PROCESS_INTERVAL_MINUTES, 180)),

    autoEmailEnabled: parseBool(env.AUTO_EMAIL_ENABLED, false),
    dryRun: parseBool(env.DRY_RUN, true),
    systemEnabled: parseBool(env.SYSTEM_ENABLED, true),
    dailyReportEnabled: parseBool(env.DAILY_REPORT_ENABLED, false),
    mockMode: parseBool(env.MOCK_MODE, false),
    tz: (env.TZ || 'Asia/Kolkata').trim() || 'Asia/Kolkata',
  };
}

export function isGoogleAuthConfigured(config) {
  return Boolean(
    config.googleClientId &&
    config.googleClientSecret &&
    config.googleRefreshToken
  );
}

export function isSheetsConfigured(config) {
  return Boolean(
    !config.mockMode &&
    isGoogleAuthConfigured(config) &&
    config.googleSpreadsheetId
  );
}

export function isGeminiConfigured(config) {
  return Boolean(!config.mockMode && config.geminiApiKey && config.geminiModel);
}

export function isGmailConfigured(config) {
  return Boolean(
    !config.mockMode &&
    isGoogleAuthConfigured(config) &&
    config.applicant.email
  );
}

export function isTelegramConfigured(config) {
  return Boolean(
    !config.mockMode &&
    config.telegramBotToken &&
    config.telegramChatId
  );
}

export function getEffectiveEmailMode(config) {
  if (!config.systemEnabled) return 'DISABLED';
  if (config.dryRun) return 'DRY_RUN';
  if (!config.autoEmailEnabled) return 'AUTO_EMAIL_OFF';
  return 'LIVE';
}
