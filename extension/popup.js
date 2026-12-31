const DEFAULT_SERVER_URL = 'http://127.0.0.1:4000';
const DEFAULT_KEYWORD = 'react native hiring';
const DRAFT_KEY = 'postDraft';
const MAX_ACTIVITY_ITEMS = 10;

const els = {
  serverBadge: document.getElementById('serverBadge'),
  openSearchBtn: document.getElementById('openSearchBtn'),
  checkStatusBtn: document.getElementById('checkStatusBtn'),
  liveBanner: document.getElementById('liveBanner'),
  liveBannerText: document.getElementById('liveBannerText'),
  activityList: document.getElementById('activityList'),
  clearLogBtn: document.getElementById('clearLogBtn'),
  settingsBox: document.getElementById('settingsBox'),
  serverUrl: document.getElementById('serverUrl'),
  apiToken: document.getElementById('apiToken'),
  searchKeyword: document.getElementById('searchKeyword'),
  autoProcessOnContextMenu: document.getElementById('autoProcessOnContextMenu'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
  postForm: document.getElementById('postForm'),
  postUrl: document.getElementById('postUrl'),
  author: document.getElementById('author'),
  postedAt: document.getElementById('postedAt'),
  rawText: document.getElementById('rawText'),
  submitBtn: document.getElementById('submitBtn'),
  runBtn: document.getElementById('runBtn'),
  clearBtn: document.getElementById('clearBtn'),
  batchBox: document.getElementById('batchBox'),
  batchInput: document.getElementById('batchInput'),
  submitBatchBtn: document.getElementById('submitBatchBtn'),
  feedback: document.getElementById('feedback'),
};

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

function showFeedback(message, kind = 'info') {
  els.feedback.textContent = message;
  els.feedback.className = `feedback ${kind}`;
}

function normalizeServerUrl(url) {
  const trimmed = (url || DEFAULT_SERVER_URL).trim().replace(/\/+$/, '');
  const parsed = new URL(trimmed);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error('Server URL must point to 127.0.0.1 or localhost.');
  }
  return parsed.origin;
}

function buildLinkedInSearchUrl(keyword) {
  const params = new URLSearchParams({
    keywords: keyword || DEFAULT_KEYWORD,
    datePosted: '"past-24h"',
    sortBy: '"date_posted"',
  });
  return `https://www.linkedin.com/search/results/content/?${params.toString()}`;
}

function readDraftFromUi() {
  return {
    postUrl: els.postUrl.value,
    author: els.author.value,
    postedAt: els.postedAt.value,
    rawText: els.rawText.value,
    batchInput: els.batchInput.value,
    batchOpen: els.batchBox.open,
  };
}

let draftTimer = null;
function saveDraft() {
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    chrome.storage.local.set({ [DRAFT_KEY]: readDraftFromUi() });
  }, 80);
}

function saveDraftNow() {
  if (draftTimer) {
    clearTimeout(draftTimer);
    draftTimer = null;
  }
  return chrome.storage.local.set({ [DRAFT_KEY]: readDraftFromUi() });
}

async function restoreDraft() {
  const data = await chrome.storage.local.get(DRAFT_KEY);
  const draft = data[DRAFT_KEY];
  if (!draft || typeof draft !== 'object') return;
  if (typeof draft.postUrl === 'string') els.postUrl.value = draft.postUrl;
  if (typeof draft.author === 'string') els.author.value = draft.author;
  if (typeof draft.postedAt === 'string') els.postedAt.value = draft.postedAt;
  if (typeof draft.rawText === 'string') els.rawText.value = draft.rawText;
  if (typeof draft.batchInput === 'string') els.batchInput.value = draft.batchInput;
  if (draft.batchOpen) els.batchBox.open = true;
}

function clearPostFields() {
  els.postUrl.value = '';
  els.author.value = '';
  els.postedAt.value = '';
  els.rawText.value = '';
  saveDraftNow();
}

function renderActivityBanner(state) {
  if (!state || !state.message) {
    els.liveBanner.className = 'live-banner state-idle';
    els.liveBannerText.textContent = 'Ready. Highlight a post → right-click → Send to Hiring Tracker.';
    return;
  }
  const key = String(state.status || 'IDLE').toLowerCase();
  els.liveBanner.className = `live-banner state-${key}`;
  els.liveBannerText.textContent = state.time ? `${state.message} (${state.time})` : state.message;
}

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function renderActivityList(log) {
  els.activityList.textContent = '';
  const items = Array.isArray(log) ? log : [];
  if (items.length === 0) {
    els.activityList.appendChild(
      makeEl('div', 'activity-empty', 'No processed posts yet. Outcomes will appear here.')
    );
    return;
  }

  for (const item of items) {
    const card = makeEl('div', 'act-item');

    const top = makeEl('div', 'act-top');
    const title = makeEl('span', 'act-title', item.jobTitle || '(Role not extracted)');
    const status = item.eligibility || 'REVIEW';
    const pill = makeEl('span', `pill pill-${status}`, status);
    top.appendChild(title);
    top.appendChild(pill);
    card.appendChild(top);

    const metaParts = [item.portalName, item.companyName, item.experienceText, item.time].filter(Boolean);
    if (metaParts.length > 0) {
      card.appendChild(makeEl('div', 'act-meta', metaParts.join(' · ')));
    }

    if (item.reason) {
      card.appendChild(makeEl('div', 'act-reason', item.reason));
    }

    const chips = makeEl('div', 'act-chips');
    if (item.emailStatus && item.emailStatus !== 'NOT_PROCESSED') {
      const cls =
        item.emailStatus === 'SENT' || item.emailStatus === 'DRY_RUN'
          ? 'mini-chip mini-chip-ok'
          : 'mini-chip';
      chips.appendChild(makeEl('span', cls, `Email: ${item.emailStatus}`));
    }
    if (item.notificationStatus && item.notificationStatus !== 'NOT_REQUIRED') {
      const cls = item.notificationStatus === 'SENT' ? 'mini-chip mini-chip-ok' : 'mini-chip';
      chips.appendChild(makeEl('span', cls, `TG: ${item.notificationStatus}`));
    }
    if (item.phone) chips.appendChild(makeEl('span', 'mini-chip', 'Has phone'));
    if (item.website) chips.appendChild(makeEl('span', 'mini-chip', 'Has site'));
    if (chips.childNodes.length > 0) {
      card.appendChild(chips);
    }

    els.activityList.appendChild(card);
  }
}

async function loadActivityIntoUi() {
  const data = await chrome.storage.local.get(['activityState', 'activityLog']);
  renderActivityBanner(data.activityState);
  renderActivityList(data.activityLog);
}

async function appendActivityItems(newEntries, bannerState = null) {
  const data = await chrome.storage.local.get('activityLog');
  const existing = Array.isArray(data.activityLog) ? data.activityLog : [];
  const patch = { activityLog: [...newEntries, ...existing].slice(0, MAX_ACTIVITY_ITEMS) };
  if (bannerState) patch.activityState = bannerState;
  await chrome.storage.local.set(patch);
}

async function getSettings() {
  const data = await chrome.storage.local.get([
    'serverUrl',
    'apiToken',
    'searchKeyword',
    'autoProcessOnContextMenu',
  ]);
  return {
    serverUrl: data.serverUrl || DEFAULT_SERVER_URL,
    apiToken: data.apiToken || '',
    searchKeyword: data.searchKeyword || DEFAULT_KEYWORD,
    autoProcessOnContextMenu: data.autoProcessOnContextMenu !== false,
  };
}

async function loadSettingsIntoUi() {
  const s = await getSettings();
  els.serverUrl.value = s.serverUrl;
  els.apiToken.value = s.apiToken;
  els.searchKeyword.value = s.searchKeyword;
  els.autoProcessOnContextMenu.checked = s.autoProcessOnContextMenu;
  if (!s.apiToken) {
    els.settingsBox.open = true;
  }
}

async function saveSettings() {
  try {
    const serverUrl = normalizeServerUrl(els.serverUrl.value);
    const apiToken = els.apiToken.value.trim();
    const searchKeyword = els.searchKeyword.value.trim() || DEFAULT_KEYWORD;
    const autoProcessOnContextMenu = els.autoProcessOnContextMenu.checked;
    await chrome.storage.local.set({
      serverUrl,
      apiToken,
      searchKeyword,
      autoProcessOnContextMenu,
    });
    showFeedback('Settings saved locally.', 'ok');
    await checkStatus();
  } catch (err) {
    showFeedback(err.message, 'err');
  }
}

async function checkStatus() {
  try {
    const s = await getSettings();
    const base = normalizeServerUrl(s.serverUrl);
    const res = await fetch(`${base}/api/status`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data.systemEnabled) {
      els.serverBadge.textContent = 'Disabled';
      els.serverBadge.className = 'badge badge-off';
    } else if (data.dryRun) {
      els.serverBadge.textContent = data.mockMode ? 'Mock / Dry-Run' : 'Dry-Run';
      els.serverBadge.className = 'badge badge-dry';
    } else {
      els.serverBadge.textContent = data.effectiveEmailMode === 'LIVE' ? 'Live' : 'Auto Off';
      els.serverBadge.className =
        data.effectiveEmailMode === 'LIVE' ? 'badge badge-live' : 'badge badge-dry';
    }
    return data;
  } catch {
    els.serverBadge.textContent = 'Offline';
    els.serverBadge.className = 'badge badge-muted';
    return null;
  }
}

async function submitPosts(posts) {
  const s = await getSettings();
  if (!s.apiToken) {
    els.settingsBox.open = true;
    showFeedback('Please configure your LOCAL_API_TOKEN in Local Server Settings.', 'err');
    return;
  }

  let base;
  try {
    base = normalizeServerUrl(s.serverUrl);
  } catch (err) {
    showFeedback(err.message, 'err');
    return;
  }

  await chrome.storage.local.set({
    activityState: { status: 'SAVING', message: 'Saving post(s) to Google Sheets...', time: nowLabel() },
  });

  const res = await fetch(`${base}/api/posts`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${s.apiToken}`,
    },
    body: JSON.stringify({ posts }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error || `Submit failed (HTTP ${res.status})`;
    showFeedback(msg, 'err');
    await chrome.storage.local.set({
      activityState: { status: 'ERROR', message: msg, time: nowLabel() },
    });
    return;
  }

  const msg = `Accepted: ${data.accepted} · Duplicates: ${data.duplicates} · Rejected: ${data.rejected}`;
  showFeedback(msg, data.accepted > 0 ? 'ok' : 'info');
  await chrome.storage.local.set({
    activityState: {
      status: data.accepted > 0 ? 'DONE' : 'DUPLICATE',
      message: msg,
      time: nowLabel(),
    },
  });
  return data;
}

async function triggerRun() {
  const s = await getSettings();
  if (!s.apiToken) {
    els.settingsBox.open = true;
    showFeedback('Please configure your LOCAL_API_TOKEN first.', 'err');
    return;
  }
  els.runBtn.disabled = true;
  await chrome.storage.local.set({
    activityState: { status: 'PROCESSING', message: 'Running Gemini extraction & filter...', time: nowLabel() },
  });
  try {
    const base = normalizeServerUrl(s.serverUrl);
    let lastPolledMsg = '';
    const pollTimer = setInterval(async () => {
      try {
        const stRes = await fetch(`${base}/api/status`);
        if (!stRes.ok) return;
        const st = await stRes.json();
        if (st.liveMessage && st.liveMessage !== lastPolledMsg) {
          lastPolledMsg = st.liveMessage;
          await chrome.storage.local.set({
            activityState: {
              status: st.fallbackActive ? 'RETRYING' : 'PROCESSING',
              message: st.liveMessage,
              time: nowLabel(),
            },
          });
        }
      } catch {
        // ignore transient poll error
      }
    }, 650);

    let res;
    try {
      res = await fetch(`${base}/api/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${s.apiToken}` },
      });
    } finally {
      clearInterval(pollTimer);
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 409) {
      showFeedback('Processing is already running. Try again shortly.', 'info');
      return;
    }
    if (!res.ok) {
      const msg = data.error || `Run failed (HTTP ${res.status})`;
      showFeedback(msg, 'err');
      await chrome.storage.local.set({
        activityState: { status: 'ERROR', message: msg, time: nowLabel() },
      });
      return;
    }

    const modeNote = data.dryRun ? ' (DRY-RUN)' : '';
    const fbCount = Array.isArray(data.fallbackEvents) ? data.fallbackEvents.length : 0;
    const fbNote = fbCount > 0 ? ' · used fallback model' : '';
    const summaryText =
      data.internalFailures > 0
        ? `Internal failure — all AI models failed (${data.internalFailures}).`
        : `Done${modeNote}${fbNote} — Eligible: ${data.eligible} · Review: ${data.review} · Rejected: ${data.rejected}`;
    showFeedback(summaryText, data.internalFailures > 0 ? 'err' : 'ok');

    const entries = (Array.isArray(data.items) ? data.items : []).map((item) => ({
      time: nowLabel(),
      source: item.portalName || 'Manual run',
      portalName: item.portalName || '',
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

    await appendActivityItems(entries, {
      status: data.internalFailures > 0 ? 'ERROR' : 'DONE',
      message: summaryText,
      time: nowLabel(),
    });
  } catch (err) {
    const msg = `Could not reach local server: ${err.message}`;
    showFeedback(msg, 'err');
    await chrome.storage.local.set({
      activityState: { status: 'ERROR', message: msg, time: nowLabel() },
    });
  } finally {
    els.runBtn.disabled = false;
  }
}

function parseBatchInput(text) {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) throw new Error('JSON batch must be an array.');
    return parsed.map((item) => ({
      postUrl: typeof item.postUrl === 'string' ? item.postUrl : '',
      author: typeof item.author === 'string' ? item.author : '',
      postedAt: item.postedAt ? String(item.postedAt) : '',
      rawText: typeof item.rawText === 'string' ? item.rawText : '',
    }));
  }

  return trimmed
    .split(/^\s*---+\s*$/m)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((rawText) => ({ postUrl: '', author: '', postedAt: '', rawText }));
}

// Keep activity UI live even while popup stays open during right-click runs
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.activityState) renderActivityBanner(changes.activityState.newValue);
  if (changes.activityLog) renderActivityList(changes.activityLog.newValue);
});

els.openSearchBtn.addEventListener('click', async () => {
  const s = await getSettings();
  chrome.tabs.create({ url: buildLinkedInSearchUrl(s.searchKeyword) });
});

els.checkStatusBtn.addEventListener('click', async () => {
  const status = await checkStatus();
  if (status) {
    showFeedback(
      `Server online (${status.effectiveEmailMode}${status.mockMode ? ', mock' : ''}). Processing: ${status.processing ? 'yes' : 'no'}.`,
      'info'
    );
  } else {
    showFeedback('Local server is offline. Start it with npm start.', 'err');
  }
});

els.clearLogBtn.addEventListener('click', async () => {
  await chrome.storage.local.set({ activityLog: [], activityState: null });
});

els.saveSettingsBtn.addEventListener('click', saveSettings);

els.postForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const rawText = els.rawText.value.trim();
  if (!rawText) {
    showFeedback('Please paste the post text.', 'err');
    return;
  }
  els.submitBtn.disabled = true;
  try {
    const result = await submitPosts([
      {
        postUrl: els.postUrl.value.trim(),
        author: els.author.value.trim(),
        postedAt: els.postedAt.value.trim(),
        rawText,
      },
    ]);
    if (result && result.accepted > 0) {
      clearPostFields();
    }
  } catch (err) {
    showFeedback(`Could not reach local server: ${err.message}`, 'err');
  } finally {
    els.submitBtn.disabled = false;
  }
});

els.runBtn.addEventListener('click', triggerRun);

els.clearBtn.addEventListener('click', () => {
  clearPostFields();
  showFeedback('Draft cleared.', 'info');
});

for (const field of [els.postUrl, els.author, els.postedAt, els.rawText, els.batchInput]) {
  field.addEventListener('input', saveDraft);
  field.addEventListener('change', saveDraftNow);
}
els.batchBox.addEventListener('toggle', saveDraftNow);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveDraftNow();
});
window.addEventListener('pagehide', saveDraftNow);

els.submitBatchBtn.addEventListener('click', async () => {
  let posts;
  try {
    posts = parseBatchInput(els.batchInput.value);
  } catch (err) {
    showFeedback(`Invalid batch format: ${err.message}`, 'err');
    return;
  }
  if (posts.length === 0) {
    showFeedback('Batch input is empty.', 'err');
    return;
  }
  els.submitBatchBtn.disabled = true;
  try {
    const result = await submitPosts(posts);
    if (result && result.accepted > 0) {
      els.batchInput.value = '';
      saveDraftNow();
    }
  } catch (err) {
    showFeedback(`Could not reach local server: ${err.message}`, 'err');
  } finally {
    els.submitBatchBtn.disabled = false;
  }
});

Promise.all([loadSettingsIntoUi(), restoreDraft(), loadActivityIntoUi()]).then(checkStatus);
