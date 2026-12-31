import crypto from 'node:crypto';
import { ELIGIBILITY, EMAIL_STATUS, NOTIFICATION_STATUS } from './services/sheets.js';
import { verifyContactsAgainstText } from './services/gemini.js';
import { buildRfcMessageId, verifyResumeReadable } from './services/gmail.js';
import { buildChildJobId, evaluateJobEligibility, evaluatePostRecency } from './filter.js';
import { formatDailyReportMessage } from './services/telegram.js';
import {
  canonicalizePostUrl,
  detectPortalName,
  extractPostedAtFromText,
  extractPostId,
  formatIst,
  getDateKeyInTz,
  isRetryableError,
  isValidEmail,
  nowIst,
  parsePostedAt,
  truncate,
} from './utils.js';

function isTimeoutOrNetworkUncertainty(err) {
  const msg = String(err?.message || err).toLowerCase();
  const code = String(err?.code || '').toUpperCase();
  return (
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    code === 'UND_ERR_BODY_TIMEOUT' ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('socket hang up') ||
    msg.includes('network')
  );
}

function shouldNotifyForRecord(rec) {
  const hasPhone = Boolean(rec.phone);
  const hasWebsite = Boolean(rec.website);
  const hasEmail = Boolean(rec.email);
  const hasUrl = Boolean(rec.post_url);
  return hasPhone || hasWebsite || (!hasEmail && !hasPhone && !hasWebsite && !hasUrl);
}

export class AutomationEngine {
  constructor({ config, sheets, gemini, gmail, telegram, logger = console }) {
    this.config = config;
    this.sheets = sheets;
    this.gemini = gemini;
    this.gmail = gmail;
    this.telegram = telegram;
    this.logger = logger;

    this.processing = false;
    this.liveMessage = '';
    this.activeModel = '';
    this.fallbackActive = false;
    this.lastRun = null;
    this.lastDailyReportDate = null;
    this.timer = null;
  }

  getStatus() {
    return {
      ok: true,
      systemEnabled: this.config.systemEnabled,
      dryRun: this.config.dryRun,
      autoEmailEnabled: this.config.autoEmailEnabled,
      mockMode: this.config.mockMode,
      sheetsConfigured: Boolean(this.sheets),
      geminiConfigured: Boolean(this.gemini),
      geminiModels: this.gemini?.models || this.config.geminiModels || [],
      gmailConfigured: Boolean(this.gmail),
      telegramConfigured: Boolean(this.telegram),
      processing: this.processing,
      liveMessage: this.liveMessage,
      activeModel: this.activeModel,
      fallbackActive: this.fallbackActive,
      lastRun: this.lastRun,
      lastDailyReportDate: this.lastDailyReportDate,
      tz: this.config.tz,
      maxDailyApplications: this.config.maxDailyApplications,
      processIntervalMinutes: this.config.processIntervalMinutes,
    };
  }

  startScheduler() {
    if (this.timer) return;
    const intervalMs = Math.max(60_000, this.config.processIntervalMinutes * 60_000);
    this.timer = setInterval(() => {
      if (!this.config.systemEnabled) return;
      if (this.processing) return;
      this.runPending({ trigger: 'scheduler' }).catch((err) => {
        this.logger.error('[scheduler] run error:', err.message);
      });
    }, intervalMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stopScheduler() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async ingestPosts(posts = []) {
    if (!this.sheets) {
      const err = new Error('Google Sheets is not configured. Configure credentials or set MOCK_MODE=true for local mock testing.');
      err.status = 503;
      throw err;
    }

    const existing = await this.sheets.listRecords();
    const existingPostIds = new Set(existing.map((r) => r.post_id).filter(Boolean));
    const existingJobIds = new Set(existing.map((r) => r.job_id).filter(Boolean));

    const toAppend = [];
    const results = [];
    let accepted = 0;
    let duplicates = 0;
    let rejected = 0;
    const now = new Date();
    const discoveredAt = formatIst(now, this.config.tz);

    for (const rawPost of posts) {
      const rawText = String(rawPost?.rawText || '').trim();
      const author = String(rawPost?.author || '').trim();
      const rawUrl = String(rawPost?.postUrl || '').trim();
      const canonicalUrl = rawUrl ? canonicalizePostUrl(rawUrl) : null;

      if (!rawText) {
        rejected += 1;
        results.push({ status: 'rejected', reason: 'Empty post text' });
        continue;
      }

      if (rawUrl && !canonicalUrl) {
        rejected += 1;
        results.push({ status: 'rejected', reason: 'Invalid or unsafe post URL (must be http/https without credentials)' });
        continue;
      }

      const postId = extractPostId(canonicalUrl || '', rawText, author);
      if (existingPostIds.has(postId)) {
        duplicates += 1;
        results.push({ status: 'duplicate', postId });
        continue;
      }

      let parsedPosted = parsePostedAt(rawPost?.postedAt, now);
      if (parsedPosted.confidence === 'missing') {
        parsedPosted = extractPostedAtFromText(rawText, now);
      }
      const jobId = buildChildJobId(postId, 0);
      if (existingJobIds.has(jobId)) {
        duplicates += 1;
        results.push({ status: 'duplicate', postId, jobId });
        continue;
      }

      existingPostIds.add(postId);
      existingJobIds.add(jobId);

      const portalName =
        String(rawPost?.portalName || '').trim().slice(0, 100) ||
        detectPortalName(canonicalUrl || rawUrl);

      const record = {
        portal_name: portalName,
        job_id: jobId,
        post_id: postId,
        post_url: canonicalUrl || '',
        raw_text: rawText,
        posted_at: parsedPosted.iso ? formatIst(parsedPosted.iso, this.config.tz) : '',
        discovered_at: discoveredAt,
        poster_name: author,
        company_name: '',
        company_is_fallback: '',
        job_title: '',
        experience_text: '',
        experience_min: '',
        experience_max: '',
        tech_stack: '',
        location: '',
        work_mode: '',
        email: '',
        phone: '',
        website: '',
        eligibility: ELIGIBILITY.PENDING,
        eligibility_reason:
          parsedPosted.confidence === 'missing'
            ? 'Pending analysis (posting time missing)'
            : parsedPosted.confidence === 'unparseable'
              ? `Pending analysis (unparseable posting time: ${rawPost.postedAt})`
              : 'Pending analysis',
        vacancy_key: '',
        email_status: EMAIL_STATUS.NOT_PROCESSED,
        email_attempt_id: '',
        gmail_message_id: '',
        gmail_thread_id: '',
        applied_at: '',
        notification_status: NOTIFICATION_STATUS.NOT_REQUIRED,
        telegram_message_id: '',
        phone_contact_status: '',
        website_application_status: '',
        last_error: '',
        updated_at: discoveredAt,
      };

      toAppend.push(record);
      accepted += 1;
      results.push({ status: 'accepted', postId, jobId, postedAt: record.posted_at || null });
    }

    if (toAppend.length > 0) {
      await this.sheets.appendRecords(toAppend);
    }

    return { accepted, duplicates, rejected, results };
  }

  _countSentToday(records, now = new Date()) {
    const todayKey = getDateKeyInTz(now, this.config.tz);
    return records.filter((r) => {
      if (r.email_status !== EMAIL_STATUS.SENT) return false;
      const appliedAt = r.applied_at || r.updated_at;
      if (!appliedAt) return false;
      return getDateKeyInTz(appliedAt, this.config.tz) === todayKey;
    }).length;
  }

  async runPending({ trigger = 'manual', referenceNow = new Date() } = {}) {
    if (this.processing) {
      return { busy: true, message: 'Processing run already in progress.' };
    }
    if (!this.sheets) {
      return {
        busy: false,
        ok: false,
        error: 'Google Sheets is not configured. Fail-closed: no processing or sends performed.',
      };
    }

    this.processing = true;
    const startedAt = nowIst(this.config.tz);
    const summary = {
      trigger,
      startedAt,
      finishedAt: null,
      systemEnabled: this.config.systemEnabled,
      dryRun: this.config.dryRun,
      extracted: 0,
      eligible: 0,
      review: 0,
      rejected: 0,
      duplicates: 0,
      emailsSent: 0,
      emailsDryRun: 0,
      emailsFailed: 0,
      emailsUnknownReconciled: 0,
      emailsSkipped: 0,
      notificationsSent: 0,
      notificationsDryRun: 0,
      notificationsFailed: 0,
      internalFailures: 0,
      fallbackEvents: [],
      items: [],
      errors: [],
    };
    const touchedIds = new Set();
    this.liveMessage = 'Starting processing run...';
    this.fallbackActive = false;

    try {
      // Fail closed if Sheets cannot be read
      let records = await this.sheets.listRecords();

      // Step 1: Extract & evaluate any PENDING records
      const pendingRecords = records.filter((r) => !r.eligibility || r.eligibility === ELIGIBILITY.PENDING);
      for (const rec of pendingRecords) {
        if (!this.config.systemEnabled) break;
        try {
          touchedIds.add(rec.job_id);
          await this._extractAndEvaluateRecord(rec, records, summary, referenceNow);
          records = await this.sheets.listRecords();
        } catch (err) {
          summary.errors.push(`extract(${rec.job_id}): ${err.message}`);
          this.logger.error(`[extract] ${rec.job_id}:`, err.message);
          const allFailed = Boolean(err?.allModelsFailed || err?.code === 'INTERNAL_FAILURE');
          const keepPending = !allFailed && isRetryableError(err);
          if (allFailed) {
            summary.internalFailures += 1;
            this.liveMessage = 'Internal failure: all AI models failed.';
          }
          try {
            await this.sheets.updateRecordById(rec.job_id, {
              eligibility: allFailed
                ? ELIGIBILITY.INTERNAL_FAILURE
                : keepPending
                  ? ELIGIBILITY.PENDING
                  : ELIGIBILITY.REVIEW,
              eligibility_reason: allFailed
                ? truncate(err.message, 280)
                : keepPending
                  ? `Temporary extraction failure; will retry automatically: ${truncate(err.message, 160)}`
                  : `Extraction failed; manual review required: ${truncate(err.message, 180)}`,
              last_error: truncate(err.message, 300),
            });
          } catch (sheetErr) {
            summary.errors.push(`sheets-update(${rec.job_id}): ${sheetErr.message}`);
            throw sheetErr; // fail closed
          }
          records = await this.sheets.listRecords();
        }
      }

      // Step 2: Reconcile any SENDING / UNKNOWN email records before considering sends
      const uncertainEmails = records.filter(
        (r) =>
          r.email_status === EMAIL_STATUS.SENDING ||
          r.email_status === EMAIL_STATUS.UNKNOWN
      );
      for (const rec of uncertainEmails) {
        if (!rec.email_attempt_id || !this.gmail) continue;
        try {
          const rfcMessageId = buildRfcMessageId(rec.email_attempt_id, this.config.applicant.email);
          const found = await this.gmail.reconcileSentMessage(rfcMessageId, {
            toEmail: rec.email,
            attemptId: rec.email_attempt_id,
          });
          if (found.found) {
            await this.sheets.updateRecordById(rec.job_id, {
              email_status: EMAIL_STATUS.SENT,
              gmail_message_id: found.messageId,
              gmail_thread_id: found.threadId,
              applied_at: rec.applied_at || nowIst(this.config.tz),
              last_error: '',
            });
            summary.emailsUnknownReconciled += 1;
          } else {
            await this.sheets.updateRecordById(rec.job_id, {
              email_status: EMAIL_STATUS.UNKNOWN,
              last_error: 'Uncertain send not confirmed in Gmail Sent yet; manual review required (no auto-resend).',
            });
          }
        } catch (err) {
          summary.errors.push(`reconcile(${rec.job_id}): ${err.message}`);
          this.logger.error(`[reconcile] ${rec.job_id}:`, err.message);
        }
      }

      // Refresh records from Sheets before sending any emails
      records = await this.sheets.listRecords();
      let sentToday = this._countSentToday(records, referenceNow);

      // Step 3: Process ELIGIBLE records for Email and independent Telegram Notification
      const eligibleRecords = records.filter((r) => r.eligibility === ELIGIBILITY.ELIGIBLE);
      for (const rec of eligibleRecords) {
        if (!this.config.systemEnabled) {
          summary.errors.push('System disabled mid-run (SYSTEM_ENABLED=false); stopping remaining actions.');
          break;
        }

        // Re-check post recency right before sending (stale at send time => REVIEW)
        const needsEmailCheck =
          !rec.email_status ||
          rec.email_status === EMAIL_STATUS.NOT_PROCESSED ||
          rec.email_status === EMAIL_STATUS.READY ||
          rec.email_status === EMAIL_STATUS.FAILED;

        const needsNotifyCheck =
          shouldNotifyForRecord(rec) &&
          (rec.notification_status === NOTIFICATION_STATUS.PENDING ||
            rec.notification_status === NOTIFICATION_STATUS.NOT_REQUIRED ||
            !rec.notification_status ||
            rec.notification_status === NOTIFICATION_STATUS.FAILED);

        if (!needsEmailCheck && !needsNotifyCheck) continue;

        touchedIds.add(rec.job_id);
        let currentRec = { ...rec };

        if (needsEmailCheck) {
          currentRec = await this._processEmailForRecord(currentRec, {
            sentToday,
            onSent: () => {
              sentToday += 1;
            },
            summary,
          });
        }

        // Independent Telegram notification — runs even when email is absent/failed,
        // and when no email, phone, website, or URL is available at all.
        if (shouldNotifyForRecord(currentRec)) {
          currentRec = await this._processNotificationForRecord(currentRec, summary);
        }
      }

      // Optional daily summary report
      if (this.config.dailyReportEnabled) {
        await this._maybeSendDailyReport(referenceNow);
      }

      // Attach compact per-post outcome list for extension UI visibility
      if (touchedIds.size > 0) {
        const finalRecords = await this.sheets.listRecords();
        summary.items = finalRecords
          .filter((r) => touchedIds.has(r.job_id) || (r.post_id && finalRecords.some((x) => touchedIds.has(x.job_id) && x.post_id === r.post_id && r.eligibility !== ELIGIBILITY.EXPANDED)))
          .filter((r) => r.eligibility !== ELIGIBILITY.EXPANDED)
          .slice(-20)
          .map((r) => ({
            jobId: r.job_id,
            portalName: r.portal_name || '',
            jobTitle: r.job_title || '(Role not extracted)',
            companyName: r.company_name || '',
            experienceText: r.experience_text || '',
            eligibility: r.eligibility,
            reason: r.eligibility_reason || '',
            email: r.email || '',
            phone: r.phone || '',
            website: r.website || '',
            emailStatus: r.email_status || '',
            notificationStatus: r.notification_status || '',
            lastError: r.last_error || '',
          }));
      }

      summary.finishedAt = nowIst(this.config.tz);
      this.lastRun = summary;
      return summary;
    } catch (err) {
      summary.errors.push(err.message);
      summary.finishedAt = nowIst(this.config.tz);
      this.lastRun = summary;
      return { ...summary, ok: false, error: err.message };
    } finally {
      this.processing = false;
      this.activeModel = '';
      this.fallbackActive = false;
      this.liveMessage = '';
    }
  }

  async _extractAndEvaluateRecord(rec, existingRecords, summary, referenceNow) {
    if (!this.gemini) {
      throw new Error('Gemini service is not configured (set GEMINI_API_KEY and GEMINI_MODEL, or MOCK_MODE=true).');
    }

    const extracted = await this.gemini.extractJobs({
      rawText: rec.raw_text,
      posterName: rec.poster_name,
      onModelAttempt: ({ index, total, model, isFallback, previousModel }) => {
        this.activeModel = model;
        this.fallbackActive = isFallback;
        if (isFallback) {
          const msg = `Model ${previousModel} failed — retrying with model ${index}/${total} (${model})...`;
          this.liveMessage = msg;
          summary.fallbackEvents.push({
            jobId: rec.job_id,
            attempt: index,
            total,
            fromModel: previousModel,
            model,
            message: msg,
          });
          this.logger.warn(`[gemini-fallback] ${rec.job_id}: ${msg}`);
        } else {
          this.liveMessage = `Extracting with model ${index}/${total} (${model})...`;
        }
      },
    });
    if (extracted._usedFallback) {
      this.logger.log(`[gemini-fallback] ${rec.job_id}: succeeded with fallback model "${extracted._modelUsed}".`);
    }
    summary.extracted += 1;

    const jobs = extracted.jobs || [];
    if (jobs.length === 0) {
      await this.sheets.updateRecordById(rec.job_id, {
        eligibility: ELIGIBILITY.REJECTED,
        eligibility_reason: 'No hiring vacancy extracted from post.',
        email_status: EMAIL_STATUS.NOT_AVAILABLE,
        notification_status: NOTIFICATION_STATUS.NOT_REQUIRED,
      });
      summary.rejected += 1;
      return;
    }

    if (jobs.length === 1) {
      const verifiedJob = verifyContactsAgainstText(jobs[0], rec.raw_text);
      const patch = this._buildEvaluatedPatch({
        job: verifiedJob,
        sourceRec: rec,
        existingRecords,
        currentJobId: rec.job_id,
        referenceNow,
      });
      await this.sheets.updateRecordById(rec.job_id, patch);
      this._incrementEligibilitySummary(summary, patch.eligibility);
      return;
    }

    // Multiple vacancies in one post -> create deterministic child rows and mark source EXPANDED
    const existingIds = new Set(existingRecords.map((r) => r.job_id));
    const childRows = [];
    const workingPeers = [...existingRecords.filter((r) => r.job_id !== rec.job_id)];

    for (let i = 0; i < jobs.length; i += 1) {
      const verifiedJob = verifyContactsAgainstText(jobs[i], rec.raw_text);
      const childJobId = buildChildJobId(rec.post_id, i + 1);
      if (existingIds.has(childJobId)) continue;

      const evalPatch = this._buildEvaluatedPatch({
        job: verifiedJob,
        sourceRec: rec,
        existingRecords: workingPeers,
        currentJobId: childJobId,
        referenceNow,
      });

      const childRecord = {
        ...rec,
        job_id: childJobId,
        ...evalPatch,
        email_attempt_id: '',
        gmail_message_id: '',
        gmail_thread_id: '',
        applied_at: '',
        telegram_message_id: '',
        last_error: '',
        updated_at: nowIst(this.config.tz),
      };

      childRows.push(childRecord);
      workingPeers.push(childRecord);
      existingIds.add(childJobId);
      this._incrementEligibilitySummary(summary, evalPatch.eligibility);
    }

    if (childRows.length > 0) {
      await this.sheets.appendRecords(childRows);
    }

    await this.sheets.updateRecordById(rec.job_id, {
      eligibility: ELIGIBILITY.EXPANDED,
      eligibility_reason: `Expanded into ${jobs.length} distinct vacancy rows.`,
      email_status: EMAIL_STATUS.SKIPPED,
      notification_status: NOTIFICATION_STATUS.NOT_REQUIRED,
    });
  }

  _buildEvaluatedPatch({ job, sourceRec, existingRecords, currentJobId, referenceNow }) {
    const decision = evaluateJobEligibility({
      job,
      posterName: sourceRec.poster_name,
      postId: sourceRec.post_id,
      postedAtIso: sourceRec.posted_at || null,
      rawText: sourceRec.raw_text,
      config: this.config,
      existingRecords,
      currentJobId,
      referenceNow,
    });

    const hasPhone = Boolean(job.phone);
    const hasWebsite = Boolean(job.website);
    const hasEmail = Boolean(job.email);

    let emailStatus = EMAIL_STATUS.NOT_PROCESSED;
    if (decision.eligibility === ELIGIBILITY.ELIGIBLE) {
      if (!hasEmail) emailStatus = EMAIL_STATUS.NOT_AVAILABLE;
      else if (decision.noEmailAllowed) emailStatus = EMAIL_STATUS.SKIPPED;
      else emailStatus = EMAIL_STATUS.READY;
    } else if (
      decision.eligibility === ELIGIBILITY.REJECTED ||
      decision.eligibility === ELIGIBILITY.DUPLICATE
    ) {
      emailStatus = hasEmail ? EMAIL_STATUS.SKIPPED : EMAIL_STATUS.NOT_AVAILABLE;
    } else {
      emailStatus = EMAIL_STATUS.NOT_PROCESSED;
    }

    const notificationStatus =
      decision.eligibility === ELIGIBILITY.ELIGIBLE &&
      shouldNotifyForRecord({
        email: job.email,
        phone: job.phone,
        website: job.website,
        post_url: sourceRec.post_url,
      })
        ? NOTIFICATION_STATUS.PENDING
        : NOTIFICATION_STATUS.NOT_REQUIRED;

    return {
      company_name: decision.companyName,
      company_is_fallback: decision.companyIsFallback ? 'true' : 'false',
      job_title: job.jobTitle || '',
      experience_text: job.experienceText || '',
      experience_min: job.experienceMin !== null && job.experienceMin !== undefined ? String(job.experienceMin) : '',
      experience_max: job.experienceMax !== null && job.experienceMax !== undefined ? String(job.experienceMax) : '',
      tech_stack: Array.isArray(job.techStack) ? job.techStack.join(', ') : '',
      location: job.location || '',
      work_mode: job.workMode || '',
      email: job.email || '',
      phone: job.phone || '',
      website: job.website || '',
      description: String(sourceRec.raw_text || '').trim(),
      eligibility: decision.eligibility,
      eligibility_reason: decision.reason,
      vacancy_key: decision.vacancyKey,
      email_status: emailStatus,
      notification_status: notificationStatus,
      phone_contact_status: hasPhone ? 'NOT_CONTACTED' : '',
      website_application_status: hasWebsite ? 'NOT_APPLIED' : '',
    };
  }

  _incrementEligibilitySummary(summary, eligibility) {
    if (eligibility === ELIGIBILITY.ELIGIBLE) summary.eligible += 1;
    else if (eligibility === ELIGIBILITY.REVIEW) summary.review += 1;
    else if (eligibility === ELIGIBILITY.REJECTED) summary.rejected += 1;
    else if (eligibility === ELIGIBILITY.DUPLICATE) summary.duplicates += 1;
  }

  async _processEmailForRecord(rec, { sentToday, onSent, summary }) {
    // Already handled terminal/uncertain states
    if (
      rec.email_status === EMAIL_STATUS.SENT ||
      rec.email_status === EMAIL_STATUS.DRY_RUN ||
      rec.email_status === EMAIL_STATUS.UNKNOWN ||
      rec.email_status === EMAIL_STATUS.SENDING ||
      rec.email_status === EMAIL_STATUS.SKIPPED ||
      rec.email_status === EMAIL_STATUS.NOT_AVAILABLE
    ) {
      return rec;
    }

    if (!rec.email) {
      return this.sheets.updateRecordById(rec.job_id, {
        email_status: EMAIL_STATUS.NOT_AVAILABLE,
      });
    }

    if (!isValidEmail(rec.email)) {
      summary.emailsSkipped += 1;
      return this.sheets.updateRecordById(rec.job_id, {
        email_status: EMAIL_STATUS.SKIPPED,
        last_error: 'Invalid recipient email syntax.',
      });
    }

    // Re-check portal-only instruction as defense in depth
    if (String(rec.eligibility_reason || '').toLowerCase().includes('no-email instruction')) {
      summary.emailsSkipped += 1;
      return this.sheets.updateRecordById(rec.job_id, {
        email_status: EMAIL_STATUS.SKIPPED,
      });
    }

    // Daily cap check (IST)
    if (sentToday >= this.config.maxDailyApplications) {
      summary.emailsSkipped += 1;
      return this.sheets.updateRecordById(rec.job_id, {
        email_status: EMAIL_STATUS.READY,
        last_error: `Daily application limit (${this.config.maxDailyApplications}) reached for today (${this.config.tz}).`,
      });
    }

    // Dry-run ALWAYS overrides AUTO_EMAIL_ENABLED
    if (this.config.dryRun) {
      const attemptId = rec.email_attempt_id || crypto.randomUUID();
      if (this.gmail) {
        try {
          const preview = await this.gmail.prepareApplication({ job: rec, attemptId });
          this.logger.log(
            `[DRY_RUN Email Preview] To: ${rec.email} | Subject: ${preview.subject}\n${preview.body}`
          );
        } catch (err) {
          this.logger.warn('[DRY_RUN Email Preview] template error:', err.message);
        }
      }
      summary.emailsDryRun += 1;
      return this.sheets.updateRecordById(rec.job_id, {
        email_status: EMAIL_STATUS.DRY_RUN,
        email_attempt_id: attemptId,
        last_error: '',
      });
    }

    if (!this.config.autoEmailEnabled) {
      summary.emailsSkipped += 1;
      return this.sheets.updateRecordById(rec.job_id, {
        email_status: EMAIL_STATUS.READY,
        last_error: 'AUTO_EMAIL_ENABLED=false; live sending disabled.',
      });
    }

    if (!this.gmail) {
      summary.emailsFailed += 1;
      return this.sheets.updateRecordById(rec.job_id, {
        email_status: EMAIL_STATUS.FAILED,
        last_error: 'Gmail service is not configured.',
      });
    }

    // Verify CV readability before marking SENDING
    const resumeCheck = await verifyResumeReadable(this.config.resumePath);
    if (!resumeCheck.ok) {
      summary.emailsFailed += 1;
      return this.sheets.updateRecordById(rec.job_id, {
        email_status: EMAIL_STATUS.FAILED,
        last_error: resumeCheck.error,
      });
    }

    const attemptId = crypto.randomUUID();
    let prepared;
    try {
      prepared = await this.gmail.prepareApplication({ job: rec, attemptId });
    } catch (err) {
      summary.emailsFailed += 1;
      return this.sheets.updateRecordById(rec.job_id, {
        email_status: EMAIL_STATUS.FAILED,
        last_error: truncate(err.message, 300),
      });
    }

    // Persist SENDING before calling Gmail; if Sheets write fails, fail closed (never send!)
    await this.sheets.updateRecordById(rec.job_id, {
      email_status: EMAIL_STATUS.SENDING,
      email_attempt_id: attemptId,
      last_error: '',
    });

    try {
      const sendRes = await this.gmail.sendApplication({
        toEmail: rec.email,
        subject: prepared.subject,
        body: prepared.body,
        rfcMessageId: prepared.rfcMessageId,
        attemptId,
        pdfBuffer: resumeCheck.buffer,
        pdfFilename: resumeCheck.filename,
      });

      onSent();
      summary.emailsSent += 1;

      try {
        return await this.sheets.updateRecordById(rec.job_id, {
          email_status: EMAIL_STATUS.SENT,
          gmail_message_id: sendRes.messageId || '',
          gmail_thread_id: sendRes.threadId || '',
          applied_at: nowIst(this.config.tz),
          last_error: '',
        });
      } catch (postWriteErr) {
        // Gmail succeeded, but Sheets write failed — do NOT lose awareness or re-send
        this.logger.error(`[critical] Gmail sent for ${rec.job_id} (${prepared.rfcMessageId}) but Sheets update failed:`, postWriteErr.message);
        summary.errors.push(`post-send-sheets-failure(${rec.job_id}): ${postWriteErr.message}`);
        return {
          ...rec,
          email_status: EMAIL_STATUS.SENT,
          email_attempt_id: attemptId,
          gmail_message_id: sendRes.messageId || '',
          gmail_thread_id: sendRes.threadId || '',
        };
      }
    } catch (sendErr) {
      const uncertain = isTimeoutOrNetworkUncertainty(sendErr);
      if (uncertain) {
        // Try immediate reconciliation once before marking UNKNOWN
        try {
          const check = await this.gmail.reconcileSentMessage(prepared.rfcMessageId, {
            toEmail: rec.email,
            attemptId,
          });
          if (check.found) {
            onSent();
            summary.emailsSent += 1;
            summary.emailsUnknownReconciled += 1;
            return this.sheets.updateRecordById(rec.job_id, {
              email_status: EMAIL_STATUS.SENT,
              gmail_message_id: check.messageId,
              gmail_thread_id: check.threadId,
              applied_at: nowIst(this.config.tz),
              last_error: '',
            });
          }
        } catch {
          // ignore reconciliation error; keep UNKNOWN
        }
        summary.emailsFailed += 1;
        return this.sheets.updateRecordById(rec.job_id, {
          email_status: EMAIL_STATUS.UNKNOWN,
          last_error: `Uncertain Gmail error (${truncate(sendErr.message, 220)}); manual reconciliation required.`,
        });
      }

      summary.emailsFailed += 1;
      return this.sheets.updateRecordById(rec.job_id, {
        email_status: EMAIL_STATUS.FAILED,
        last_error: truncate(sendErr.message, 300),
      });
    }
  }

  async _processNotificationForRecord(rec, summary) {
    if (
      rec.notification_status === NOTIFICATION_STATUS.SENT ||
      rec.notification_status === NOTIFICATION_STATUS.UNKNOWN
    ) {
      return rec;
    }
    if (!shouldNotifyForRecord(rec)) {
      return rec;
    }
    if (!this.telegram) {
      return this.sheets.updateRecordById(rec.job_id, {
        notification_status: NOTIFICATION_STATUS.FAILED,
        last_error: rec.last_error
          ? `${rec.last_error} | Telegram not configured`
          : 'Telegram not configured',
      });
    }

    try {
      const tgRes = await this.telegram.sendJobNotification(rec, { dryRun: this.config.dryRun });
      if (tgRes.dryRun) {
        summary.notificationsDryRun += 1;
      } else {
        summary.notificationsSent += 1;
      }
      return this.sheets.updateRecordById(rec.job_id, {
        notification_status: NOTIFICATION_STATUS.SENT,
        telegram_message_id: tgRes.messageId || '',
      });
    } catch (err) {
      const uncertain = isTimeoutOrNetworkUncertainty(err);
      summary.notificationsFailed += 1;
      return this.sheets.updateRecordById(rec.job_id, {
        notification_status: uncertain ? NOTIFICATION_STATUS.UNKNOWN : NOTIFICATION_STATUS.FAILED,
        last_error: rec.last_error
          ? `${rec.last_error} | Telegram: ${truncate(err.message, 150)}`
          : `Telegram: ${truncate(err.message, 200)}`,
      });
    }
  }

  async _maybeSendDailyReport(referenceNow = new Date()) {
    const todayKey = getDateKeyInTz(referenceNow, this.config.tz);
    if (!todayKey || this.lastDailyReportDate === todayKey) return;
    if (!this.telegram) return;

    const records = await this.sheets.listRecords();
    const todayRecords = records.filter(
      (r) => r.discovered_at && getDateKeyInTz(r.discovered_at, this.config.tz) === todayKey
    );

    const reportStats = {
      discovered: todayRecords.filter((r) => r.eligibility !== ELIGIBILITY.EXPANDED).length,
      eligible: todayRecords.filter((r) => r.eligibility === ELIGIBILITY.ELIGIBLE).length,
      sent: todayRecords.filter((r) => r.email_status === EMAIL_STATUS.SENT).length,
      dryRun: todayRecords.filter((r) => r.email_status === EMAIL_STATUS.DRY_RUN).length,
      review: todayRecords.filter((r) => r.eligibility === ELIGIBILITY.REVIEW).length,
      failed: todayRecords.filter((r) => r.email_status === EMAIL_STATUS.FAILED).length,
      unknown: todayRecords.filter((r) => r.email_status === EMAIL_STATUS.UNKNOWN).length,
      additionalContacts: todayRecords.filter((r) => r.phone || r.website).length,
    };

    const text = formatDailyReportMessage(reportStats, todayKey);
    await this.telegram.sendMessage({ text });
    this.lastDailyReportDate = todayKey;
  }
}
