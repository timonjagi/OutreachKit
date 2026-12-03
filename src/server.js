'use strict';

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const config = require('./config');
const csv = require('./csv');
const campaign = require('./campaign');
const utils = require('./utils');
const security = require('./security');
const validator = require('./validator');

const PORT = Number(process.env.PORT || 3000);
const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const LOG = path.join(DATA, 'logs.txt');
const STOP = path.join(DATA, 'stop.flag');
const MARKER = path.join(DATA, '.logged-in');
const PLATFORMS = ['instagram', 'facebook'];
const marker = (platform) => path.join(DATA, `.logged-in-${platform}`);
const BACKUPS = path.join(DATA, 'backups');
const GUI = path.join(ROOT, 'gui');
const EXIT_GRACE_MS = Number(process.env.EXIT_GRACE_MS || 180000);

fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(path.join(DATA, 'campaigns'), { recursive: true });
try {
  fs.rmSync(STOP, { force: true });
} catch {}

const clients = new Set();
let current = null;
let lastProbe = null;

const app = express();

// Security
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(cors({ origin: process.env.CORS_ORIGIN || `http://localhost:${PORT}` }));
app.use(express.json({ limit: '1mb' }));

// Rate limiting
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' }
});
app.use('/api/', apiLimiter);

// ─── SSE ───
app.get('/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive'
  });
  res.write('retry: 3000\n\n');
  clients.add(res);
  const hb = setInterval(() => {
    try {
      res.write(': hb\n\n');
    } catch {}
  }, 15000);
  req.on('close', () => {
    clearInterval(hb);
    clients.delete(res);
  });
});

// Alias for backward compat
app.get('/api/events', (req, res) => {
  req.url = '/events';
  app.handle(req, res);
});

// ─── Static files ───
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function serveStatic(req, res) {
  const file = req.path === '/' ? 'index.html' : req.path.slice(1);
  const p = path.join(GUI, file);
  if (!fs.existsSync(p)) return res.status(404).json({ error: 'missing' });
  const resolved = path.resolve(p);
  if (!resolved.startsWith(GUI + path.sep) && resolved !== GUI) {
    return res.status(404).json({ error: 'missing' });
  }
  res.set('Content-Type', MIME[path.extname(p)] || 'text/plain');
  res.set('Cache-Control', 'no-store');
  fs.createReadStream(p).pipe(res);
}

app.get('/', serveStatic);
app.get('/index.html', serveStatic);
app.get('/app.css', serveStatic);
app.get('/app.js', serveStatic);

// ─── Helpers ───
function broadcast(msg) {
  const s = `data: ${JSON.stringify(msg)}\n\n`;
  for (const c of clients) {
    try {
      c.write(s);
    } catch {}
  }
}

function logLine(origin, line) {
  const ts = new Date().toISOString().slice(11, 19);
  const entry = `[${ts}] ${origin}: ${line}`;
  try {
    fs.appendFileSync(LOG, entry + '\n');
  } catch {}
  broadcast({
    time: new Date().toISOString(),
    from: origin,
    level: inferLevel(line),
    message: line
  });
}

function inferLevel(line) {
  if (/\[err\]/i.test(line)) return 'err';
  if (/\[warn\]/i.test(line)) return 'warn';
  if (/\[ok\]/i.test(line)) return 'ok';
  if (/\[step\]/i.test(line)) return 'step';
  return 'info';
}

function campaignCsv(campaignId, file) {
  return csv.readCsv(file, campaignId);
}

function campaignLeadRows(campaignId) {
  const commenters = campaignCsv(campaignId, 'commenters.csv');
  const sent = campaignCsv(campaignId, 'sent.csv');
  const contacted = campaignCsv(campaignId, 'already-contacted.csv');
  const replied = campaignCsv(campaignId, 'replied.csv');
  const byUser = new Map(commenters.map((r) => [r.username, r]));
  const sentAt = new Map(sent.map((r) => [r.username, r.sent_at || '']));
  const contactedAt = new Map(contacted.map((r) => [r.username, r.detected_at || '']));
  const repliedAt = new Map(replied.map((r) => [r.username, r.replied_at || '']));
  return [...byUser.keys()]
    .map((u) => {
      let status = 'new';
      if (repliedAt.has(u)) status = 'replied';
      else if (sentAt.has(u)) status = 'sent';
      else if (contactedAt.has(u)) status = 'contacted';
      return {
        username: u,
        comment: (byUser.get(u) || {}).comment || '',
        commented_at: (byUser.get(u) || {}).commented_at || '',
        status,
        sent_at: sentAt.get(u) || '',
        detected_at: contactedAt.get(u) || '',
        replied_at: repliedAt.get(u) || ''
      };
    })
    .sort((a, b) => {
      const rank = { new: 0, replied: 1, sent: 2, contacted: 3 };
      if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
      return String(b.commented_at).localeCompare(String(a.commented_at));
    });
}

function campaignStats(campaignId) {
  const commenters = campaignCsv(campaignId, 'commenters.csv');
  const sent = campaignCsv(campaignId, 'sent.csv');
  const replied = campaignCsv(campaignId, 'replied.csv');
  const contacted = campaignCsv(campaignId, 'already-contacted.csv');
  const skip = new Set([
    ...sent.map((r) => r.username),
    ...contacted.map((r) => r.username),
    ...replied.map((r) => r.username)
  ]);
  const remaining = commenters.filter((r) => r.username && !skip.has(r.username)).length;
  return {
    total: commenters.length,
    sent: sent.length,
    replied: replied.length,
    contacted: contacted.length,
    remaining,
    sentToday: sent.filter((r) => (r.sent_at || '').startsWith(utils.todayKey())).length
  };
}

// Messages and limits a campaign can be given when it is created or edited.
function campaignFields(body) {
  const out = {};
  const list = (v) =>
    Array.isArray(v)
      ? v
          .map((m) => (m && typeof m === 'object' ? m.content : m))
          .filter((m) => typeof m === 'string' && m.trim())
          .map((m) => m.trim())
      : null;
  const t1 = list(body.text1);
  if (t1 && t1.length) out.text1 = t1;
  const t2 = list(body.text2);
  if (t2) out.text2 = t2;
  if (Array.isArray(body.followups)) {
    out.followups = body.followups.map(list).filter((f) => f && f.length);
  }
  const num = (v, lo, hi) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(Math.min(hi, Math.max(lo, n))) : undefined;
  };
  const limits = {
    dailyCap: num(body.dailyCap, 1, 100),
    delayMinSec: num(body.delayMinSec, 2, 3600),
    delayMaxSec: num(body.delayMaxSec, 2, 3600),
    pauseOnConsecutiveFailures: num(body.pauseOnConsecutiveFailures, 1, 20),
    pauseMinutes: num(body.pauseMinutes, 1, 600)
  };
  for (const [k, v] of Object.entries(limits)) if (v !== undefined) out[k] = v;
  if (out.delayMinSec && out.delayMaxSec && out.delayMaxSec < out.delayMinSec) {
    out.delayMaxSec = out.delayMinSec;
  }
  if (body.schedule && typeof body.schedule === 'object') {
    const clock = (v, d) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d);
    out.schedule = {
      enabled: !!body.schedule.enabled,
      start: clock(body.schedule.start, '09:00'),
      end: clock(body.schedule.end, '23:00')
    };
  }
  return out;
}

function globalStatus() {
  const cfg = config.loadConfig();
  const campaigns = campaign.listCampaigns();
  let totalCommenters = 0;
  let totalSent = 0;
  let totalReplied = 0;
  let running = false;
  let paused = false;
  let completed = false;
  for (const c of campaigns) {
    const s = campaignStats(c.id);
    totalCommenters += s.total;
    totalSent += s.sent;
    totalReplied += s.replied;
    if (c.status === 'running') running = true;
    if (c.status === 'paused') paused = true;
    if (c.status === 'completed') completed = true;
  }
  const loggedIn = {};
  for (const p of PLATFORMS) {
    try {
      loggedIn[p] = fs.existsSync(marker(p));
    } catch {
      loggedIn[p] = false;
    }
  }
  return {
    job: current ? { name: current.name, campaignId: current.campaignId || null } : null,
    activeCampaign: cfg.activeCampaign || null,
    running,
    paused,
    completed,
    loggedIn,
    probe: lastProbe,
    campaignCount: campaigns.length,
    total: totalCommenters,
    sent: totalSent,
    replied: totalReplied,
    remaining: totalCommenters - totalSent,
    config: cfg
  };
}

function runJob(name, script, args, campaignId) {
  if (current) return { ok: false, error: `${current.name} is already running` };
  try {
    fs.rmSync(STOP, { force: true });
  } catch {}
  const scriptArgs = [...(args || [])];
  if (campaignId) scriptArgs.push('--campaign', campaignId);
  const child = spawn(process.execPath, [path.join(ROOT, 'src', script), ...scriptArgs], {
    cwd: ROOT
  });
  current = { name, script, child, campaignId };
  logLine('server', `[step] Job started — ${name}${campaignId ? ` (${campaignId})` : ''}`);
  broadcast({ type: 'job', job: { name, campaignId: campaignId || null } });
  child.stdout.on('data', (d) => pump(name, d));
  child.stderr.on('data', (d) => pump(name, d));
  child.on('close', (code) => {
    logLine('server', `[info] Job finished — ${name} (exit ${code})`);
    if (current && current.name === name) current = null;
    // A job that exits early (dry run, nothing to send, a crash) leaves the campaign in a
    // working state; settle it so the GUI doesn't show it running forever.
    if (campaignId) {
      try {
        const c = campaign.loadCampaign(campaignId);
        if (c && c.status === 'scraping') {
          c.status = 'idle';
          campaign.saveCampaign(c);
        } else if (c && c.status === 'running') {
          c.status = campaignStats(campaignId).remaining > 0 ? 'paused' : 'completed';
          campaign.saveCampaign(c);
        }
      } catch {}
    }
    broadcast({ type: 'job', job: null });
  });
  child.on('error', (e) => {
    logLine('server', `[err] Failed to start ${name}: ${e.message}`);
    if (current && current.name === name) current = null;
  });
  return { ok: true, name };
}

function pump(name, chunk) {
  String(chunk)
    .split(/\r?\n/)
    .filter(Boolean)
    .forEach((l) => {
      if (l.startsWith('RESULT:')) {
        try {
          const r = JSON.parse(l.slice('RESULT:'.length));
          lastProbe = { ...r, at: utils.nowIso() };
          const file = PLATFORMS.includes(r.platform) ? marker(r.platform) : MARKER;
          if (r.loggedIn) {
            try {
              fs.writeFileSync(file, String(Date.now()));
            } catch {}
          } else {
            try {
              fs.rmSync(file, { force: true });
            } catch {}
          }
          broadcast({ type: 'probe', probe: lastProbe });
          return;
        } catch {}
      }
      logLine(name, l);
    });
}

function leadRows() {
  const commenters = csv.readCsv(path.join(DATA, 'commenters.csv'));
  const sent = csv.readCsv(path.join(DATA, 'sent.csv'));
  const contacted = csv.readCsv(path.join(DATA, 'already-contacted.csv'));
  const replied = csv.readCsv(path.join(DATA, 'replied.csv'));
  const byUser = new Map(commenters.map((r) => [r.username, r]));
  const sentAt = new Map(sent.map((r) => [r.username, r.sent_at || '']));
  const contactedAt = new Map(contacted.map((r) => [r.username, r.detected_at || '']));
  const repliedAt = new Map(replied.map((r) => [r.username, r.replied_at || '']));
  return [...byUser.keys()]
    .map((u) => {
      let status = 'new';
      if (repliedAt.has(u)) status = 'replied';
      else if (sentAt.has(u)) status = 'sent';
      else if (contactedAt.has(u)) status = 'contacted';
      return {
        username: u,
        comment: (byUser.get(u) || {}).comment || '',
        commented_at: (byUser.get(u) || {}).commented_at || '',
        status,
        sent_at: sentAt.get(u) || '',
        detected_at: contactedAt.get(u) || '',
        replied_at: repliedAt.get(u) || ''
      };
    })
    .sort((a, b) => {
      const rank = { new: 0, replied: 1, sent: 2, contacted: 3 };
      if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
      return String(b.commented_at).localeCompare(String(a.commented_at));
    });
}

function backupNow() {
  const stamp = utils.nowIso().replace(/[:.]+/g, '-').replace(/\++/g, 'm');
  const dir = path.join(BACKUPS, stamp);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of [
    'commenters.csv',
    'sent.csv',
    'already-contacted.csv',
    'replied.csv',
    'logs.txt'
  ]) {
    const p = path.join(DATA, f);
    if (fs.existsSync(p)) fs.copyFileSync(p, path.join(dir, f));
  }
  if (fs.existsSync(config.CONFIG_PATH)) {
    fs.copyFileSync(config.CONFIG_PATH, path.join(dir, 'config.json'));
  }
  const campaigns = path.join(DATA, 'campaigns');
  if (fs.existsSync(campaigns)) {
    fs.cpSync(campaigns, path.join(dir, 'campaigns'), { recursive: true });
  }
  return dir;
}

function listBackups() {
  try {
    return fs
      .readdirSync(BACKUPS, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => ({
        name: d.name,
        files: fs.readdirSync(path.join(BACKUPS, d.name)).length
      }))
      .sort((a, b) => b.name.localeCompare(a.name));
  } catch {
    return [];
  }
}

function restoreBackup(name) {
  const v = security.isValidFilename(name);
  if (!v) throw new Error('invalid backup name');
  const dir = security.safePath(BACKUPS, name);
  if (!fs.existsSync(dir)) throw new Error('backup not found');
  for (const f of ['commenters.csv', 'sent.csv', 'already-contacted.csv', 'replied.csv']) {
    const src = path.join(dir, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(DATA, f));
  }
  const cfgSrc = path.join(dir, 'config.json');
  if (fs.existsSync(cfgSrc)) fs.copyFileSync(cfgSrc, config.CONFIG_PATH);
  const campaignsSrc = path.join(dir, 'campaigns');
  if (fs.existsSync(campaignsSrc)) {
    fs.cpSync(campaignsSrc, path.join(DATA, 'campaigns'), { recursive: true });
  }
  return dir;
}

// ─── Campaign API ───
app.get('/api/campaigns', (req, res) => {
  res.json(campaign.listCampaigns());
});

app.post('/api/campaigns', (req, res) => {
  const v = validator.validateCampaignBody(req.body);
  if (!v.valid) return res.status(400).json({ error: v.error });
  try {
    const detected = req.body.platform || campaign.detectPlatform(req.body.url);
    const c = campaign.createCampaign(v.data.name, detected, v.data.url);
    Object.assign(c, campaignFields(req.body));
    campaign.saveCampaign(c);
    logLine('server', `[info] Campaign created — ${v.data.name} (${detected})`);
    res.status(201).json(c);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/campaigns/:id', (req, res) => {
  const c = campaign.loadCampaign(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  c.stats = campaignStats(req.params.id);
  res.json(c);
});

app.delete('/api/campaigns/:id', (req, res) => {
  const ok = campaign.deleteCampaign(req.params.id);
  if (!ok) return res.status(404).json({ error: 'not found' });
  logLine('server', `[info] Campaign deleted — ${req.params.id}`);
  res.json({ ok: true });
});

app.get('/api/campaigns/:id/leads', (req, res) => {
  const c = campaign.loadCampaign(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  const status = req.query.status || 'all';
  const q = (req.query.q || '').toLowerCase();
  let rows = campaignLeadRows(req.params.id);
  if (status !== 'all') rows = rows.filter((r) => r.status === status);
  if (q) {
    rows = rows.filter(
      (r) =>
        (r.username || '').toLowerCase().includes(q) || (r.comment || '').toLowerCase().includes(q)
    );
  }
  res.json(rows);
});

app.post('/api/campaigns/:id/scrape', (req, res) => {
  const c = campaign.loadCampaign(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  if (current) return res.status(409).json({ error: 'Another job is running' });
  c.status = 'scraping';
  campaign.saveCampaign(c);
  runJob('scrape', 'scrape.js', [], req.params.id);
  res.json({ ok: true, status: 'scraping' });
});

// Start and resume send real messages; dry shows what would be sent and sends nothing.
function startSend(req, res, dry) {
  const c = campaign.loadCampaign(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  if (current) return res.status(409).json({ error: 'Another job is running' });
  if (!dry) {
    c.status = 'running';
    campaign.saveCampaign(c);
  }
  runJob(dry ? 'dry-run' : 'send', 'send.js', dry ? ['--dry'] : [], req.params.id);
  res.json({ ok: true, status: dry ? c.status : 'running' });
}
app.post('/api/campaigns/:id/start', (req, res) => startSend(req, res, false));
app.post('/api/campaigns/:id/resume', (req, res) => startSend(req, res, false));
app.post('/api/campaigns/:id/dry', (req, res) => startSend(req, res, true));

app.post('/api/campaigns/:id/scan', (req, res) => {
  const c = campaign.loadCampaign(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  if (current) return res.status(409).json({ error: 'Another job is running' });
  if (c.platform !== 'instagram') {
    return res.status(400).json({ error: 'Inbox scan works for Instagram campaigns only' });
  }
  runJob('scan', 'scan-inbox.js', [], req.params.id);
  res.json({ ok: true });
});

// Edit a campaign's messages and limits.
app.patch('/api/campaigns/:id', (req, res) => {
  const c = campaign.loadCampaign(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  const fields = campaignFields(req.body || {});
  if (typeof (req.body || {}).name === 'string' && req.body.name.trim()) {
    fields.name = req.body.name.trim().slice(0, 100);
  }
  res.json(campaign.saveCampaign(req.params.id, fields));
});

app.post('/api/campaigns/:id/activate', (req, res) => {
  const c = campaign.loadCampaign(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  const cfg = config.loadConfig();
  cfg.activeCampaign = c.id;
  config.saveConfig(cfg);
  res.json({ ok: true, activeCampaign: c.id });
});

// Import leads from a CSV (for example one written by a separate scraper). Needs a
// username column; comment, commented_at and link are kept when present. Rows are merged
// with the campaign's existing leads, deduped by username.
app.post('/api/campaigns/:id/import', (req, res) => {
  const c = campaign.loadCampaign(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  const text = (req.body || {}).csv;
  if (typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'csv text is required' });
  }
  const rows = csv.parseCsvText(text).filter((r) => r.some((cell) => String(cell || '').trim()));
  if (rows.length < 2) return res.status(400).json({ error: 'The CSV has no rows' });
  const head = rows[0].map((h) => String(h).trim().toLowerCase());
  const col = (n) => head.indexOf(n);
  if (col('username') === -1) {
    return res.status(400).json({ error: 'The CSV needs a username column' });
  }
  const existing = campaignCsv(c.id, 'commenters.csv');
  const seen = new Set(existing.map((r) => r.username));
  const added = [];
  for (const r of rows.slice(1)) {
    const get = (n) => (col(n) === -1 ? '' : String(r[col(n)] || '').trim());
    const username = get('username');
    if (!username || seen.has(username)) continue;
    seen.add(username);
    added.push({
      username,
      comment: get('comment'),
      commented_at: get('commented_at'),
      link: get('link')
    });
  }
  const all = [...existing, ...added].map((r) => ({
    username: r.username || '',
    comment: r.comment || '',
    commented_at: r.commented_at || '',
    link: r.link || ''
  }));
  csv.writeCsv('commenters.csv', all, c.id);
  logLine('server', `[ok] Imported ${added.length} leads into ${c.name} (${all.length} in total)`);
  res.json({ ok: true, added: added.length, total: all.length });
});

app.post('/api/campaigns/:id/pause', (req, res) => {
  const c = campaign.loadCampaign(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  c.status = 'paused';
  campaign.saveCampaign(c);
  try {
    fs.writeFileSync(STOP, '1');
  } catch {}
  logLine('server', `[warn] Campaign paused — ${req.params.id}`);
  res.json({ ok: true, status: 'paused' });
});

// ─── Dashboard / Status ───
app.get('/api/dashboard', (req, res) => res.json(globalStatus()));
app.get('/api/status', (req, res) => res.json(globalStatus()));

// ─── Leads (legacy flat) ───
app.get('/api/leads', (req, res) => {
  const q = String(req.query.q || '')
    .toLowerCase()
    .trim();
  const only = String(req.query.status || 'all');
  const limit = parseInt(req.query.limit || '1000', 10);
  const rows = leadRows()
    .filter(
      (r) =>
        (only === 'all' || r.status === only) &&
        (!q || r.username.toLowerCase().includes(q) || String(r.comment).toLowerCase().includes(q))
    )
    .slice(0, limit);
  res.json(rows);
});

// ─── Config ───
app.get('/api/config', (req, res) => res.json(globalStatus().config));

app.post('/api/config', (req, res) => {
  const v = validator.validateConfigBody(req.body);
  if (!v.valid) return res.status(400).json({ error: v.error });
  try {
    const cfg = config.loadConfig();
    Object.assign(cfg, v.data);
    config.saveConfig(cfg);
    logLine('server', '[info] Settings updated');
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ─── Jobs (legacy) ───
app.post('/api/job', (req, res) => {
  const v = validator.validateJobBody(req.body);
  if (!v.valid) return res.status(400).json({ error: v.error });
  const { name } = req.body;
  const platformArgs = PLATFORMS.includes(req.body.platform)
    ? ['--platform', req.body.platform]
    : [];
  if (name === 'login' || name === 'connect') {
    return res.json(runJob('connect', 'login.js', platformArgs));
  }
  if (name === 'scrape' || name === 'gather') {
    return res.json(runJob('gather', 'scrape.js'));
  }
  if (name === 'scan') return res.json(runJob('scan', 'scan-inbox.js'));
  if (name === 'probe') return res.json(runJob('probe', 'session.js', platformArgs));
  if (name === 'campaign' || name === 'send') {
    return res.json(runJob('campaign', 'send.js', ['--dry']));
  }
  res.status(400).json({ error: 'unknown job' });
});

app.post('/api/send', (req, res) => {
  const v = validator.validateSendBody(req.body);
  if (!v.valid) return res.status(400).json({ error: v.error });
  const { dry } = req.body || {};
  res.json(runJob('campaign', 'send.js', dry ? ['--dry'] : []));
});

// ─── Stop ───
app.post('/api/stop', (req, res) => {
  // Sending (send.js) checks the stop flag between leads; the other jobs (connect,
  // probe, scan, scrape) don't, so those are ended straight away.
  if (current && current.script !== 'send.js') {
    logLine('server', `[warn] Stop requested — ending ${current.name}.`);
    current.child.kill('SIGTERM');
    return res.json({ ok: true });
  }
  try {
    fs.writeFileSync(STOP, '1');
    logLine('server', '[warn] Stop requested — the campaign will exit after the current lead.');
  } catch {}
  res.json({ ok: true });
});

// ─── Exit ───
app.post('/api/exit', (req, res) => {
  logLine('server', '[warn] Exit requested — finishing the current lead, then stopping.');
  try {
    fs.writeFileSync(STOP, '1');
  } catch {}
  const job = current;
  if (job) {
    const deadline = Date.now() + EXIT_GRACE_MS;
    const wait = setInterval(() => {
      if (
        !current ||
        current.name !== job.name ||
        job.child.exitCode !== null ||
        Date.now() > deadline
      ) {
        clearInterval(wait);
        if (job.child.exitCode === null) {
          try {
            job.child.kill();
          } catch {}
          logLine('server', '[warn] Campaign did not stop in time — terminated.');
        }
        process.exit(0);
      }
    }, 500);
  } else {
    setTimeout(() => process.exit(0), 300);
  }
  res.json({ ok: true });
});

// ─── Logs ───
app.get('/api/log', (req, res) => {
  const n = parseInt(req.query.n || '200', 10);
  const limit = Number.isFinite(n) && n > 0 ? Math.min(n, 5000) : 200;
  let lines = [];
  try {
    lines = fs.readFileSync(LOG, 'utf8').split(/\r?\n/).filter(Boolean).slice(-limit);
  } catch {}
  res.json(lines);
});

// ─── Backup ───
app.post('/api/backup', (req, res) => {
  try {
    const dir = backupNow();
    logLine('server', `[info] Backup created — ${path.basename(dir)}`);
    res.json({ ok: true, name: path.basename(dir) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/backups', (req, res) => res.json(listBackups()));

app.post('/api/restore', (req, res) => {
  try {
    const { name } = req.body || {};
    const dir = restoreBackup(String(name || ''));
    logLine('server', `[info] Restored backup — ${path.basename(dir)}`);
    res.json({ ok: true, name: path.basename(dir) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ─── 404 catch-all ───
app.use((req, res) => {
  res.status(404).json({ error: 'not found' });
});

// ─── Start server ───
const server = app.listen(PORT, '127.0.0.1', () => {
  console.log(`OutreachKit GUI → http://localhost:${PORT}`);
  if (!process.env.OUTREACHKIT_NO_OPEN) {
    try {
      const { exec } = require('child_process');
      const cmd =
        process.platform === 'win32'
          ? `start "" http://localhost:${PORT}`
          : process.platform === 'darwin'
            ? `open http://localhost:${PORT}`
            : `xdg-open http://localhost:${PORT}`;
      exec(cmd);
    } catch {}
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.log(`OutreachKit is already running → http://localhost:${PORT}`);
    process.exit(0);
  }
  console.error(e);
  process.exit(1);
});

module.exports = app;
