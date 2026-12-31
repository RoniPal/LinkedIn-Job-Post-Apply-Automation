import { google } from 'googleapis';
import { createOAuth2Client } from './google-auth.js';
import { nowIst, sanitizeSheetCell, withRetry } from '../utils.js';

export const VISIBLE_COLUMNS = [
  'portal_name',
  'job_title',
  'company_name',
  'experience_text',
  'location',
  'work_mode',
  'email',
  'phone',
  'website',
  'description',
  'email_status',
  'notification_status',
  'last_error',
];

// Compact internal columns placed after visible columns and hidden in Google Sheets
// so dedup, restart recovery of PENDING rows, daily cap, Telegram post links,
// and timeout reconciliation keep working without changing any other field logic.
export const SYSTEM_COLUMNS = [
  'job_id',
  'post_id',
  'vacancy_key',
  'email_attempt_id',
  'raw_text',
  'post_url',
  'eligibility',
  'applied_at',
];

export const JOB_COLUMNS = [...VISIBLE_COLUMNS, ...SYSTEM_COLUMNS];

const VISIBLE_COLUMN_WIDTHS = [
  115, // portal_name
  190, // job_title
  160, // company_name
  115, // experience_text
  140, // location
  95,  // work_mode
  210, // email
  130, // phone
  200, // website
  320, // description
  125, // email_status
  140, // notification_status
  220, // last_error
];

export const ELIGIBILITY = Object.freeze({
  PENDING: 'PENDING',
  ELIGIBLE: 'ELIGIBLE',
  REVIEW: 'REVIEW',
  REJECTED: 'REJECTED',
  DUPLICATE: 'DUPLICATE',
  EXPANDED: 'EXPANDED',
  INTERNAL_FAILURE: 'INTERNAL_FAILURE',
});

export const EMAIL_STATUS = Object.freeze({
  NOT_PROCESSED: 'NOT_PROCESSED',
  NOT_AVAILABLE: 'NOT_AVAILABLE',
  DRY_RUN: 'DRY_RUN',
  READY: 'READY',
  SENDING: 'SENDING',
  SENT: 'SENT',
  FAILED: 'FAILED',
  UNKNOWN: 'UNKNOWN',
  SKIPPED: 'SKIPPED',
});

export const NOTIFICATION_STATUS = Object.freeze({
  NOT_REQUIRED: 'NOT_REQUIRED',
  PENDING: 'PENDING',
  SENT: 'SENT',
  FAILED: 'FAILED',
  UNKNOWN: 'UNKNOWN',
});

export function columnIndexToLetter(index) {
  let num = index + 1;
  let letters = '';
  while (num > 0) {
    const rem = (num - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    num = Math.floor((num - 1) / 26);
  }
  return letters;
}

const LAST_COLUMN_LETTER = columnIndexToLetter(JOB_COLUMNS.length - 1);

export function recordToRow(record) {
  return JOB_COLUMNS.map((col) => {
    const value = record[col];
    if (value === null || value === undefined) return '';
    if (Array.isArray(value)) return sanitizeSheetCell(value.join(', '));
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    return sanitizeSheetCell(value);
  });
}

export function rowToRecord(row, rowNumber) {
  const record = { _rowNumber: rowNumber };
  JOB_COLUMNS.forEach((col, i) => {
    record[col] = row && row[i] !== undefined ? String(row[i]) : '';
  });
  return record;
}

function escapeSheetTitle(title) {
  return `'${String(title).replace(/'/g, "''")}'`;
}

export class SheetsService {
  constructor(config, { sheetsClient = null } = {}) {
    this.config = config;
    this.spreadsheetId = config.googleSpreadsheetId;
    this.sheetName = config.googleSheetsTab || 'Jobs';
    this.isMock = false;
    if (sheetsClient) {
      this.sheets = sheetsClient;
    } else {
      const auth = createOAuth2Client(config);
      this.sheets = google.sheets({ version: 'v4', auth });
    }
  }

  get rangeAll() {
    return `${escapeSheetTitle(this.sheetName)}!A:${LAST_COLUMN_LETTER}`;
  }

  get rangeHeaders() {
    return `${escapeSheetTitle(this.sheetName)}!A1:${LAST_COLUMN_LETTER}1`;
  }

  async ensureInitialized({ includeDashboard = false } = {}) {
    const meta = await withRetry(() =>
      this.sheets.spreadsheets.get({
        spreadsheetId: this.spreadsheetId,
        fields: 'sheets.properties(sheetId,title)',
      })
    );

    const existingSheets = (meta.data.sheets || []).map((s) => s.properties?.title);
    const requests = [];

    if (!existingSheets.includes(this.sheetName)) {
      requests.push({
        addSheet: { properties: { title: this.sheetName } },
      });
    }

    if (includeDashboard && !existingSheets.includes('Dashboard')) {
      requests.push({
        addSheet: { properties: { title: 'Dashboard' } },
      });
    }

    if (requests.length > 0) {
      await withRetry(() =>
        this.sheets.spreadsheets.batchUpdate({
          spreadsheetId: this.spreadsheetId,
          requestBody: { requests },
        })
      );
    }

    const headerRes = await withRetry(() =>
      this.sheets.spreadsheets.values.get({
        spreadsheetId: this.spreadsheetId,
        range: this.rangeHeaders,
      })
    );

    const existingHeader = headerRes.data.values?.[0] || [];
    const headerMissing = existingHeader.length === 0 || existingHeader.every((c) => !String(c).trim());

    if (headerMissing) {
      await withRetry(() =>
        this.sheets.spreadsheets.values.update({
          spreadsheetId: this.spreadsheetId,
          range: this.rangeHeaders,
          valueInputOption: 'RAW',
          requestBody: { values: [JOB_COLUMNS] },
        })
      );
      await this.formatJobsSheet();
    } else {
      const mismatch = JOB_COLUMNS.some((col, idx) => existingHeader[idx] !== col);
      if (mismatch) {
        throw new Error(
          `Existing header in "${this.sheetName}" does not match expected schema. Refusing to overwrite existing records.`
        );
      }
    }

    if (includeDashboard) {
      await this.ensureDashboardFormulas();
    }

    return { sheetName: this.sheetName, headerCreated: headerMissing };
  }

  async formatJobsSheet() {
    const meta = await withRetry(() =>
      this.sheets.spreadsheets.get({
        spreadsheetId: this.spreadsheetId,
        fields: 'sheets.properties(sheetId,title)',
      })
    );
    const sheet = (meta.data.sheets || []).find((s) => s.properties?.title === this.sheetName);
    const sheetId = sheet?.properties?.sheetId;
    if (sheetId === undefined || sheetId === null) return;

    const eligIdx = JOB_COLUMNS.indexOf('eligibility');
    const colorRule = (value, bg, fg) => ({
      addConditionalFormatRule: {
        rule: {
          ranges: [
            {
              sheetId,
              startRowIndex: 1,
              startColumnIndex: eligIdx,
              endColumnIndex: eligIdx + 1,
            },
          ],
          booleanRule: {
            condition: {
              type: 'TEXT_EQ',
              values: [{ userEnteredValue: value }],
            },
            format: {
              backgroundColor: bg,
              textFormat: { foregroundColor: fg, bold: true },
            },
          },
        },
        index: 0,
      },
    });

    const requests = [
      // Freeze header row
      {
        updateSheetProperties: {
          properties: {
            sheetId,
            gridProperties: { frozenRowCount: 1 },
          },
          fields: 'gridProperties.frozenRowCount',
        },
      },
      // Style header row
      {
        repeatCell: {
          range: {
            sheetId,
            startRowIndex: 0,
            endRowIndex: 1,
            startColumnIndex: 0,
            endColumnIndex: VISIBLE_COLUMNS.length,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.12, green: 0.16, blue: 0.23 },
              textFormat: {
                foregroundColor: { red: 1, green: 1, blue: 1 },
                bold: true,
                fontSize: 10,
              },
              verticalAlignment: 'MIDDLE',
              wrapStrategy: 'CLIP',
            },
          },
          fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)',
        },
      },
      // Clip data cells so rows stay clean and compact
      {
        repeatCell: {
          range: {
            sheetId,
            startRowIndex: 1,
            startColumnIndex: 0,
            endColumnIndex: JOB_COLUMNS.length,
          },
          cell: {
            userEnteredFormat: {
              verticalAlignment: 'MIDDLE',
              wrapStrategy: 'CLIP',
            },
          },
          fields: 'userEnteredFormat(verticalAlignment,wrapStrategy)',
        },
      },
      // Set clean column widths for visible columns
      ...VISIBLE_COLUMN_WIDTHS.map((pixelSize, idx) => ({
        updateDimensionProperties: {
          range: {
            sheetId,
            dimension: 'COLUMNS',
            startIndex: idx,
            endIndex: idx + 1,
          },
          properties: { pixelSize },
          fields: 'pixelSize',
        },
      })),
      // Explicitly show the 12 essential visible columns (A:L)
      {
        updateDimensionProperties: {
          range: {
            sheetId,
            dimension: 'COLUMNS',
            startIndex: 0,
            endIndex: VISIBLE_COLUMNS.length,
          },
          properties: { hiddenByUser: false },
          fields: 'hiddenByUser',
        },
      },
      // Hide compact system columns (M:T) so only the 12 essential columns show
      {
        updateDimensionProperties: {
          range: {
            sheetId,
            dimension: 'COLUMNS',
            startIndex: VISIBLE_COLUMNS.length,
            endIndex: JOB_COLUMNS.length,
          },
          properties: { hiddenByUser: true },
          fields: 'hiddenByUser',
        },
      },
      // Eligibility color highlights
      colorRule('ELIGIBLE', { red: 0.86, green: 0.99, blue: 0.91 }, { red: 0.09, green: 0.4, blue: 0.2 }),
      colorRule('REVIEW', { red: 1, green: 0.95, blue: 0.78 }, { red: 0.57, green: 0.25, blue: 0.05 }),
      colorRule('REJECTED', { red: 0.99, green: 0.89, blue: 0.89 }, { red: 0.6, green: 0.11, blue: 0.11 }),
      colorRule('DUPLICATE', { red: 0.89, green: 0.91, blue: 0.94 }, { red: 0.28, green: 0.33, blue: 0.41 }),
      colorRule('EXPANDED', { red: 0.89, green: 0.91, blue: 0.94 }, { red: 0.28, green: 0.33, blue: 0.41 }),
      colorRule('INTERNAL_FAILURE', { red: 0.98, green: 0.8, blue: 0.8 }, { red: 0.5, green: 0.05, blue: 0.05 }),
    ];

    await withRetry(() =>
      this.sheets.spreadsheets.batchUpdate({
        spreadsheetId: this.spreadsheetId,
        requestBody: { requests },
      })
    );
  }

  async ensureDashboardFormulas() {
    const t = escapeSheetTitle(this.sheetName);
    const colId = columnIndexToLetter(JOB_COLUMNS.indexOf('job_id'));
    const colElig = columnIndexToLetter(JOB_COLUMNS.indexOf('eligibility'));
    const colEmail = columnIndexToLetter(JOB_COLUMNS.indexOf('email_status'));
    const colNotif = columnIndexToLetter(JOB_COLUMNS.indexOf('notification_status'));
    const colPhone = columnIndexToLetter(JOB_COLUMNS.indexOf('phone'));
    const colWeb = columnIndexToLetter(JOB_COLUMNS.indexOf('website'));

    const rows = [
      ['Metric', 'Count'],
      ['Total Rows', `=COUNTA(${t}!${colId}2:${colId})`],
      ['Pending', `=COUNTIF(${t}!${colElig}2:${colElig},"PENDING")`],
      ['Eligible', `=COUNTIF(${t}!${colElig}2:${colElig},"ELIGIBLE")`],
      ['Review', `=COUNTIF(${t}!${colElig}2:${colElig},"REVIEW")`],
      ['Rejected', `=COUNTIF(${t}!${colElig}2:${colElig},"REJECTED")`],
      ['Duplicate', `=COUNTIF(${t}!${colElig}2:${colElig},"DUPLICATE")`],
      ['Expanded Source Rows', `=COUNTIF(${t}!${colElig}2:${colElig},"EXPANDED")`],
      ['Emails Sent', `=COUNTIF(${t}!${colEmail}2:${colEmail},"SENT")`],
      ['Emails Dry-Run', `=COUNTIF(${t}!${colEmail}2:${colEmail},"DRY_RUN")`],
      ['Emails Failed', `=COUNTIF(${t}!${colEmail}2:${colEmail},"FAILED")`],
      ['Emails Unknown', `=COUNTIF(${t}!${colEmail}2:${colEmail},"UNKNOWN")`],
      ['Telegram Sent', `=COUNTIF(${t}!${colNotif}2:${colNotif},"SENT")`],
      ['Has Phone', `=COUNTIF(${t}!${colPhone}2:${colPhone},"<>")`],
      ['Has Website', `=COUNTIF(${t}!${colWeb}2:${colWeb},"<>")`],
    ];

    await withRetry(() =>
      this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `'Dashboard'!A1:B${rows.length}`,
        valueInputOption: 'USER_ENTERED',
        requestBody: { values: rows },
      })
    );
  }

  async listRecords() {
    const res = await withRetry(() =>
      this.sheets.spreadsheets.values.get({
        spreadsheetId: this.spreadsheetId,
        range: this.rangeAll,
        valueRenderOption: 'UNFORMATTED_VALUE',
      })
    );
    const values = res.data.values || [];
    if (values.length <= 1) return [];
    const records = [];
    for (let i = 1; i < values.length; i += 1) {
      const row = values[i];
      if (!row || row.every((c) => c === '' || c === null || c === undefined)) continue;
      records.push(rowToRecord(row, i + 1));
    }
    return records;
  }

  async appendRecords(records) {
    if (!records || records.length === 0) return [];
    const ts = nowIst(this.config?.tz);
    const prepared = records.map((rec) => ({
      ...rec,
      updated_at: rec.updated_at || ts,
    }));
    const values = prepared.map(recordToRow);

    await withRetry(() =>
      this.sheets.spreadsheets.values.append({
        spreadsheetId: this.spreadsheetId,
        range: `${escapeSheetTitle(this.sheetName)}!A:${LAST_COLUMN_LETTER}`,
        valueInputOption: 'RAW',
        insertDataOption: 'INSERT_ROWS',
        requestBody: { values },
      })
    );
    return prepared;
  }

  async updateRecordById(jobId, patch) {
    if (!jobId) throw new Error('jobId is required to update a record.');
    // Locate row dynamically by ID so row shifts never corrupt another record
    const res = await withRetry(() =>
      this.sheets.spreadsheets.values.get({
        spreadsheetId: this.spreadsheetId,
        range: this.rangeAll,
        valueRenderOption: 'UNFORMATTED_VALUE',
      })
    );
    const values = res.data.values || [];
    const idColIndex = JOB_COLUMNS.indexOf('job_id');
    let targetRowIndex = -1;
    for (let i = 1; i < values.length; i += 1) {
      if (String(values[i]?.[idColIndex] ?? '') === String(jobId)) {
        targetRowIndex = i;
        break;
      }
    }
    if (targetRowIndex === -1) {
      throw new Error(`Record not found in Google Sheets for job_id="${jobId}".`);
    }

    const existing = rowToRecord(values[targetRowIndex], targetRowIndex + 1);
    const merged = {
      ...existing,
      ...patch,
      job_id: existing.job_id,
      updated_at: patch.updated_at || nowIst(this.config?.tz),
    };
    const rowNumber = targetRowIndex + 1;
    const range = `${escapeSheetTitle(this.sheetName)}!A${rowNumber}:${LAST_COLUMN_LETTER}${rowNumber}`;

    await withRetry(() =>
      this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range,
        valueInputOption: 'RAW',
        requestBody: { values: [recordToRow(merged)] },
      })
    );

    merged._rowNumber = rowNumber;
    return merged;
  }

  async getRecordById(jobId) {
    const records = await this.listRecords();
    return records.find((r) => r.job_id === jobId) || null;
  }

  async ping() {
    await this.sheets.spreadsheets.get({
      spreadsheetId: this.spreadsheetId,
      fields: 'spreadsheetId',
    });
    return true;
  }
}

/**
 * In-memory mock implementation matching SheetsService for unit tests and MOCK_MODE=true.
 * Not persisted across process restarts — Google Sheets is the sole persistent store.
 */
export class InMemorySheetsService {
  constructor(initialRecords = []) {
    this.isMock = true;
    this.sheetName = 'Jobs';
    this.rows = initialRecords.map((rec) => this._normalize(rec));
    this.failWrites = false;
    this.failReads = false;
  }

  _normalize(rec) {
    const out = {};
    for (const col of JOB_COLUMNS) {
      const value = rec[col];
      if (value === null || value === undefined) out[col] = '';
      else if (Array.isArray(value)) out[col] = value.join(', ');
      else if (typeof value === 'boolean') out[col] = value ? 'true' : 'false';
      else out[col] = String(value);
    }
    return out;
  }

  async ensureInitialized() {
    return { sheetName: this.sheetName, headerCreated: false, mock: true };
  }

  async listRecords() {
    if (this.failReads) throw new Error('Simulated Sheets read failure');
    return this.rows.map((r, i) => ({ ...r, _rowNumber: i + 2 }));
  }

  async appendRecords(records) {
    if (this.failWrites) throw new Error('Simulated Sheets write failure');
    const ts = nowIst(this.config?.tz);
    const added = [];
    for (const rec of records) {
      const normalized = this._normalize({ ...rec, updated_at: rec.updated_at || ts });
      this.rows.push(normalized);
      added.push({ ...normalized, _rowNumber: this.rows.length + 1 });
    }
    return added;
  }

  async updateRecordById(jobId, patch) {
    if (this.failWrites) throw new Error('Simulated Sheets write failure');
    const idx = this.rows.findIndex((r) => r.job_id === String(jobId));
    if (idx === -1) {
      throw new Error(`Record not found for job_id="${jobId}"`);
    }
    const updated = this._normalize({
      ...this.rows[idx],
      ...patch,
      job_id: this.rows[idx].job_id,
      updated_at: patch.updated_at || nowIst(this.config?.tz),
    });
    this.rows[idx] = updated;
    return { ...updated, _rowNumber: idx + 2 };
  }

  async getRecordById(jobId) {
    const all = await this.listRecords();
    return all.find((r) => r.job_id === String(jobId)) || null;
  }

  async ping() {
    if (this.failReads) throw new Error('Simulated Sheets ping failure');
    return true;
  }
}
