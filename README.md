# LinkedIn Job Application Automation

A lightweight, personal-use **JavaScript (ESM)** automation tool backed by **Google Sheets** (sole persistent data store), **Gemini API** (with 3-model fast fallback), **Gmail API**, **Telegram Bot API**, and a minimal **Chrome Manifest V3 extension**.

Highlight any hiring post on **LinkedIn, Naukri, Wellfound, Indeed, Glassdoor, Internshala, or any job site** → right-click **Send to Hiring Tracker** → the extension auto-detects the portal name, the local server extracts details, saves a clean row in Google Sheets, emails your PDF resume when an application email is listed (dynamically naming the company & portal), and notifies you on Telegram whenever a phone/website is present — or when no contact info is found at all.

> **Important notes**
> - No automated LinkedIn scraping, scrolling, or login/CAPTCHA bypass. Post submission is user-triggered via right-click or the popup.
> - **Safe defaults**: `DRY_RUN=true` and `AUTO_EMAIL_ENABLED=false` in `.env.example`.
> - **Never commit** `.env`, OAuth tokens, or your resume PDF.
> - **Public repo note**: `templates/email.txt` is personalizable — replace any personal employer name before publishing if desired.

## Architecture

```mermaid
flowchart LR
  A["Job Sites (LinkedIn, Naukri, Wellfound, etc.)"] --> B["Chrome Extension (Right-click or Popup)"]
  B --> C["Local Express API (127.0.0.1:4000)"]
  C --> D["Google Sheets (Save PENDING row)"]
  D --> E["Gemini Extraction (3-model fallback)"]
  E --> F{"Duplicate or unverified contact?"}
  F -->|Yes| G["Mark DUPLICATE / REVIEW"]
  F -->|No| H["Accept (ELIGIBLE)"]
  H --> I{"Email available & allowed?"}
  I -->|Yes| J["Gmail Send (HTML + plain + PDF CV)"]
  I -->|No| K["NOT_AVAILABLE / SKIPPED"]
  J --> L{"Phone, website, or NO contacts?"}
  K --> L
  L -->|Yes| M["Telegram Notification"]
  L -->|No| N["Done"]
  M --> N
  N --> O["Update Google Sheet"]
```

## Key Features

- **Minimal dependencies**: Only `express`, `googleapis`, and `@google/genai`. No database, ORM, Redis, Docker, or TypeScript.
- **Chrome MV3 Extension (`extension/`)**:
  - **1-click right-click menu**: Highlight a post → right-click → **Send to Hiring Tracker** (auto-saves and triggers processing when enabled).
  - **Auto-saved popup drafts**: Clicking outside the popup won't wipe what you typed or pasted.
  - **Live Activity Feed**: Real-time banner + last 10 processed items showing job title, company, decision pill (`ELIGIBLE`, `REVIEW`, `DUPLICATE`, `INTERNAL_FAILURE`, `ERROR`), reason, and Email / Telegram chips.
  - **Batch paste**: Submit multiple posts separated by `---` or as a JSON array.
  - **Multi-portal detection**: Automatically identifies 30+ job sites (`LinkedIn`, `Naukri`, `Wellfound`, `Indeed`, `Glassdoor`, `Internshala`, `Instahyre`, `Cutshort`, `Hirist`, `Foundit`, `Y Combinator`, `X`, `Reddit`, `RemoteOK`, `Remotive`, `Greenhouse`, `Lever`, `Ashby`, `Workday`, etc.) — or falls back to the clean hostname — and stores it in column `A` (`portal_name`).
  - **Search URL safe**: Generic LinkedIn `/search/` and `/feed/` URLs are ignored for deduplication so multiple posts on the same search page never collide.
- **3-Model Gemini Fallback Chain**:
  - Tries `GEMINI_MODEL` first, then up to 2 fallback models from `GEMINI_FALLBACK_MODELS` within `500ms` on failure.
  - Live retry notices (`M2` / `M3` badge and pulsing amber banner in the extension).
  - If all 3 models fail, marks the row **`INTERNAL_FAILURE`** clearly in Sheets and the popup.
  - Verifies extracted emails, phone numbers, and URLs verbatim against the post text to block hallucinated contacts and unsafe URLs (`javascript:`, `data:`, credentialed URLs).
- **Manual-Pick Mode**:
  - Because you personally choose each post you right-click, role title, seniority, internship, experience range, and posting-age rejections are disabled.
  - Safety guards stay active: exact-vacancy dedup, contact verification, portal-only / no-email instruction blocking, daily cap, dry-run, and emergency stop.
- **Gmail Sending & Safe Reconciliation**:
  - Sends **`multipart/alternative`** (`text/plain` + HTML with real **`**bold**`** rendering and clickable links) + PDF resume attachment inside `multipart/mixed`.
  - Template placeholders: `{{jobTitle}}`, `{{applicantName}}`, `{{experienceDuration}}`, `{{verifiedRelevantSkills}}`, `{{highlightLine}}` (`APPLICANT_HIGHLIGHT`), `{{companyPhrase}}` (`" at Company"` when known), `{{portalName}}`, `{{portalPhrase}}` (`" on LinkedIn"` / `" on Naukri"` when known), `{{optionalPortfolioLine}}`, `{{optionalGitHubLine}}`, `{{optionalPhoneLine}}`, `{{optionalEmailLine}}`.
  - CR/LF header injection protection.
  - Adds a unique `X-Job-Attempt-Id` header and reconciles uncertain/timed-out sends against Gmail Sent (falling back to Sent metadata scan because Gmail replaces outgoing `Message-ID` headers) — never blindly resends.
- **Independent Telegram Alerts**:
  - Triggers when **`phone`** or **`website`** is present (even when an email was sent or failed), **or** when **no email, phone, website, or URL** is found.
  - Safe inline URL buttons only, copyable phone text, detailed network-error reporting, and safe retry for pre-connect DNS/connection blips.
- **Google Sheets Store (Clean 13-Column View)**:
  - **13 visible columns (`A:M`)**: `portal_name`, `job_title`, `company_name`, `experience_text`, `location`, `work_mode`, `email`, `phone`, `website`, `description` (full raw post text), `email_status`, `notification_status`, `last_error`.
  - **8 hidden system columns (`N:U`)**: `job_id`, `post_id`, `vacancy_key`, `email_attempt_id`, `raw_text`, `post_url`, `eligibility`, `applied_at`.
  - Uses `RAW` value input to prevent formula injection and preserve phone numbers as text.
  - Automatically applies frozen bold header, column widths, clipped text, hidden system columns, and conditional color highlights.
  - Fails closed if Google Sheets cannot be read or updated before sending an email.

## Requirements

- **Node.js 22+** (LTS recommended)
- **Google Chrome**
- A **Google Cloud** project (Sheets API + Gmail API + OAuth 2.0 client)
- A **Google Sheet**
- A **Gemini API key** from Google AI Studio
- A **Telegram bot** and your chat ID
- Your PDF resume placed under `storage/`

## Setup Guide (Windows PowerShell)

### 1. Install dependencies

```powershell
git clone <your-repo-url>
cd linkedin-job-automation
npm install
```

### 2. Create `.env`

```powershell
Copy-Item .env.example .env
Copy-Item templates\email.example.txt templates\email.txt
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

Paste the generated hex string into `LOCAL_API_TOKEN=` in `.env`, then fill in your profile:

- `APPLICANT_NAME`, `APPLICANT_EMAIL`, `APPLICANT_EXPERIENCE_YEARS`, `APPLICANT_SKILLS`
- Optional: `APPLICANT_LOCATION`, `APPLICANT_WORK_AUTH`, `PORTFOLIO_URL`, `GITHUB_URL`, `APPLICANT_PHONE`, `APPLICANT_HIGHLIGHT`
- `RESUME_PATH=./storage/your-resume.pdf` (place your PDF in `storage/`)

### 3. Google Cloud OAuth (Sheets + Gmail)

1. In [Google Cloud Console](https://console.cloud.google.com/), create or select a project and enable **Google Sheets API** and **Gmail API**.
2. Configure **OAuth consent screen / Audience**: External, Testing mode, add your Gmail address as a **Test user**.
3. Create an **OAuth 2.0 Client ID** (Web application with redirect URI `http://127.0.0.1:4000/oauth/callback`, or Desktop app).
4. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`.
5. Run:
   ```powershell
   npm run auth:google
   ```
6. Open **`http://127.0.0.1:4000/oauth/start`** in your browser, approve the Sheets + Gmail permissions, and paste the printed `GOOGLE_REFRESH_TOKEN` into `.env`.

> **Tip:** To send emails from a **different** Gmail account than the Sheet owner, share the Sheet with the sending Gmail as Editor, add that Gmail as a Test user, authorize as it, and set `APPLICANT_EMAIL` to that Gmail.
>
> **Testing-mode expiry:** Google OAuth Testing-mode refresh tokens expire every **7 days** — re-run `npm run auth:google` when needed.

### 4. Initialize Google Sheet

1. Create a blank Google Sheet and copy only the **ID** between `/d/` and `/edit` in its URL into `GOOGLE_SPREADSHEET_ID=`.
2. Ensure `MOCK_MODE=false`, then run:
   ```powershell
   npm run sheet:init
   # Optional formula-only Dashboard tab:
   npm run sheet:init -- --dashboard
   ```

### 5. Gemini API (with 3-Model Fallback)

1. Create an API key in [Google AI Studio](https://aistudio.google.com/apikey) and set `GEMINI_API_KEY=`.
2. Set your primary model and up to 2 fallback models (verify availability on your key):
   ```dotenv
   GEMINI_MODEL=gemini-flash-lite-latest
   GEMINI_FALLBACK_MODELS=gemini-3.1-flash-lite,gemini-3.5-flash-lite
   ```

> **Note:** If another tool sets `GOOGLE_GEMINI_BASE_URL` in your shell environment, the server automatically ignores it and reads `GEMINI_API_KEY` from `.env` against `https://generativelanguage.googleapis.com`.

### 6. Telegram Bot

1. Message `@BotFather` → `/newbot` → paste the token into `TELEGRAM_BOT_TOKEN=`.
2. Open your new bot and send `/start` + `hi`.
3. Fetch your chat ID locally:
   ```powershell
   Invoke-RestMethod "https://api.telegram.org/bot<YOUR_BOT_TOKEN>/getUpdates" | ConvertTo-Json -Depth 6
   ```
4. Copy `message.chat.id` into `TELEGRAM_CHAT_ID=`.

### 7. Load the Chrome Extension

1. Open `chrome://extensions` → enable **Developer mode**.
2. Click **Load unpacked** → select the `extension` folder.
3. Open the popup → **Local Server Settings** → enter `http://127.0.0.1:4000` and your `LOCAL_API_TOKEN` → **Save Settings**.
4. *(Recommended)* Copy the extension's 32-letter ID and set `EXTENSION_ALLOWED_ORIGINS=chrome-extension://<your-extension-id>` in `.env`.

### 8. Start & Test

```powershell
# Run automated tests (30 unit & acceptance tests)
npm test

# Start the local server (uses DRY_RUN=true by default)
npm start

# Development auto-reload
npm run dev
```

To try before configuring credentials, set `MOCK_MODE=true` and `DRY_RUN=true` in `.env` (uses an in-memory mock store and prints previews to console).

When ready to send real emails:

```dotenv
MOCK_MODE=false
DRY_RUN=false
AUTO_EMAIL_ENABLED=true
SYSTEM_ENABLED=true
```

Restart `npm start`. To trigger an **emergency stop**, set `SYSTEM_ENABLED=false` and restart.

## Configuration Reference (`.env`)

| Variable | Default | Description |
|---|---|---|
| `PORT` | `4000` | Localhost port (always bound to `127.0.0.1`) |
| `LOCAL_API_TOKEN` | *(required)* | Random bearer token shared with the Chrome extension |
| `EXTENSION_ALLOWED_ORIGINS` | *(blank)* | Optional exact `chrome-extension://<id>` CORS allowlist |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` | *(required)* | Google OAuth 2.0 credentials for Sheets + Gmail |
| `GOOGLE_REDIRECT_URI` | `http://127.0.0.1:4000/oauth/callback` | Loopback redirect URI |
| `GOOGLE_SPREADSHEET_ID` | *(required)* | Spreadsheet ID (not the full URL) |
| `GOOGLE_SHEETS_TAB` | `Jobs` | Target tab name |
| `GEMINI_API_KEY` | *(required)* | Google AI Studio API key |
| `GEMINI_MODEL` | *(required)* | Primary Gemini model ID |
| `GEMINI_FALLBACK_MODELS` | *(blank)* | Comma-separated backup models (max 2, total 3) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | *(optional)* | Telegram bot credentials for alerts |
| `RESUME_PATH` | `./storage/resume.pdf` | Path to your personal PDF resume |
| `APPLICANT_HIGHLIGHT` | *(blank)* | Optional text for `{{highlightLine}}` in `templates/email.txt` |
| `MAX_DAILY_APPLICATIONS` | `15` | Daily email cap (in `TZ`) |
| `PROCESS_INTERVAL_MINUTES` | `180` | Background timer interval |
| `AUTO_EMAIL_ENABLED` | `false` | Must be `true` (with `DRY_RUN=false`) to send real emails |
| `DRY_RUN` | `true` | Always overrides `AUTO_EMAIL_ENABLED` |
| `SYSTEM_ENABLED` | `true` | Emergency stop switch (`false` stops processing/sends) |
| `DAILY_REPORT_ENABLED` | `false` | Optional once-per-day Telegram summary |
| `MOCK_MODE` | `false` | In-memory mock services (non-persistent) |
| `TZ` | `Asia/Kolkata` | Timezone for 12-hour IST timestamps & daily caps |

## Local API Endpoints

All endpoints bind strictly to `127.0.0.1`:

- `GET /api/status` — health, mode, processing flag, live model/fallback notice, and last run summary (no secrets).
- `POST /api/posts` *(Bearer token required)* — accepts `{ posts: [{ postUrl, portalName, author, rawText, postedAt }] }` (max 50 posts / `256kb`). Writes to Sheets before returning accepted/duplicate/rejected counts.
- `POST /api/run` *(Bearer token required)* — processes pending rows; returns `items`, `fallbackEvents`, and `internalFailures`. Returns HTTP `409` if already running.

## Project Structure

```text
extension/
  manifest.json        # Chrome MV3 manifest (storage + contextMenus)
  background.js        # Right-click "Send to Hiring Tracker" + live status polling
  popup.html           # Extension popup UI with live activity feed
  popup.css            # Modern card layout & status pills
  popup.js             # Auto-saved drafts, activity feed, batch paste, triggers
scripts/
  google-auth.js       # Local OAuth 2.0 helper (/oauth/start + CSRF state check)
  init-sheet.js        # Creates Jobs headers, formatting (+ optional Dashboard)
src/
  config.js            # Env parsing, 3-model Gemini list, helpers
  utils.js             # Canonical URLs, post IDs, 12h IST dates, retries
  filter.js            # Manual-pick eligibility, dedup key, portal-only check
  automation.js        # Single-worker orchestrator, fallback events, reconciliation
  index.js             # Minimal localhost Express API server
  services/
    google-auth.js     # OAuth2 client & scope definitions
    sheets.js          # Google Sheets API v4 (13 visible + 8 hidden cols) + mock
    gemini.js          # @google/genai structured extraction + 3-model fallback
    gmail.js           # HTML + plain MIME builder, PDF attachment, reconciliation
    telegram.js        # Native fetch alerts, inline buttons, safe connect retry
storage/
  .gitkeep             # Put your resume PDF here (gitignored)
templates/
  email.example.txt    # Generic starter template (copy to email.txt; supports **bold**)
test/
  automation.test.js   # Acceptance tests for full pipeline, API, fallback
  filter.test.js       # Unit tests for filter, MIME/HTML, IST dates, Sheets
.env.example
.gitignore
package.json
README.md
```

## Security & Known Limitations

- **Single server instance**: Google Sheets has no ACID transactions; run only one server process.
- **LinkedIn terms**: Results are personalized and automated scraping violates LinkedIn's User Agreement. V1 uses user-triggered submission only.
- **OAuth expiry**: Testing-mode Google OAuth tokens expire every 7 days.
- **Gmail send ≠ delivered**: A Gmail API success means accepted/sent, not guaranteed inbox placement.
- **No auto follow-ups or reply tracking** in V1.
- **API quotas**: Free-tier quotas for Gemini, Gmail, and Sheets may change over time.
- **Local machine required**: Your PC and internet must be running for scheduled processing.
