'use strict';

const fs = require('fs');
const { launch, PROFILE, ok, warn } = require('./lib');
const { SITES, parsePlatform, hasSessionCookie, sessionWorks } = require('./sites');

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
    if (!(await hasSessionCookie(ctx, site))) {
      result.reason = 'no-session-cookie';
      warn(`Not logged in to ${platform} — run Connect.`);
    } else if (await sessionWorks(page, site)) {
      result.loggedIn = true;
      ok(`Session is valid — you are logged in to ${platform}.`);
    } else {
      result.reason = 'login-redirect';
      warn(`The saved ${platform} session no longer works — run Connect.`);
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
