import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import {
  ROOT_DIR,
  getEffectiveEmailMode,
  isGeminiConfigured,
  isGmailConfigured,
  isSheetsConfigured,
  isTelegramConfigured,
  loadConfig,
} from './config.js';
import { AutomationEngine } from './automation.js';
import { InMemorySheetsService, SheetsService } from './services/sheets.js';
import { GeminiService } from './services/gemini.js';
import { GmailService } from './services/gmail.js';
import { TelegramService } from './services/telegram.js';
import { timingSafeEqualStr } from './utils.js';

const MAX_BATCH_SIZE = 50;
const MAX_POST_TEXT_CHARS = 20_000;
const MAX_AUTHOR_CHARS = 300;
const MAX_URL_CHARS = 2_000;

function extractProvidedToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  const headerToken = req.headers['x-local-token'];
  if (typeof headerToken === 'string') return headerToken.trim();
  return '';
}

function isOriginAllowed(origin, allowedOrigins = []) {
  if (!origin) return true; // Non-browser local clients (curl/PowerShell/tests)
  if (allowedOrigins.length > 0) {
    return allowedOrigins.includes(origin);
  }
  // Default: allow Chrome extension origins and loopback origins; deny arbitrary web sites
  return (
    origin.startsWith('chrome-extension://') ||
    origin === 'http://127.0.0.1' ||
    origin.startsWith('http://127.0.0.1:') ||
    origin === 'http://localhost' ||
    origin.startsWith('http://localhost:')
  );
}

export function createServices(config) {
  let sheets = null;
  let gemini = null;
  let gmail = null;
  let telegram = null;

  if (config.mockMode) {
    sheets = new InMemorySheetsService();
    gemini = new GeminiService(config, { mock: true });
    gmail = new GmailService(config, { mock: true });
    telegram = new TelegramService(config, { mock: true });
    return { sheets, gemini, gmail, telegram };
  }

  if (isSheetsConfigured(config)) {
    sheets = new SheetsService(config);
  }
  if (isGeminiConfigured(config)) {
    gemini = new GeminiService(config);
  }
  if (isGmailConfigured(config)) {
    gmail = new GmailService(config);
  }
  if (isTelegramConfigured(config)) {
    telegram = new TelegramService(config);
  }

  return { sheets, gemini, gmail, telegram };
}

export function createApp({ config, engine }) {
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      if (!isOriginAllowed(origin, config.extensionAllowedOrigins)) {
        return res.status(403).json({ error: 'Origin not allowed.' });
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Local-Token');
    }
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  app.use(express.json({ limit: '256kb' }));

  const requireToken = (req, res, next) => {
    if (!config.localApiToken) {
      return res.status(503).json({
        error: 'LOCAL_API_TOKEN is not configured in .env. Refusing unauthenticated request.',
      });
    }
    const provided = extractProvidedToken(req);
    if (!provided || !timingSafeEqualStr(provided, config.localApiToken)) {
      return res.status(401).json({ error: 'Unauthorized: invalid or missing local API token.' });
    }
    return next();
  };

  app.get('/api/status', (_req, res) => {
    const status = engine.getStatus();
    res.json({
      ...status,
      effectiveEmailMode: getEffectiveEmailMode(config),
      tokenConfigured: Boolean(config.localApiToken),
    });
  });

  app.post('/api/posts', requireToken, async (req, res) => {
    const body = req.body;
    if (!body || !Array.isArray(body.posts)) {
      return res.status(400).json({ error: 'Expected JSON body: { posts: [{ postUrl, author, rawText, postedAt }] }.' });
    }
    if (body.posts.length === 0) {
      return res.status(400).json({ error: 'posts array must not be empty.' });
    }
    if (body.posts.length > MAX_BATCH_SIZE) {
      return res.status(413).json({ error: `Batch size exceeds limit of ${MAX_BATCH_SIZE} posts.` });
    }

    const normalized = [];
    for (let i = 0; i < body.posts.length; i += 1) {
      const p = body.posts[i];
      if (!p || typeof p !== 'object') {
        return res.status(400).json({ error: `posts[${i}] must be an object.` });
      }
      const rawText = typeof p.rawText === 'string' ? p.rawText : '';
      const author = typeof p.author === 'string' ? p.author : '';
      const postUrl = typeof p.postUrl === 'string' ? p.postUrl : '';
      const portalName = typeof p.portalName === 'string' ? p.portalName.trim().slice(0, 100) : '';
      const postedAt = p.postedAt === null || p.postedAt === undefined ? '' : String(p.postedAt);

      if (rawText.length > MAX_POST_TEXT_CHARS) {
        return res.status(413).json({ error: `posts[${i}].rawText exceeds ${MAX_POST_TEXT_CHARS} chars.` });
      }
      if (author.length > MAX_AUTHOR_CHARS) {
        return res.status(400).json({ error: `posts[${i}].author exceeds ${MAX_AUTHOR_CHARS} chars.` });
      }
      if (postUrl.length > MAX_URL_CHARS) {
        return res.status(400).json({ error: `posts[${i}].postUrl exceeds ${MAX_URL_CHARS} chars.` });
      }
      normalized.push({ postUrl, portalName, author, rawText, postedAt });
    }

    try {
      const result = await engine.ingestPosts(normalized);
      return res.status(200).json(result);
    } catch (err) {
      const status = err.status || 500;
      return res.status(status).json({ error: err.message });
    }
  });

  app.post('/api/run', requireToken, async (_req, res) => {
    const result = await engine.runPending({ trigger: 'manual' });
    if (result.busy) {
      return res.status(409).json(result);
    }
    if (result.ok === false) {
      return res.status(503).json(result);
    }
    return res.status(200).json(result);
  });

  // Handle oversized JSON payloads and malformed JSON cleanly
  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request payload too large (max 256kb).' });
    }
    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({ error: 'Invalid JSON payload.' });
    }
    console.error('[server] unhandled error:', err?.message || err);
    return res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}

function readDotEnvKey(keyName) {
  try {
    const envPath = path.join(ROOT_DIR, '.env');
    if (!fs.existsSync(envPath)) return '';
    const line = fs
      .readFileSync(envPath, 'utf8')
      .split(/\r?\n/)
      .find((l) => l.startsWith(`${keyName}=`));
    if (!line) return '';
    return line
      .slice(keyName.length + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
  } catch {
    return '';
  }
}

export async function startServer() {
  const config = loadConfig();
  if (process.env.GOOGLE_GEMINI_BASE_URL) {
    const dotEnvGeminiKey = readDotEnvKey('GEMINI_API_KEY');
    if (dotEnvGeminiKey) {
      config.geminiApiKey = dotEnvGeminiKey;
      console.warn(
        '[startup] Ignoring shell GOOGLE_GEMINI_BASE_URL/GEMINI_API_KEY override; using GEMINI_API_KEY from .env against Google AI Studio.'
      );
    }
  }
  if (!config.localApiToken) {
    console.warn(
      `[startup] WARNING: LOCAL_API_TOKEN is empty. Generate one (e.g. ${crypto.randomBytes(24).toString('hex')}) and put it in .env. Protected endpoints will return 503 until set.`
    );
  }
  if (config.mockMode) {
    console.warn(
      '[startup] MOCK_MODE=true: Using in-memory mock Sheets and mock Gemini/Gmail/Telegram. Data will NOT persist across restarts.'
    );
  }

  const services = createServices(config);
  const engine = new AutomationEngine({ config, ...services });
  const app = createApp({ config, engine });

  if (services.sheets && !services.sheets.isMock) {
    try {
      await services.sheets.ensureInitialized({ includeDashboard: false });
      console.log(`[startup] Google Sheets "${services.sheets.sheetName}" verified.`);
    } catch (err) {
      console.error('[startup] WARNING: Google Sheets initialization check failed:', err.message);
    }
  }

  engine.startScheduler();

  return new Promise((resolve) => {
    const server = app.listen(config.port, config.host, () => {
      console.log(`[startup] Server listening on http://${config.host}:${config.port}`);
      console.log(
        `[startup] Mode: ${getEffectiveEmailMode(config)} | DRY_RUN=${config.dryRun} | AUTO_EMAIL_ENABLED=${config.autoEmailEnabled} | SYSTEM_ENABLED=${config.systemEnabled}`
      );
      resolve({ server, engine, config });
    });
  });
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('[startup] Fatal error:', err.message);
    process.exit(1);
  });
}
