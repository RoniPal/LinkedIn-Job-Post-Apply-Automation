const DEFAULT_SERVER_URL = 'http://127.0.0.1:4000';
const MENU_ID = 'send-to-hiring-tracker';
const MAX_ACTIVITY_ITEMS = 10;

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

function detectPortalName(rawUrl) {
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
    if (host === domain || host.endsWith(`.${domain}`)) return label;
  }
  return host;
}

function normalizeServerUrl(url) {
  const trimmed = (url || DEFAULT_SERVER_URL).trim().replace(/\/+$/, '');
  const parsed = new URL(trimmed);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error('Server URL must point to 127.0.0.1 or localhost.');
  }
  return parsed.origin;
}

function nowLabel() {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date()).toUpperCase();
}

async function setActivityState(status, message, snippet = '') {
  await chrome.storage.local.set({
    activityState: { status, message, snippet, time: nowLabel() },
  });
}

async function appendActivityItems(newEntries) {
  if (!Array.isArray(newEntries) || newEntries.length === 0) return;
  const data = await chrome.storage.local.get('activityLog');
  const existing = Array.isArray(data.activityLog) ? data.activityLog : [];
  const merged = [...newEntries, ...existing].slice(0, MAX_ACTIVITY_ITEMS);
  await chrome.storage.local.set({ activityLog: merged });
}

let badgeTimer = null;
function flashBadge(text, color, title, durationMs = 5000) {
  if (badgeTimer) clearTimeout(badgeTimer);
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
  chrome.action.setTitle({ title });
  if (durationMs > 0) {
    badgeTimer = setTimeout(() => {
      chrome.action.setBadgeText({ text: '' });
      chrome.action.setTitle({ title: 'Submit Hiring Post' });
    }, durationMs);
  }
}

function registerContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: 'Send to Hiring Tracker',
      contexts: ['selection'],
    });
  });
}

chrome.runtime.onInstalled.addListener(registerContextMenu);
chrome.runtime.onStartup.addListener(registerContextMenu);

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID) return;

  const rawText = (info.selectionText || '').trim();
  const snippet = rawText.replace(/\s+/g, ' ').slice(0, 90);
  if (!rawText) {
    flashBadge('ERR', '#dc2626', 'No text selected.');
    await setActivityState('ERROR', 'No text was selected.');
    return;
  }

  const settings = await chrome.storage.local.get([
    'serverUrl',
    'apiToken',
    'autoProcessOnContextMenu',
  ]);
  const apiToken = (settings.apiToken || '').trim();
  const autoProcess = settings.autoProcessOnContextMenu !== false;

  if (!apiToken) {
    flashBadge('KEY', '#dc2626', 'Open popup and save LOCAL_API_TOKEN first.');
    await setActivityState('ERROR', 'Missing LOCAL_API_TOKEN. Open Settings and save it first.');
    return;
  }

  let base;
  try {
    base = normalizeServerUrl(settings.serverUrl);
  } catch (err) {
    flashBadge('ERR', '#dc2626', err.message);
    await setActivityState('ERROR', err.message);
    return;
  }

  const rawPageUrl = info.pageUrl || tab?.url || '';
  const portalName = detectPortalName(rawPageUrl);
  // Don't attach generic LinkedIn search/feed URLs as a post permalink
  let postUrl = rawPageUrl;
  try {
    const u = new URL(rawPageUrl);
    if (u.hostname.includes('linkedin.com') && (u.pathname.startsWith('/search/') || u.pathname === '/feed' || u.pathname === '/feed/')) {
      postUrl = '';
    }
  } catch {
    postUrl = '';
  }
  flashBadge('...', '#0a66c2', 'Saving selected post to Google Sheets...', 0);
  await setActivityState('SAVING', `Saving post${portalName ? ` from ${portalName}` : ''} to Google Sheets...`, snippet);

  try {
    const res = await fetch(`${base}/api/posts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiToken}`,
      },
      body: JSON.stringify({
        posts: [{ postUrl, portalName, author: '', postedAt: '', rawText }],
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data.error || `Submit failed (HTTP ${res.status})`;
      flashBadge('ERR', '#dc2626', msg);
      await setActivityState('ERROR', msg, snippet);
      await appendActivityItems([
        {
          time: nowLabel(),
          source: 'Right-click',
          eligibility: 'ERROR',
          jobTitle: snippet || 'Selected post',
          companyName: '',
          reason: msg,
          emailStatus: '',
          notificationStatus: '',
        },
      ]);
      return;
    }

    if (data.duplicates > 0 && data.accepted === 0) {
      flashBadge('DUP', '#0284c7', 'Duplicate post — already in Google Sheets.');
      await setActivityState('DUPLICATE', 'Duplicate post — already tracked in Google Sheets.', snippet);
      await appendActivityItems([
        {
          time: nowLabel(),
          source: 'Right-click',
          eligibility: 'DUPLICATE',
          jobTitle: snippet || 'Selected post',
          companyName: '',
          reason: 'This post URL/content is already in your Sheet.',
          emailStatus: '',
          notificationStatus: '',
        },
      ]);
      return;
    }

    if (data.accepted === 0) {
      flashBadge('REJ', '#d97706', `Not accepted (rejected: ${data.rejected || 0}).`);
      await setActivityState('ERROR', `Not accepted (rejected: ${data.rejected || 0}).`, snippet);
      return;
    }

    if (!autoProcess) {
      flashBadge('OK', '#16a34a', 'Saved to Google Sheets (pending processing).');
      await setActivityState('DONE', 'Saved to Google Sheets. Click "Process Pending" when ready.', snippet);
      await appendActivityItems([
        {
          time: nowLabel(),
          source: 'Right-click',
          eligibility: 'PENDING',
          jobTitle: snippet || 'Selected post',
          companyName: '',
          reason: 'Saved to Sheet (auto-process is off).',
          emailStatus: 'NOT_PROCESSED',
          notificationStatus: '',
        },
      ]);
      return;
    }

    flashBadge('RUN', '#0a66c2', 'Saved! Running Gemini extraction & filter...', 0);
    await setActivityState('PROCESSING', 'Running Gemini extraction, filters & actions...', snippet);

    let lastPolledMsg = '';
    const pollTimer = setInterval(async () => {
      try {
        const stRes = await fetch(`${base}/api/status`);
        if (!stRes.ok) return;
        const st = await stRes.json();
        if (st.liveMessage && st.liveMessage !== lastPolledMsg) {
          lastPolledMsg = st.liveMessage;
          if (st.fallbackActive) {
            const match = st.liveMessage.match(/model\s+(\d+)\/\d+/i);
            flashBadge(match ? `M${match[1]}` : 'TRY', '#d97706', st.liveMessage, 0);
            await setActivityState('RETRYING', st.liveMessage, snippet);
          } else {
            await setActivityState('PROCESSING', st.liveMessage, snippet);
          }
        }
      } catch {
        // ignore transient poll error
      }
    }, 650);

    let runRes;
    try {
      runRes = await fetch(`${base}/api/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiToken}` },
      });
    } finally {
      clearInterval(pollTimer);
    }

    if (runRes.status === 409) {
      flashBadge('OK', '#16a34a', 'Saved! Another processing run is already active.');
      await setActivityState('DONE', 'Saved! Another run is already processing right now.', snippet);
      return;
    }

    const runData = await runRes.json().catch(() => ({}));
    if (!runRes.ok) {
      const msg = runData.error || `HTTP ${runRes.status}`;
      flashBadge('SAV', '#d97706', `Saved, but processing failed: ${msg}`);
      await setActivityState('ERROR', `Saved to Sheet, but processing failed: ${msg}`, snippet);
      return;
    }

    const entries = (Array.isArray(runData.items) ? runData.items : []).map((item) => ({
      time: nowLabel(),
      source: item.portalName || portalName || 'Right-click',
      portalName: item.portalName || portalName || '',
      eligibility: item.eligibility,
      jobTitle: item.jobTitle || '(Role not extracted)',
      companyName: item.companyName || '',
      experienceText: item.experienceText || '',
      reason: item.reason || item.lastError || '',
      email: item.email || '',
      phone: item.phone || '',
      website: item.website || '',
      emailStatus: item.emailStatus || '',
      notificationStatus: item.notificationStatus || '',
    }));

    if (entries.length > 0) {
      await appendActivityItems(entries);
    }

    const modeNote = runData.dryRun ? ' (DRY-RUN)' : '';
    const fbCount = Array.isArray(runData.fallbackEvents) ? runData.fallbackEvents.length : 0;
    const fbNote = fbCount > 0 ? ` · used fallback model` : '';
    if (runData.internalFailures > 0) {
      const failText = `Internal failure — all AI models failed (${runData.internalFailures}).`;
      flashBadge('ERR', '#991b1b', failText, 9000);
      await setActivityState('ERROR', failText, snippet);
      return;
    }
    const summaryText = `Done${modeNote}${fbNote} — Eligible: ${runData.eligible || 0}, Review: ${runData.review || 0}, Rejected: ${runData.rejected || 0}`;
    flashBadge('OK', '#16a34a', summaryText, 8000);
    await setActivityState('DONE', summaryText, snippet);
  } catch (err) {
    const msg = `Local server unreachable: ${err.message}`;
    flashBadge('OFF', '#dc2626', msg);
    await setActivityState('ERROR', msg, snippet);
  }
});
