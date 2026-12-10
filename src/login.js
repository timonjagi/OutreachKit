'use strict';

const fs = require('fs');
const path = require('path');
const { launch, DATA, info, ok, warn, err } = require('./lib');
const { SITES, parsePlatform, hasSessionCookie, sessionWorks } = require('./sites');

(async () => {
  const platform = parsePlatform();
  const site = SITES[platform];
  let confirmed = false;
  let busy = false;
  let steady = 0;
  const ctx = await launch(false);
  const page = ctx.pages()[0] || (await ctx.newPage());

  try {
    await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  } catch {}

  info(
    `Browser opened on ${platform}. Log in and finish any security check; the window closes once the session is confirmed.`
  );

  // Logged in once the session cookie is set and the page has been past any login or
  // security step for two checks in a row; then the inbox must open to confirm it.
  const poll = setInterval(async () => {
    if (confirmed || busy) return;
    busy = true;
    try {
      const ready = (await hasSessionCookie(ctx, site)) && !site.loggedOut.test(page.url());
      steady = ready ? steady + 1 : 0;
      if (steady >= 2) {
        info('Login detected — checking the session…');
        if (await sessionWorks(page, site)) {
          confirmed = true;
          fs.writeFileSync(path.join(DATA, `.logged-in-${platform}`), String(Date.now()));
          console.log('RESULT:' + JSON.stringify({ platform, loggedIn: true }));
          ok('Session confirmed and saved. Closing the browser…');
          setTimeout(() => ctx.close().catch(() => process.exit(0)), 2000);
        } else {
          steady = 0;
          warn(`${site.name} hasn't accepted this login yet — finish logging in in the window.`);
          await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
        }
      }
    } catch {
      steady = 0;
    } finally {
      busy = false;
    }
  }, 2000);

  await new Promise((r) => ctx.on('close', r));
  clearInterval(poll);

  if (!confirmed) {
    err('Window was closed before the login was confirmed — please try again.');
    console.log('RESULT:' + JSON.stringify({ platform, loggedIn: false }));
    process.exit(1);
  }
  process.exit(0);
})();
