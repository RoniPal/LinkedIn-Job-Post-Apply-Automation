import { validateSafeHttpUrl } from '../utils.js';

export function formatTelegramJobMessage(record) {
  const title = record.job_title || 'React Native Role';
  const company = record.company_name
    ? record.company_is_fallback === 'true'
      ? `${record.company_name} (poster)`
      : record.company_name
    : 'Unknown company';

  const lines = [`${title} | ${company}`];

  if (record.experience_text) {
    lines.push(`Experience: ${record.experience_text}`);
  }
  if (record.location || record.work_mode) {
    lines.push(`Location: ${[record.location, record.work_mode].filter(Boolean).join(' / ')}`);
  }
  if (record.email) {
    lines.push(`Email: ${record.email}`);
  }
  lines.push(`Email status: ${record.email_status || 'NOT_PROCESSED'}`);
  if (record.phone) {
    lines.push(`Phone: ${record.phone}`);
  }
  if (record.website) {
    const safeWeb = validateSafeHttpUrl(record.website);
    if (safeWeb) lines.push(`Website: ${safeWeb}`);
  }
  if (record.post_url) {
    const safePost = validateSafeHttpUrl(record.post_url);
    if (safePost) {
      const label = safePost.includes('linkedin.com') || safePost.includes('lnkd.in')
        ? 'LinkedIn'
        : record.portal_name
          ? `Source (${record.portal_name})`
          : 'Post';
      lines.push(`${label}: ${safePost}`);
    }
  }
  const hasDirectContact = Boolean(record.phone || record.website);
  if (hasDirectContact) {
    lines.push('Additional contact methods available — manual action only.');
  } else if (!record.email) {
    lines.push(
      record.post_url
        ? 'No email, phone, or website found — open the link to apply manually.'
        : 'No email, phone, website, or URL found — manual follow-up needed.'
    );
  }

  return lines.join('\n');
}

export function buildInlineKeyboard(record) {
  const buttons = [];
  const safeWebsite = validateSafeHttpUrl(record.website);
  const safeLinkedIn = validateSafeHttpUrl(record.post_url);

  if (safeWebsite) {
    buttons.push({ text: 'Visit website', url: safeWebsite });
  }
  if (safeLinkedIn) {
    const isLinkedIn = safeLinkedIn.includes('linkedin.com') || safeLinkedIn.includes('lnkd.in');
    buttons.push({
      text: isLinkedIn ? 'View LinkedIn post' : 'View job post',
      url: safeLinkedIn,
    });
  }

  if (buttons.length === 0) return undefined;
  return { inline_keyboard: [buttons] };
}

export function formatDailyReportMessage(summary, dateKey) {
  return [
    `Daily Job Automation Report (${dateKey} IST)`,
    `Discovered: ${summary.discovered}`,
    `Eligible: ${summary.eligible}`,
    `Emails sent: ${summary.sent}`,
    `Emails dry-run: ${summary.dryRun}`,
    `Needs review: ${summary.review}`,
    `Failed / Unknown: ${summary.failed + summary.unknown}`,
    `Additional contacts (phone/website): ${summary.additionalContacts}`,
  ].join('\n');
}

export class TelegramService {
  constructor(config, { fetchFn = globalThis.fetch, mock = false } = {}) {
    this.config = config;
    this.botToken = config.telegramBotToken;
    this.chatId = config.telegramChatId;
    this.fetch = fetchFn;
    this.isMock = Boolean(mock || config.mockMode);
  }

  async sendMessage({ text, replyMarkup = undefined }) {
    if (this.isMock || !this.botToken || !this.chatId) {
      return {
        messageId: `mock_tg_${Date.now()}`,
        preview: text,
        replyMarkup,
        mock: true,
      };
    }

    const url = `https://api.telegram.org/bot${this.botToken}/sendMessage`;
    const payload = {
      chat_id: this.chatId,
      text,
      disable_web_page_preview: true,
    };
    if (replyMarkup) {
      payload.reply_markup = replyMarkup;
    }

    const doPost = async () => {
      try {
        return await this.fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } catch (err) {
        const causeCode = err?.cause?.code || '';
        const causeMsg = err?.cause?.message || '';
        const detail = [causeCode, causeMsg].filter(Boolean).join(': ');
        const wrapped = new Error(detail ? `${err.message} (${detail})` : err.message);
        wrapped.cause = err?.cause;
        wrapped.code = causeCode || err?.code;
        throw wrapped;
      }
    };

    // Retry only definite pre-connect network blips (safe: request never reached Telegram)
    let res;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        res = await doPost();
        break;
      } catch (err) {
        const code = String(err.code || '').toUpperCase();
        const safeToRetry = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code);
        if (!safeToRetry || attempt === 1) throw err;
        await new Promise((r) => setTimeout(r, 500));
      }
    }

    const bodyText = await res.text();
    let json = null;
    try {
      json = JSON.parse(bodyText);
    } catch {
      // keep json null
    }

    if (!res.ok || !json?.ok) {
      const desc = json?.description || `HTTP ${res.status}`;
      const err = new Error(`Telegram send failed: ${desc}`);
      err.status = res.status;
      throw err;
    }

    return {
      messageId: String(json.result?.message_id || ''),
    };
  }

  async sendJobNotification(record, { dryRun = false } = {}) {
    const text = formatTelegramJobMessage(record);
    const replyMarkup = buildInlineKeyboard(record);

    if (dryRun || this.isMock) {
      console.log('[DRY_RUN Telegram Preview]\n' + text);
      return {
        messageId: `dryrun_tg_${Date.now()}`,
        dryRun: true,
        preview: text,
        replyMarkup,
      };
    }

    return this.sendMessage({ text, replyMarkup });
  }
}
