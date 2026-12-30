import { loadConfig, isSheetsConfigured } from '../src/config.js';
import { SheetsService } from '../src/services/sheets.js';

async function main() {
  const includeDashboard = process.argv.includes('--dashboard');
  const config = loadConfig();

  if (!isSheetsConfigured(config)) {
    console.error(
      'Error: Google Sheets is not configured. Ensure MOCK_MODE=false and set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, and GOOGLE_SPREADSHEET_ID in .env.'
    );
    process.exit(1);
  }

  const sheets = new SheetsService(config);
  const result = await sheets.ensureInitialized({ includeDashboard });
  console.log(
    `Sheet "${result.sheetName}" initialized (headerCreated=${result.headerCreated}, dashboard=${includeDashboard}).`
  );
}

main().catch((err) => {
  console.error('Failed to initialize Google Sheet:', err.message);
  process.exit(1);
});
