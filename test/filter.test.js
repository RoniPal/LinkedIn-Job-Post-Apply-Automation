import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalizePostUrl,
  detectPortalName,
  extractPostedAtFromText,
  extractPostId,
  formatIst,
  getDateKeyInTz,
  parsePostedAt,
  parseTimestamp,
  validateSafeHttpUrl,
} from '../src/utils.js';
import { verifyContactsAgainstText } from '../src/services/gemini.js';
import { evaluateJobEligibility, buildVacancyKey } from '../src/filter.js';
import { ELIGIBILITY, JOB_COLUMNS, SheetsService, recordToRow } from '../src/services/sheets.js';
import { buildMimeMessage, renderEmailHtml, renderEmailTemplate, stripBoldMarkers } from '../src/services/gmail.js';
import { buildInlineKeyboard, formatTelegramJobMessage } from '../src/services/telegram.js';

const baseConfig = {
  maxPostAgeHours: 24,
  applicant: {
    name: 'Test Candidate',
    email: 'candidate@example.com',
    experienceYears: 1.5,
    skills: ['React Native', 'JavaScript', 'Redux'],
    location: 'Bengaluru',
    workAuth: 'India',
    portfolioUrl: 'https://portfolio.example.com',
    githubUrl: 'https://github.com/example',
    phone: '+91 9000000000',
  },
};

const freshIso = new Date('2026-12-30T08:00:00.000Z').toISOString();
const refNow = new Date('2026-12-30T10:00:00.000Z');

test('canonicalizePostUrl strips tracking query params and keeps identity', () => {
  const urlA = 'https://in.linkedin.com/posts/abc_reactnative-activity-7123456789012345678-XY?utm_source=share&utm_medium=member_desktop&rcm=ACoAAA';
  const urlB = 'https://www.linkedin.com/posts/abc_reactnative-activity-7123456789012345678-XY';
  assert.equal(canonicalizePostUrl(urlA), canonicalizePostUrl(urlB));
  assert.equal(extractPostId(urlA), extractPostId(urlB));
  assert.equal(extractPostId(urlA), 'li_activity_7123456789012345678');

  // Distinct posts submitted from the SAME LinkedIn search results URL must get DIFFERENT post IDs
  const searchUrl = 'https://www.linkedin.com/search/results/content/?keywords=react+native+hiring';
  const id1 = extractPostId(searchUrl, 'Hiring React Native Developer at AlphaCo');
  const id2 = extractPostId(searchUrl, 'Hiring Frontend Developer at BetaCo');
  assert.notEqual(id1, id2);
  assert.ok(id1.startsWith('txt_') && id2.startsWith('txt_'));
});

test('validateSafeHttpUrl rejects javascript:, data:, and URLs with embedded credentials', () => {
  assert.equal(validateSafeHttpUrl('javascript:alert(1)'), null);
  assert.equal(validateSafeHttpUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(validateSafeHttpUrl('https://user:pass@example.com/apply'), null);
  assert.equal(validateSafeHttpUrl('ftp://example.com/file'), null);
  assert.equal(validateSafeHttpUrl('https://careers.example.com/rn'), 'https://careers.example.com/rn');
});

test('parsePostedAt handles relative LinkedIn timestamps and missing values', () => {
  const rel = parsePostedAt('3h ago', refNow);
  assert.equal(rel.iso, '2026-12-30T07:00:00.000Z');
  assert.equal(rel.confidence, 'relative');

  const missing = parsePostedAt('', refNow);
  assert.equal(missing.iso, null);
  assert.equal(missing.confidence, 'missing');

  const bad = parsePostedAt('sometime last week maybe', refNow);
  assert.equal(bad.iso, null);
  assert.equal(bad.confidence, 'unparseable');

  const fromHeader = extractPostedAtFromText('Priya Sharma\nHR Recruiter\n2h • Edited\nWe are hiring React Native Developer!', refNow);
  assert.equal(fromHeader.iso, '2026-12-30T08:00:00.000Z');
  assert.equal(fromHeader.confidence, 'relative');

  const fromFollowInline = extractPostedAtFromText('Shivendra Singh · Follow Shivendra SinghFollow 5h · Building Solgram', refNow);
  assert.equal(fromFollowInline.iso, '2026-12-30T05:00:00.000Z');

  const fromFollowNoDot = extractPostedAtFromText('Freelanly · Follow FreelanlyFollow 4h React Native / Front-End Developer', refNow);
  assert.equal(fromFollowNoDot.iso, '2026-12-30T06:00:00.000Z');

  const noTime = extractPostedAtFromText('Hiring React Native Developer. Email hr@co.example', refNow);
  assert.equal(noTime.iso, null);
  assert.equal(noTime.confidence, 'missing');
});

test('formatIst and parseTimestamp round-trip Indian 12-hour timestamps accurately', () => {
  const formatted = formatIst('2026-12-30T12:37:00.000Z', 'Asia/Kolkata');
  assert.equal(formatted, '30 Dec 2026, 06:07 PM IST');

  const parsed = parseTimestamp(formatted);
  assert.ok(parsed instanceof Date);
  assert.equal(parsed.toISOString(), '2026-12-30T12:37:00.000Z');
  assert.equal(getDateKeyInTz(formatted, 'Asia/Kolkata'), '2026-12-30');

  // Also handles DD/MM/YYYY 12-hour format and ISO strings
  const slashParsed = parseTimestamp('30/12/2026, 06:07 PM');
  assert.equal(slashParsed.toISOString(), '2026-12-30T12:37:00.000Z');
  const midnight = formatIst('2026-12-30T18:35:00.000Z', 'Asia/Kolkata');
  assert.equal(midnight, '31 Dec 2026, 12:05 AM IST');
  assert.equal(parseTimestamp(midnight).toISOString(), '2026-12-30T18:35:00.000Z');
});

test('verifyContactsAgainstText blocks fabricated contacts and malicious URLs', () => {
  const rawText = 'Hiring React Native Developer (1-2 years). Apply at hr@realcompany.com.';
  const verified = verifyContactsAgainstText(
    {
      email: 'attacker@evil.com',
      phone: '+91 9876543210',
      website: 'javascript:alert(1)',
    },
    rawText
  );
  assert.equal(verified.email, null);
  assert.equal(verified.phone, null);
  assert.equal(verified.website, null);
  assert.equal(verified._fabricatedContact, true);
  assert.ok(verified._contactWarnings.length === 3);
});

test('eligibility accepts React Native 0-3 yrs when owner experience meets minimum', () => {
  const res = evaluateJobEligibility({
    job: {
      isHiring: true,
      companyName: 'Acme Mobile',
      jobTitle: 'React Native Developer',
      experienceText: '1-3 years',
      experienceMin: 1,
      experienceMax: 3,
      experienceOpenEnded: false,
      techStack: ['React Native', 'JavaScript'],
      location: 'Bengaluru',
      email: 'jobs@acme.example',
      phone: null,
      website: null,
      applicationInstructions: null,
      mandatoryRequirements: [],
    },
    posterName: 'Recruiter A',
    postId: 'li_activity_1',
    postedAtIso: freshIso,
    rawText: 'Hiring React Native Developer 1-3 years jobs@acme.example',
    config: baseConfig,
    existingRecords: [],
    referenceNow: refNow,
  });
  assert.equal(res.eligibility, ELIGIBILITY.ELIGIBLE);
  assert.equal(res.companyIsFallback, false);
  assert.equal(res.noEmailAllowed, false);
});

test('eligibility uses posterName as company fallback when companyName is missing', () => {
  const res = evaluateJobEligibility({
    job: {
      isHiring: true,
      companyName: null,
      jobTitle: 'React Native Developer',
      experienceText: '0-2 years',
      experienceMin: 0,
      experienceMax: 2,
      experienceOpenEnded: false,
      techStack: ['React Native'],
      email: 'hr@startup.example',
      mandatoryRequirements: [],
    },
    posterName: 'Priya Sharma',
    postId: 'li_activity_2',
    postedAtIso: freshIso,
    rawText: 'We are hiring React Native Developer 0-2 years hr@startup.example',
    config: baseConfig,
    existingRecords: [],
    referenceNow: refNow,
  });
  assert.equal(res.eligibility, ELIGIBILITY.ELIGIBLE);
  assert.equal(res.companyName, 'Priya Sharma');
  assert.equal(res.companyIsFallback, true);
});

test('manual-pick mode accepts any role, seniority, internship, experience, and missing/stale date', () => {
  const cases = [
    { jobTitle: 'Java Backend Developer', experienceMin: 1, experienceMax: 2 },
    { jobTitle: 'Application Support Engineer', experienceMin: 1, experienceMax: 2 },
    { jobTitle: 'React Native Intern', experienceMin: 0, experienceMax: 1 },
    { jobTitle: 'Senior React Native Developer', experienceMin: 5, experienceMax: 8 },
    { jobTitle: 'Full Stack Developer', experienceMin: null, experienceMax: null },
  ];

  for (const patch of cases) {
    const res = evaluateJobEligibility({
      job: {
        isHiring: true,
        companyName: 'PickCo',
        experienceOpenEnded: false,
        techStack: [],
        email: 'hr@pickco.example',
        ...patch,
      },
      postedAtIso: null, // missing posting time also accepted
      config: baseConfig,
      referenceNow: refNow,
    });
    assert.equal(res.eligibility, ELIGIBILITY.ELIGIBLE, `Expected ${patch.jobTitle} to be ELIGIBLE, got ${res.eligibility} (${res.reason})`);
  }

  // Fabricated contact safety guard still holds -> REVIEW
  const fabricated = evaluateJobEligibility({
    job: {
      isHiring: true,
      companyName: 'BadCo',
      jobTitle: 'React Native Developer',
      _fabricatedContact: true,
      _contactWarnings: ['Extracted email not found in post text'],
    },
    postedAtIso: null,
    config: baseConfig,
    referenceNow: refNow,
  });
  assert.equal(fabricated.eligibility, ELIGIBILITY.REVIEW);
});

test('portal-only instruction sets noEmailAllowed=true', () => {
  const res = evaluateJobEligibility({
    job: {
      isHiring: true,
      companyName: 'PortalCo',
      jobTitle: 'React Native Developer',
      experienceMin: 0,
      experienceMax: 2,
      experienceOpenEnded: false,
      techStack: ['React Native'],
      email: 'hr@portalco.example',
      website: 'https://portalco.example/careers',
      applicationInstructions: 'Apply only via portal. No email applications.',
    },
    postedAtIso: freshIso,
    rawText: 'Apply only via portal. No email applications.',
    config: baseConfig,
    referenceNow: refNow,
  });
  assert.equal(res.eligibility, ELIGIBILITY.ELIGIBLE);
  assert.equal(res.noEmailAllowed, true);
});

test('distinct roles from same recruiter email produce different vacancy keys and are not deduped', () => {
  const jobJunior = {
    isHiring: true,
    companyName: 'AgencyX',
    jobTitle: 'Associate React Native Developer',
    experienceMin: 0,
    experienceMax: 1,
    experienceOpenEnded: false,
    location: 'Remote',
    email: 'recruiter@agencyx.example',
    techStack: ['React Native'],
  };
  const jobDev = {
    isHiring: true,
    companyName: 'AgencyX',
    jobTitle: 'React Native Developer',
    experienceMin: 1,
    experienceMax: 2,
    experienceOpenEnded: false,
    location: 'Remote',
    email: 'recruiter@agencyx.example',
    techStack: ['React Native'],
  };

  const keyJunior = buildVacancyKey(jobJunior, 'AgencyX');
  const keyDev = buildVacancyKey(jobDev, 'AgencyX');
  assert.notEqual(keyJunior, keyDev);

  const evalDev = evaluateJobEligibility({
    job: jobDev,
    postedAtIso: freshIso,
    config: baseConfig,
    existingRecords: [
      {
        job_id: 'job_existing_junior',
        email: 'recruiter@agencyx.example',
        job_title: 'Associate React Native Developer',
        company_name: 'AgencyX',
        vacancy_key: keyJunior,
        eligibility: ELIGIBILITY.ELIGIBLE,
      },
    ],
    referenceNow: refNow,
  });
  assert.equal(evalDev.eligibility, ELIGIBILITY.ELIGIBLE);
});

test('MIME builder attaches PDF, supports UTF-8 subject, and blocks CR/LF injection', () => {
  const pdfBuffer = Buffer.from('%PDF-1.4 dummy resume content');
  const { mime, rawBase64Url } = buildMimeMessage({
    fromEmail: 'me@example.com',
    fromName: 'Test Candidate',
    toEmail: 'hr@company.example',
    subject: 'Application for React Native Developer — Test Candidate',
    body: 'Hello team,\nPlease find my CV attached.',
    rfcMessageId: '<attempt-123@example.com>',
    pdfBuffer,
    pdfFilename: 'resume.pdf',
  });
  assert.ok(mime.includes('Content-Type: application/pdf; name="resume.pdf"'));
  assert.ok(mime.includes('Message-ID: <attempt-123@example.com>'));
  assert.ok(rawBase64Url.length > 50);
  assert.ok(!rawBase64Url.includes('+'));
  assert.ok(!rawBase64Url.includes('/'));

  assert.throws(() =>
    buildMimeMessage({
      fromEmail: 'me@example.com',
      toEmail: 'hr@company.example',
      subject: 'Bad\r\nBcc: evil@attacker.com',
      body: 'test',
      rfcMessageId: '<1@example.com>',
      pdfBuffer,
    })
  );
});

test('email template omits missing optional fields cleanly and hides fallback company name', () => {
  const tpl = `Subject: Application for {{jobTitle}} — {{applicantName}}

Hi {{recruiterOrHiringTeam}},

I'm interested in the {{jobTitle}} opportunity{{companyPhrase}}. I have experience with {{verifiedRelevantSkills}}.

{{optionalPortfolioLine}}
{{optionalGitHubLine}}

Regards,
{{applicantName}}
{{optionalPhoneLine}}`;

  const rendered = renderEmailTemplate(tpl, {
    job: { job_title: 'React Native Developer', company_name: 'Priya Sharma' },
    applicant: { name: 'Roni', skills: ['React Native', 'JavaScript'] },
    companyIsFallback: true,
  });
  assert.ok(!rendered.body.includes('Priya Sharma'));
  assert.ok(!rendered.body.includes('Portfolio:'));
  assert.ok(!rendered.body.includes('GitHub:'));
  assert.ok(!rendered.body.includes('Phone:'));

  const customTpl = `Subject: Application for {{jobTitle}} — {{applicantName}}

I have {{experienceDuration}} of experience.
{{optionalPortfolioLine}}
{{optionalEmailLine}}`;
  const customRendered = renderEmailTemplate(customTpl, {
    job: { job_title: 'Frontend Developer' },
    applicant: {
      name: 'Test Candidate',
      email: 'candidate@example.com',
      experienceYears: 1.5,
      portfolioUrl: 'https://portfolio.example.com/',
    },
  });
  assert.equal(customRendered.subject, 'Application for Frontend Developer — Test Candidate');
  assert.ok(customRendered.body.includes('1.5 years of experience.'));
  assert.ok(customRendered.body.includes('Portfolio: https://portfolio.example.com/'));
  assert.ok(customRendered.body.includes('Email: candidate@example.com'));

  // {{highlightLine}} collapses cleanly when unset, and **bold** renders as <strong> in HTML
  const hlTpl = 'Start. {{highlightLine}} **Bold line** <script>alert(1)</script> End.';
  const hlEmpty = renderEmailTemplate(hlTpl, {
    job: { job_title: 'React Native Developer' },
    applicant: { name: 'Candidate' },
  });
  assert.ok(!hlEmpty.body.includes('{{highlightLine}}'));
  assert.ok(!hlEmpty.body.includes('  '));
  const html = renderEmailHtml(hlEmpty.body);
  assert.ok(html.includes('<strong>Bold line</strong>'));
  assert.ok(!html.includes('<script>'));
  assert.equal(stripBoldMarkers('**Bold line**'), 'Bold line');

  // Portal detection and dynamic company/portal sentence
  assert.equal(detectPortalName('https://www.linkedin.com/search/results/content/?keywords=rn'), 'LinkedIn');
  assert.equal(detectPortalName('https://www.naukri.com/job-listings-123'), 'Naukri');
  assert.equal(detectPortalName('https://wellfound.com/jobs/999'), 'Wellfound');
  assert.equal(detectPortalName('https://jobs.acme.io/role'), 'jobs.acme.io');
  assert.equal(detectPortalName(''), '');

  const portalTpl = 'I came across the {{jobTitle}} position{{companyPhrase}}{{portalPhrase}} and would like to apply.';
  const withBoth = renderEmailTemplate(portalTpl, {
    job: { job_title: 'React Native Developer', company_name: 'Acme', portal_name: 'Naukri' },
    applicant: { name: 'Candidate' },
  });
  assert.equal(
    withBoth.body.trim(),
    'I came across the React Native Developer position at Acme on Naukri and would like to apply.'
  );
  const noCompany = renderEmailTemplate(portalTpl, {
    job: { job_title: 'React Native Developer', company_name: '', portal_name: 'Wellfound' },
    applicant: { name: 'Candidate' },
  });
  assert.equal(
    noCompany.body.trim(),
    'I came across the React Native Developer position on Wellfound and would like to apply.'
  );
  const neither = renderEmailTemplate(portalTpl, {
    job: { job_title: 'React Native Developer', company_name: '', portal_name: '' },
    applicant: { name: 'Candidate' },
  });
  assert.equal(
    neither.body.trim(),
    'I came across the React Native Developer position and would like to apply.'
  );
});

test('Telegram formatting includes safe buttons only and preserves spreadsheet formula strings inertly', () => {
  const msg = formatTelegramJobMessage({
    job_title: 'React Native Developer',
    company_name: 'ExampleCo',
    experience_text: '0-2 years',
    email: 'hr@example.com',
    email_status: 'SENT',
    phone: '+91 9876543210',
    website: 'https://example.com/jobs',
    post_url: 'https://www.linkedin.com/posts/123',
  });
  assert.ok(msg.includes('Phone: +91 9876543210'));
  assert.ok(msg.includes('Email status: SENT'));

  const kb = buildInlineKeyboard({
    website: 'javascript:alert(1)',
    post_url: 'https://www.linkedin.com/posts/123',
  });
  assert.equal(kb.inline_keyboard[0].length, 1);
  assert.equal(kb.inline_keyboard[0][0].text, 'View LinkedIn post');

  const row = recordToRow({ job_id: 'j1', raw_text: '=HYPERLINK("http://evil.com","click")', phone: '+91 9876543210' });
  assert.equal(row.length, JOB_COLUMNS.length);
  assert.equal(row[JOB_COLUMNS.indexOf('raw_text')], '=HYPERLINK("http://evil.com","click")');
  assert.equal(row[JOB_COLUMNS.indexOf('phone')], '+91 9876543210');
});

test('SheetsService initializes headers with RAW mode, refuses mismatched header, and updates by job_id', async () => {
  const store = [];
  const calls = [];
  const mockSheetsClient = {
    spreadsheets: {
      get: async () => ({ data: { sheets: [{ properties: { sheetId: 0, title: 'Jobs' } }] } }),
      batchUpdate: async (req) => {
        calls.push({ op: 'batchUpdate', req });
        return { data: {} };
      },
      values: {
        get: async ({ range }) => {
          if (range.endsWith('!A1:U1')) {
            return { data: { values: store.length > 0 ? [store[0]] : [] } };
          }
          return { data: { values: store.map((r) => [...r]) } };
        },
        update: async (req) => {
          calls.push({ op: 'update', req });
          const rowMatch = req.range.match(/!A(\d+):/);
          const rowIdx = Number(rowMatch[1]) - 1;
          store[rowIdx] = [...req.requestBody.values[0]];
          return { data: {} };
        },
        append: async (req) => {
          calls.push({ op: 'append', req });
          for (const r of req.requestBody.values) {
            store.push([...r]);
          }
          return { data: {} };
        },
      },
    },
  };

  const svc = new SheetsService(
    { googleSpreadsheetId: 'sheet-id-123', googleSheetsTab: 'Jobs' },
    { sheetsClient: mockSheetsClient }
  );

  const initRes = await svc.ensureInitialized();
  assert.equal(initRes.headerCreated, true);
  assert.equal(calls.find((c) => c.op === 'update').req.valueInputOption, 'RAW');
  assert.ok(calls.some((c) => c.op === 'batchUpdate'), 'Expected formatJobsSheet batchUpdate');
  assert.deepEqual(store[0], JOB_COLUMNS);

  await svc.appendRecords([
    {
      job_id: 'job_abc',
      raw_text: '=1+1',
      phone: '+91 9876543210',
      eligibility: ELIGIBILITY.PENDING,
    },
  ]);
  assert.equal(calls.find((c) => c.op === 'append').req.valueInputOption, 'RAW');

  await svc.updateRecordById('job_abc', { eligibility: ELIGIBILITY.ELIGIBLE });
  const records = await svc.listRecords();
  assert.equal(records.length, 1);
  assert.equal(records[0].eligibility, ELIGIBILITY.ELIGIBLE);
  assert.equal(records[0].phone, '+91 9876543210');

  // Mismatched header must refuse to overwrite
  store[0] = ['wrong_header'];
  await assert.rejects(() => svc.ensureInitialized(), /does not match expected schema/i);
});
