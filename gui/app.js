/* OutreachKit dashboard. Every element this script touches has an id or class in
   gui/index.html; keep the two in step when changing either. */
(function () {
  'use strict';

  const state = {
    view: 'dashboard',
    status: null, // GET /api/status
    campaigns: [], // GET /api/campaigns/:id for each campaign (includes .stats)
    active: null, // the active campaign, with stats
    leads: [],
    leadsFilter: 'all',
    leadsSearch: '',
    campaignSearch: '',
    logLines: 0,
    sseLive: false,
    wizardStep: 1,
    editingId: null
  };

  const $ = (sel, ctx = document) => ctx.querySelector(sel);
  const $$ = (sel, ctx = document) => [...ctx.querySelectorAll(sel)];
  const byId = (id) => document.getElementById(id);

  function esc(v) {
    return String(v === undefined || v === null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return esc(iso);
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  const platformName = (p) => (p === 'facebook' ? 'Facebook' : 'Instagram');

  // ─── API ───
  async function api(path, opts = {}) {
    const res = await fetch('/api' + path, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    return data;
  }

  // Run an action and report a failure instead of failing silently.
  async function attempt(fn) {
    try {
      return await fn();
    } catch (e) {
      appendLog({ time: new Date().toISOString(), from: 'gui', level: 'err', message: e.message });
      window.alert(e.message);
      return null;
    }
  }

  // ─── Data ───
  async function refresh() {
    try {
      const [status, campaigns] = await Promise.all([api('/status'), api('/campaigns')]);
      state.status = status;
      const detailed = await Promise.all(
        campaigns.map((c) => api('/campaigns/' + encodeURIComponent(c.id)).catch(() => null))
      );
      state.campaigns = detailed.filter(Boolean);
      state.active =
        state.campaigns.find((c) => c.id === status.activeCampaign) || state.campaigns[0] || null;
      await loadLeads();
      render();
    } catch (e) {
      console.error('Refresh failed:', e);
    }
  }

  async function loadLeads() {
    if (!state.active) {
      state.leads = [];
      return;
    }
    const q = new URLSearchParams({ status: state.leadsFilter, q: state.leadsSearch });
    state.leads = await api(
      '/campaigns/' + encodeURIComponent(state.active.id) + '/leads?' + q.toString()
    ).catch(() => []);
  }

  let refreshTimer = null;
  function scheduleRefresh(ms = 400) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, ms);
  }

  // ─── Render ───
  function render() {
    renderTopbar();
    renderSidebar();
    renderStats();
    renderPipeline();
    renderCampaignsGrid();
    renderLeads();
  }

  function renderTopbar() {
    const job = state.status && state.status.job;
    byId('statusPill').classList.toggle('running', !!job);
    byId('statusText').textContent = job ? `Running: ${job.name}` : 'Idle';
    byId('connBadge').classList.toggle('connected', state.sseLive);
    byId('connText').textContent = state.sseLive ? 'Live' : 'Disconnected';
  }

  function isLoggedIn(platform) {
    return !!(platform && state.status && state.status.loggedIn && state.status.loggedIn[platform]);
  }

  function renderSidebar() {
    const platform = state.active ? state.active.platform : null;
    const loggedIn = isLoggedIn(platform);
    $('.status-dot', byId('connIndicator')).classList.toggle('connected', loggedIn);
    byId('connLabel').textContent = platform
      ? `${platformName(platform)} ${loggedIn ? 'connected' : 'not connected'}`
      : 'No campaign yet';

    byId('campaignList').innerHTML = state.campaigns
      .map(
        (c) => `
        <div class="campaign-item ${state.active && c.id === state.active.id ? 'active' : ''}" data-id="${esc(c.id)}" title="Make this the active campaign">
          <span class="platform-badge ${esc(c.platform)}">${c.platform === 'facebook' ? 'f' : 'ig'}</span>
          <span class="campaign-item-name">${esc(c.name)}</span>
          <span class="campaign-item-status ${esc(c.status)}"></span>
        </div>`
      )
      .join('');
  }

  function renderStats() {
    const c = state.active;
    const s = c ? c.stats : null;
    const cap = c ? c.dailyCap : (state.status && state.status.config.dailyCap) || 50;
    byId('statTotalLeads').textContent = s ? s.total : 0;
    byId('statSentToday').textContent = s ? s.sentToday : 0;
    byId('statReplied').textContent = s ? s.replied : 0;
    byId('statRemaining').textContent = s ? s.remaining : 0;
    byId('trendSent').textContent = `of ${cap} cap`;
    byId('trendLeads').textContent = s ? `${s.sent} sent in all` : 'no campaign';
  }

  function setBadge(id, text, tone) {
    const el = byId(id);
    el.textContent = text;
    el.className = 'badge' + (tone ? ' ' + tone : '');
  }

  function renderPipeline() {
    const c = state.active;
    const job = state.status && state.status.job;
    const busy = !!job;
    const platform = c ? c.platform : null;
    const loggedIn = isLoggedIn(platform);
    const s = c ? c.stats : null;

    byId('pipelineDesc').textContent = c
      ? `Active campaign: ${c.name} (${platformName(platform)})`
      : 'Create a campaign to get started';

    // 1. Connect
    setBadge('bConnect', loggedIn ? 'Connected' : 'Pending', loggedIn ? 'success' : '');
    byId('btnLogin').disabled = busy;
    byId('btnLogin').textContent = !c ? 'New Campaign' : loggedIn ? 'Reconnect' : 'Connect';
    byId('connectDesc').textContent = c
      ? `Open a browser window and log in to the ${platformName(platform)} account you'll message from. The session is saved locally.`
      : 'Create a campaign first. Connect then logs in to the platform it uses (Facebook or Instagram).';
    byId('btnProbe').disabled = !c || busy;

    // 2. Leads
    setBadge('bGather', s && s.total ? `${s.total} leads` : 'Empty', s && s.total ? 'success' : '');
    byId('btnScrape').disabled = !c || busy || !c.url;
    byId('btnImport').disabled = !c || busy;

    // 3. Scan (Instagram only)
    const scanSupported = platform === 'instagram';
    byId('scanDesc').textContent =
      !c || scanSupported
        ? 'Scan your inbox to find people you already messaged and flag replies.'
        : 'Inbox scan works for Instagram only. For Facebook, check your Messenger inbox and leave out anyone you have already spoken to.';
    if (!c) setBadge('bScan', 'Not scanned');
    else if (!scanSupported) setBadge('bScan', 'Instagram only');
    else if (s.contacted || s.replied) {
      setBadge('bScan', `${s.contacted} contacted · ${s.replied} replied`, 'success');
    } else setBadge('bScan', 'Not scanned');
    byId('btnScan').disabled = !c || busy || !scanSupported || !s.total;

    // 4. Launch
    let launch = 'Ready';
    let tone = '';
    if (!c || !s.total) launch = 'No leads';
    else if (busy && job.name === 'send') [launch, tone] = ['Sending', 'accent'];
    else if (s.remaining === 0) [launch, tone] = ['Completed', 'success'];
    else if (s.sentToday >= c.dailyCap) [launch, tone] = ['Cap reached', 'warning'];
    else if (c.status === 'paused') [launch, tone] = ['Paused', 'warning'];
    setBadge('bLaunch', launch, tone);
    byId('launchDesc').textContent = c
      ? `${s.remaining} to send · ${s.sentToday} of ${c.dailyCap} sent today · ${c.delayMinSec}–${c.delayMaxSec}s between leads.`
      : 'Start sending DMs with natural pacing. Resumable anytime.';
    const canSend = !!c && s.remaining > 0 && !busy;
    byId('btnDry').disabled = !canSend;
    byId('btnStart').disabled = !canSend || !loggedIn;
    byId('btnStart').title = c && !loggedIn ? 'Connect your account first' : '';
    byId('btnStart').textContent = c && c.status === 'paused' && s.sent ? 'Resume' : 'Start';
    byId('btnStop').disabled = !busy;
  }

  function renderCampaignsGrid() {
    const q = state.campaignSearch.toLowerCase();
    const list = state.campaigns.filter((c) => !q || c.name.toLowerCase().includes(q));
    const grid = byId('campaignsGrid');
    if (!list.length) {
      grid.innerHTML = `<div class="empty-state"><p>${
        state.campaigns.length
          ? 'No campaigns match.'
          : 'No campaigns yet. Create one to get started.'
      }</p></div>`;
      return;
    }
    grid.innerHTML = list
      .map((c) => {
        const s = c.stats || {};
        const isActive = state.active && c.id === state.active.id;
        const opener = Array.isArray(c.text1) && c.text1.length ? c.text1[0] : '';
        return `
        <div class="campaign-card ${isActive ? 'active' : ''}" data-id="${esc(c.id)}">
          <div class="campaign-card-header">
            <div class="campaign-card-name">
              <span class="platform-badge ${esc(c.platform)}">${c.platform === 'facebook' ? 'f' : 'ig'}</span>
              ${esc(c.name)}
            </div>
            <span class="campaign-card-status ${esc(c.status)}">${esc(c.status)}</span>
          </div>
          <div class="form-hint">${esc(typeof opener === 'object' ? opener.content : opener)}</div>
          <div class="campaign-card-stats">
            <div class="campaign-stat"><div class="campaign-stat-value">${s.total || 0}</div><div class="campaign-stat-label">Leads</div></div>
            <div class="campaign-stat"><div class="campaign-stat-value">${s.sent || 0}</div><div class="campaign-stat-label">Sent</div></div>
            <div class="campaign-stat"><div class="campaign-stat-value">${s.replied || 0}</div><div class="campaign-stat-label">Replied</div></div>
          </div>
          <div class="campaign-card-actions">
            <button class="btn btn-ghost btn-sm" data-action="activate" ${isActive ? 'disabled' : ''}>${isActive ? 'Active' : 'Make active'}</button>
            <button class="btn btn-ghost btn-sm" data-action="edit" ${c.status === 'running' ? 'disabled title="Stop the campaign to edit it"' : ''}>Edit</button>
            <button class="btn btn-danger btn-sm" data-action="delete">Delete</button>
          </div>
        </div>`;
      })
      .join('');
  }

  function renderLeads() {
    const rows = state.leads;
    const isFacebook = state.active && state.active.platform === 'facebook';
    byId('leadCount').textContent = `${rows.length} lead${rows.length === 1 ? '' : 's'}`;
    byId('leadsEmpty').hidden = rows.length > 0;
    $$('.chip', byId('leadChips')).forEach((ch) =>
      ch.classList.toggle('active', ch.dataset.status === state.leadsFilter)
    );
    byId('leadsBody').innerHTML = rows
      .map((r) => {
        // Facebook leads imported by profile id carry the person's name in comment.
        const named = isFacebook && /^\d+$/.test(r.username) && r.comment;
        const user = named
          ? `${esc(r.comment)}<div class="td-time">${esc(r.username)}</div>`
          : esc(r.username);
        return `<tr>
          <td class="td-user">${user}</td>
          <td class="td-comment">${named ? '' : esc(r.comment)}</td>
          <td><span class="status-badge ${esc(r.status)}">${esc(r.status)}</span></td>
          <td class="td-time">${fmtTime(r.sent_at)}</td>
          <td class="td-time">${fmtTime(r.replied_at)}</td>
        </tr>`;
      })
      .join('');
  }

  // ─── Activity log ───
  function addLogLine(time, origin, level, message) {
    const con = byId('console');
    const line = document.createElement('div');
    line.className = `log-line log-${level || 'info'}`;
    line.innerHTML = `<span class="log-time">${esc(time)}</span> <span class="log-origin">${esc(
      origin
    )}</span> ${esc(message)}`;
    const atBottom = con.scrollTop + con.clientHeight >= con.scrollHeight - 20;
    con.appendChild(line);
    while (con.childElementCount > 2000) con.removeChild(con.firstChild);
    if (atBottom) con.scrollTop = con.scrollHeight;
    state.logLines = con.childElementCount;
    byId('logCount').textContent = `${state.logLines} lines`;
  }

  function appendLog(entry) {
    const t = entry.time ? new Date(entry.time).toLocaleTimeString() : '';
    addLogLine(t, entry.from || '', entry.level, entry.message || '');
  }

  // The log file stamps lines with the UTC time of day.
  function utcClockToLocal(hms) {
    const [h, m, sec] = hms.split(':').map(Number);
    const d = new Date();
    d.setUTCHours(h, m, sec, 0);
    return d.toLocaleTimeString();
  }

  async function loadLogHistory() {
    const lines = await api('/log?n=300').catch(() => []);
    // Lines look like "[12:34:56] origin: message".
    for (const l of lines || []) {
      const m = l.match(/^\[(\d\d:\d\d:\d\d)\] ([^:]+): (.*)$/);
      const message = m ? m[3] : l;
      const level = ((/\[(err|warn|ok|step)\]/i.exec(message) || [])[1] || 'info').toLowerCase();
      addLogLine(m ? utcClockToLocal(m[1]) : '', m ? m[2] : '', level, message);
    }
    const con = byId('console');
    con.scrollTop = con.scrollHeight;
  }

  function startSSE() {
    const source = new EventSource('/events');
    source.onopen = () => {
      state.sseLive = true;
      renderTopbar();
    };
    source.onerror = () => {
      state.sseLive = false;
      renderTopbar();
    };
    source.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg.type === 'job' || msg.type === 'probe') {
        scheduleRefresh(150);
        return;
      }
      appendLog(msg);
      // Lines that change counts trigger a refresh shortly after.
      if (
        /Sent to|Imported|Saved|commenters|Job finished|contacted|replied|Login detected/i.test(
          msg.message || ''
        )
      ) {
        scheduleRefresh(800);
      }
    };
  }

  // ─── Navigation ───
  const TITLES = {
    dashboard: ['Dashboard', 'Overview of the active campaign'],
    campaigns: ['Campaigns', 'All campaigns'],
    leads: ['Leads', 'Leads in the active campaign'],
    activity: ['Activity', 'Live event stream'],
    settings: ['Settings', 'Defaults and data']
  };

  function navigate(view) {
    state.view = view;
    $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    $$('section.view').forEach((v) => {
      const on = v.dataset.view === view;
      v.classList.toggle('active', on);
      v.hidden = !on;
    });
    const [t, s] = TITLES[view] || ['', ''];
    byId('pageTitle').textContent = t;
    byId('pageSubtitle').textContent = s;
    closeMobileSidebar();
    if (view === 'settings') renderSettings();
  }

  function closeMobileSidebar() {
    byId('sidebar').classList.remove('open');
    byId('sidebarOverlay').classList.remove('open');
  }

  // ─── Pipeline actions ───
  const activeId = () => encodeURIComponent(state.active.id);

  async function runJob(body) {
    const r = await api('/job', { method: 'POST', body });
    if (r && r.ok === false) throw new Error(r.error);
  }

  function bindPipeline() {
    byId('btnLogin').addEventListener('click', () =>
      attempt(async () => {
        // Connect logs in to the active campaign's platform, so start with a campaign.
        if (!state.active) return openWizard();
        await runJob({ name: 'connect', platform: state.active.platform });
        navigate('activity');
      })
    );
    byId('btnProbe').addEventListener('click', () =>
      attempt(() => runJob({ name: 'probe', platform: state.active.platform }))
    );
    byId('btnScrape').addEventListener('click', () =>
      attempt(async () => {
        await api(`/campaigns/${activeId()}/scrape`, { method: 'POST' });
        navigate('activity');
      })
    );
    byId('btnImport').addEventListener('click', () => byId('importFile').click());
    byId('importFile').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      await attempt(async () => {
        const r = await api(`/campaigns/${activeId()}/import`, {
          method: 'POST',
          body: { csv: await file.text() }
        });
        await refresh();
        window.alert(`Imported ${r.added} new leads (${r.total} in this campaign).`);
      });
    });
    byId('btnScan').addEventListener('click', () =>
      attempt(async () => {
        await api(`/campaigns/${activeId()}/scan`, { method: 'POST' });
        navigate('activity');
      })
    );
    byId('btnDry').addEventListener('click', () =>
      attempt(async () => {
        await api(`/campaigns/${activeId()}/dry`, { method: 'POST' });
        navigate('activity');
      })
    );
    byId('btnStart').addEventListener('click', () =>
      attempt(async () => {
        const c = state.active;
        const s = c.stats;
        const n = Math.min(s.remaining, Math.max(0, c.dailyCap - s.sentToday));
        const go = window.confirm(
          `Send real messages from your ${platformName(c.platform)} account?\n\n` +
            `Campaign: ${c.name}\nUp to ${n} leads today (daily cap ${c.dailyCap}), ` +
            `${c.delayMinSec}–${c.delayMaxSec}s apart.\n\nYou can press Stop at any time.`
        );
        if (!go) return;
        const action = c.status === 'paused' && s.sent ? 'resume' : 'start';
        await api(`/campaigns/${activeId()}/${action}`, { method: 'POST' });
        navigate('activity');
      })
    );
    byId('btnStop').addEventListener('click', () =>
      attempt(async () => {
        const job = state.status && state.status.job;
        if (job && job.name === 'send' && job.campaignId) {
          await api(`/campaigns/${encodeURIComponent(job.campaignId)}/pause`, { method: 'POST' });
        } else {
          await api('/stop', { method: 'POST' });
        }
      })
    );
  }

  // ─── Campaigns ───
  function activate(id) {
    return attempt(async () => {
      await api(`/campaigns/${encodeURIComponent(id)}/activate`, { method: 'POST' });
      await refresh();
    });
  }

  function bindCampaigns() {
    byId('campaignList').addEventListener('click', (e) => {
      const item = e.target.closest('.campaign-item');
      if (item) activate(item.dataset.id);
    });
    byId('campaignsGrid').addEventListener('click', (e) => {
      const card = e.target.closest('.campaign-card');
      if (!card) return;
      const id = card.dataset.id;
      const action = e.target.closest('[data-action]');
      if (action && action.dataset.action === 'edit') {
        const c = state.campaigns.find((x) => x.id === id);
        if (c) openWizard(c);
        return;
      }
      if (action && action.dataset.action === 'delete') {
        const c = state.campaigns.find((x) => x.id === id);
        const sure = window.confirm(
          `Delete "${c ? c.name : id}"? Its leads and send history are removed too. This can't be undone.`
        );
        if (!sure) return;
        attempt(async () => {
          await api(`/campaigns/${encodeURIComponent(id)}`, { method: 'DELETE' });
          await refresh();
        });
        return;
      }
      if (!state.active || state.active.id !== id) activate(id);
    });
    byId('campaignSearch').addEventListener('input', (e) => {
      state.campaignSearch = e.target.value;
      renderCampaignsGrid();
    });
    byId('btnNewCampaign').addEventListener('click', () => openWizard());
    byId('btnNewCampaignMain').addEventListener('click', () => openWizard());
  }

  // ─── Leads ───
  function download(filename, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function bindLeads() {
    byId('leadChips').addEventListener('click', async (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      state.leadsFilter = chip.dataset.status;
      await loadLeads();
      renderLeads();
    });
    let t = null;
    byId('leadsSearch').addEventListener('input', (e) => {
      state.leadsSearch = e.target.value.trim();
      clearTimeout(t);
      t = setTimeout(async () => {
        await loadLeads();
        renderLeads();
      }, 250);
    });
    byId('btnExportLeads').addEventListener('click', () => {
      const head = [
        'username',
        'comment',
        'status',
        'commented_at',
        'sent_at',
        'detected_at',
        'replied_at'
      ];
      const cell = (v) => {
        const s = String(v === undefined || v === null ? '' : v);
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const lines = [
        head.join(','),
        ...state.leads.map((r) => head.map((h) => cell(r[h])).join(','))
      ];
      const name = state.active ? state.active.name.replace(/[^\w-]+/g, '-') : 'leads';
      download(`${name}-${state.leadsFilter}.csv`, lines.join('\n') + '\n', 'text/csv');
    });
  }

  // ─── Settings ───
  function renderSettings() {
    const cfg = state.status && state.status.config;
    if (!cfg) return;
    byId('cfgCap').value = cfg.dailyCap;
    byId('cfgMin').value = cfg.delayMinSec;
    byId('cfgMax').value = cfg.delayMaxSec;
    byId('cfgPauseAfter').value = cfg.pauseOnConsecutiveFailures;
    byId('cfgPauseMin').value = cfg.pauseMinutes;
    byId('schedEnabled').checked = !!cfg.schedule.enabled;
    byId('schedStart').value = cfg.schedule.start;
    byId('schedEnd').value = cfg.schedule.end;
    byId('filterEnabled').checked = !!cfg.commentFilter.enabled;
    byId('filterKeywords').value = (cfg.commentFilter.keywords || []).join(', ');
  }

  function bindSettings() {
    byId('btnSaveCfg').addEventListener('click', () =>
      attempt(async () => {
        const body = {
          dailyCap: Number(byId('cfgCap').value),
          delayMinSec: Number(byId('cfgMin').value),
          delayMaxSec: Number(byId('cfgMax').value),
          pauseOnConsecutiveFailures: Number(byId('cfgPauseAfter').value),
          pauseMinutes: Number(byId('cfgPauseMin').value),
          schedule: {
            enabled: byId('schedEnabled').checked,
            start: byId('schedStart').value || '09:00',
            end: byId('schedEnd').value || '23:00'
          },
          commentFilter: {
            enabled: byId('filterEnabled').checked,
            keywords: byId('filterKeywords')
              .value.split(',')
              .map((k) => k.trim())
              .filter(Boolean)
          }
        };
        await api('/config', { method: 'POST', body });
        await refresh();
        renderSettings();
        byId('saveMsg').textContent = 'Saved';
        setTimeout(() => (byId('saveMsg').textContent = ''), 2500);
      })
    );
    byId('btnCreateBackup').addEventListener('click', () =>
      attempt(async () => {
        const r = await api('/backup', { method: 'POST' });
        byId('backupMsg').textContent = `Backup saved: ${r.name}`;
      })
    );
    byId('btnExportAll').addEventListener('click', () =>
      attempt(async () => {
        const campaigns = await Promise.all(
          state.campaigns.map(async (c) => ({
            ...c,
            leads: await api(`/campaigns/${encodeURIComponent(c.id)}/leads`)
          }))
        );
        const data = {
          exportedAt: new Date().toISOString(),
          config: state.status.config,
          campaigns
        };
        download(
          `outreachkit-export-${new Date().toISOString().slice(0, 10)}.json`,
          JSON.stringify(data, null, 2),
          'application/json'
        );
      })
    );
  }

  // ─── New campaign wizard ───
  const REMOVE_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  function variantRow(placeholder, value = '') {
    const row = document.createElement('div');
    row.className = 'variant-row';
    row.innerHTML = `<input type="text" class="form-input variant-input" spellcheck="false" placeholder="${esc(
      placeholder
    )}"><button class="btn-icon-only remove-variant" title="Remove">${REMOVE_ICON}</button>`;
    $('.variant-input', row).value = value;
    return row;
  }

  // Variants are strings; older campaigns stored { id, content } objects.
  const variantText = (v) => (v && typeof v === 'object' ? v.content || '' : String(v || ''));

  function variantRows(container, values, placeholder) {
    const list = (values || []).map(variantText).filter(Boolean);
    container.replaceChildren(
      ...(list.length ? list : ['']).map((v) => variantRow(placeholder, v))
    );
  }

  function addFollowup(values) {
    const box = document.createElement('div');
    box.className = 'message-section followup';
    box.innerHTML = `
      <div class="message-section-header">
        <span class="message-step-label"></span>
        <h4>Follow-up</h4>
        <button class="btn btn-ghost btn-sm add-variant">+ Add Variant</button>
        <button class="btn btn-ghost btn-sm remove-followup">Remove</button>
      </div>
      <div class="variants-container"></div>`;
    variantRows($('.variants-container', box), Array.isArray(values) ? values : [], 'Follow-up message');
    byId('wizFollowups').appendChild(box);
    renumberFollowups();
  }

  function renumberFollowups() {
    $$('.followup', byId('wizFollowups')).forEach((box, i) => {
      $('.message-step-label', box).textContent = `Step ${i + 3}`;
    });
  }

  const variants = (container) =>
    $$('.variant-input', container)
      .map((i) => i.value.trim())
      .filter(Boolean);

  function detectPlatform(url) {
    if (/instagram\.com/i.test(url)) return 'instagram';
    if (/facebook\.com|fb\.com|fb\.watch/i.test(url)) return 'facebook';
    return '';
  }

  function onUrlInput() {
    const p = detectPlatform(byId('wizUrl').value.trim());
    byId('wizPlatformBadge').hidden = !p;
    byId('wizPlatform').value = p ? platformName(p) : '';
    if (p) {
      byId('wizPlatformIcon').className = `platform-icon platform-badge ${p}`;
      byId('wizPlatformIcon').textContent = p === 'facebook' ? 'f' : 'ig';
      byId('wizPlatformName').textContent = platformName(p);
    }
  }

  function resetWizard() {
    const cfg = (state.status && state.status.config) || {};
    byId('wizName').value = '';
    byId('wizUrl').value = '';
    onUrlInput();
    byId('wizText1').replaceChildren(variantRow('Hey'));
    byId('wizText2').replaceChildren(variantRow('I read your comment...'));
    byId('wizFollowups').replaceChildren();
    byId('wizCap').value = cfg.dailyCap || 50;
    byId('wizDelayMin').value = cfg.delayMinSec || 60;
    byId('wizDelayMax').value = cfg.delayMaxSec || 120;
    byId('wizPauseAfter').value = cfg.pauseOnConsecutiveFailures || 3;
    byId('wizPauseMin').value = cfg.pauseMinutes || 30;
    byId('wizSchedule').checked = false;
    byId('wizScheduleRow').hidden = true;
    byId('wizSchedStart').value = '09:00';
    byId('wizSchedEnd').value = '23:00';
    state.wizardStep = 1;
    showWizardStep();
  }

  // With a campaign, the wizard edits it: messages and send settings can change, the
  // post link and platform can't (the leads belong to that platform).
  function openWizard(campaign) {
    resetWizard();
    state.editingId = campaign ? campaign.id : null;
    byId('wizTitle').textContent = campaign ? 'Edit Campaign' : 'Create New Campaign';
    byId('wizUrl').readOnly = !!campaign;
    if (campaign) {
      byId('wizName').value = campaign.name || '';
      byId('wizUrl').value = campaign.url || '';
      onUrlInput();
      variantRows(byId('wizText1'), campaign.text1, 'Hey');
      variantRows(byId('wizText2'), campaign.text2, 'I read your comment...');
      (campaign.followups || []).forEach((step) => addFollowup(step));
      if (campaign.dailyCap) byId('wizCap').value = campaign.dailyCap;
      if (campaign.delayMinSec) byId('wizDelayMin').value = campaign.delayMinSec;
      if (campaign.delayMaxSec) byId('wizDelayMax').value = campaign.delayMaxSec;
      if (campaign.pauseOnConsecutiveFailures) {
        byId('wizPauseAfter').value = campaign.pauseOnConsecutiveFailures;
      }
      if (campaign.pauseMinutes) byId('wizPauseMin').value = campaign.pauseMinutes;
      const sched = campaign.schedule || {};
      byId('wizSchedule').checked = !!sched.enabled;
      byId('wizScheduleRow').hidden = !sched.enabled;
      if (sched.start) byId('wizSchedStart').value = sched.start;
      if (sched.end) byId('wizSchedEnd').value = sched.end;
      showWizardStep();
    }
    byId('modalOverlay').hidden = false;
    byId('wizName').focus();
  }

  function closeWizard() {
    byId('modalOverlay').hidden = true;
  }

  function showWizardStep() {
    $$('.wizard-step').forEach((s) =>
      s.classList.toggle('active', Number(s.dataset.step) === state.wizardStep)
    );
    byId('wizBack').hidden = state.wizardStep === 1;
    byId('wizNext').textContent =
      state.wizardStep === 3 ? (state.editingId ? 'Save Changes' : 'Create Campaign') : 'Next';
  }

  function wizardProblem() {
    if (state.wizardStep === 1) {
      if (!byId('wizName').value.trim()) return 'Give the campaign a name.';
      if (!detectPlatform(byId('wizUrl').value.trim())) {
        return 'Paste an Instagram or Facebook link.';
      }
    }
    if (state.wizardStep === 2 && !variants(byId('wizText1')).length) {
      return 'Write at least one opening message.';
    }
    return null;
  }

  async function wizardNext() {
    const problem = wizardProblem();
    if (problem) return window.alert(problem);
    if (state.wizardStep < 3) {
      state.wizardStep++;
      return showWizardStep();
    }
    const url = byId('wizUrl').value.trim();
    const body = {
      name: byId('wizName').value.trim(),
      url,
      platform: detectPlatform(url),
      text1: variants(byId('wizText1')),
      text2: variants(byId('wizText2')),
      followups: $$('.followup', byId('wizFollowups')).map((box) => variants(box)),
      dailyCap: Number(byId('wizCap').value),
      delayMinSec: Number(byId('wizDelayMin').value),
      delayMaxSec: Number(byId('wizDelayMax').value),
      pauseOnConsecutiveFailures: Number(byId('wizPauseAfter').value),
      pauseMinutes: Number(byId('wizPauseMin').value),
      schedule: {
        enabled: byId('wizSchedule').checked,
        start: byId('wizSchedStart').value || '09:00',
        end: byId('wizSchedEnd').value || '23:00'
      }
    };
    if (state.editingId) {
      const id = state.editingId;
      delete body.url;
      delete body.platform;
      return attempt(async () => {
        await api(`/campaigns/${encodeURIComponent(id)}`, { method: 'PATCH', body });
        closeWizard();
        await refresh();
      });
    }
    await attempt(async () => {
      const c = await api('/campaigns', { method: 'POST', body });
      await api(`/campaigns/${encodeURIComponent(c.id)}/activate`, { method: 'POST' });
      closeWizard();
      await refresh();
      navigate('dashboard');
    });
  }

  function bindWizard() {
    byId('modalClose').addEventListener('click', closeWizard);
    byId('wizCancel').addEventListener('click', closeWizard);
    byId('modalOverlay').addEventListener('click', (e) => {
      if (e.target === byId('modalOverlay')) closeWizard();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !byId('modalOverlay').hidden) closeWizard();
    });
    byId('wizBack').addEventListener('click', () => {
      state.wizardStep = Math.max(1, state.wizardStep - 1);
      showWizardStep();
    });
    byId('wizNext').addEventListener('click', wizardNext);
    byId('wizUrl').addEventListener('input', onUrlInput);
    byId('wizSchedule').addEventListener('change', (e) => {
      byId('wizScheduleRow').hidden = !e.target.checked;
    });
    byId('btnAddFollowup').addEventListener('click', addFollowup);
    // Add/remove buttons, including those inside follow-ups added later.
    byId('campaignModal').addEventListener('click', (e) => {
      const add = e.target.closest('.add-variant');
      if (add) {
        const container = add.dataset.target
          ? byId(add.dataset.target === 'text1' ? 'wizText1' : 'wizText2')
          : $('.variants-container', add.closest('.message-section'));
        const row = variantRow('Another variant');
        container.appendChild(row);
        $('input', row).focus();
        return;
      }
      const remove = e.target.closest('.remove-variant');
      if (remove) {
        const container = remove.closest('.variants-container');
        if (container.childElementCount > 1) remove.closest('.variant-row').remove();
        else $('input', container).value = '';
        return;
      }
      const removeFollowup = e.target.closest('.remove-followup');
      if (removeFollowup) {
        removeFollowup.closest('.followup').remove();
        renumberFollowups();
      }
    });
  }

  // ─── Sidebar & console ───
  function bindChrome() {
    $$('.nav-btn').forEach((b) => b.addEventListener('click', () => navigate(b.dataset.view)));
    byId('sidebarToggle').addEventListener('click', () =>
      byId('sidebar').classList.toggle('collapsed')
    );
    byId('mobileMenu').addEventListener('click', () => {
      byId('sidebar').classList.toggle('open');
      byId('sidebarOverlay').classList.toggle('open');
    });
    byId('sidebarOverlay').addEventListener('click', closeMobileSidebar);
    byId('btnClearLog').addEventListener('click', () => {
      byId('console').replaceChildren();
      state.logLines = 0;
      byId('logCount').textContent = '0 lines';
    });
  }

  // ─── Init ───
  async function init() {
    bindChrome();
    bindPipeline();
    bindCampaigns();
    bindLeads();
    bindSettings();
    bindWizard();
    navigate('dashboard');
    render();
    await loadLogHistory();
    startSSE();
    await refresh();
    // Keep counts fresh while a long job runs, in case a progress line is missed.
    setInterval(() => {
      if (state.status && state.status.job) refresh();
    }, 10000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
