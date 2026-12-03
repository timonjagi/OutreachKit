'use strict';

const fs = require('fs');
const { launch, PROFILE, ok, warn } = require('./lib');

const SITES = {
  instagram: { url: 'https://www.instagram.com/', cookie: 'sessionid', login: 'accounts/login' },
  facebook: { url: 'https://www.facebook.com/', cookie: 'c_user', login: '/login' }
};

function parsePlatform() {
  const args = process.argv.slice(2);
  const idx = args.indexOf('--platform');
  const p = idx !== -1 ? args[idx + 1] : 'instagram';
  return SITES[p] ? p : 'instagram';
}

(async () => {
  const platform = parsePlatform();
  const site = SITES[platform];
  const result = { platform, loggedIn: false, reason: '' };
  if (!fs.existsSync(PROFILE) || fs.readdirSync(PROFILE).length === 0) {
    result.reason = 'no-profile';
    warn('No saved profile yet — run Connect first.');
    console.log('RESULT:' + JSON.stringify(result));
    return;
  }

  let ctx = null;
  try {
    ok(`Checking the saved ${platform} session…`);
    ctx = await launch(true);
    const page = await ctx.newPage();
    await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    const cookies = await ctx.cookies(site.url);
    if (page.url().includes(site.login) || page.url().includes('checkpoint')) {
      result.reason = 'login-redirect';
      warn(`Not logged in to ${platform} — run Connect.`);
    } else if (cookies.some((c) => c.name === site.cookie)) {
      result.loggedIn = true;
      ok(`Session is valid — you are logged in to ${platform}.`);
    } else {
      result.reason = 'no-session-cookie';
      warn(`Not logged in to ${platform} — run Connect.`);
    }
  } catch (e) {
    result.reason = 'error';
    result.detail = e.message.split('\n')[0];
    warn(`Session check failed: ${result.detail}`);
  } finally {
    if (ctx) await ctx.close().catch(() => {});
    console.log('RESULT:' + JSON.stringify(result));
  }
})();
