'use strict';

const fs = require('fs');
const path = require('path');
const { launch, DATA, info, ok, err } = require('./lib');

// Login is detected from the session cookie each site sets once you are signed in.
const SITES = {
  instagram: { url: 'https://www.instagram.com/', cookie: 'sessionid', domain: 'instagram.com' },
  facebook: { url: 'https://www.facebook.com/', cookie: 'c_user', domain: 'facebook.com' }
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
  let detected = false;
  const ctx = await launch(false);
  const page = ctx.pages()[0] || (await ctx.newPage());

  try {
    await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  } catch {}

  info(`Browser opened on ${platform}. Log in to your account; the window closes by itself once you are in.`);

  const poll = setInterval(async () => {
    if (detected) return;
    try {
      const cookies = await ctx.cookies(site.url);
      if (cookies.some((c) => c.name === site.cookie && c.domain.includes(site.domain))) {
        detected = true;
        fs.writeFileSync(path.join(DATA, `.logged-in-${platform}`), String(Date.now()));
        console.log('RESULT:' + JSON.stringify({ platform, loggedIn: true }));
        ok('Login detected — session saved. Closing the browser…');
        // Give the site a moment to finish writing its cookies, then finish the job.
        setTimeout(() => ctx.close().catch(() => process.exit(0)), 3000);
      }
    } catch {}
  }, 2000);

  await new Promise((r) => ctx.on('close', r));
  clearInterval(poll);

  if (!detected) {
    err('Window was closed before a login was detected — please try again.');
    process.exit(1);
  }
  process.exit(0);
})();
