'use strict';

// How each platform's login is recognised and checked. A session cookie can exist
// before a login is finished (a security code, "Was this you?"), so a session only
// counts once the platform's inbox opens without sending the browser to a login page.
const SITES = {
  instagram: {
    name: 'Instagram',
    url: 'https://www.instagram.com/',
    cookie: 'sessionid',
    domain: 'instagram.com',
    check: 'https://www.instagram.com/direct/inbox/',
    loggedOut: /accounts\/login|challenge|two_factor|checkpoint|suspended/
  },
  facebook: {
    name: 'Facebook',
    url: 'https://www.facebook.com/',
    cookie: 'c_user',
    domain: 'facebook.com',
    check: 'https://www.facebook.com/messages/',
    loggedOut: /\/login|checkpoint|two_step|recover/
  }
};

function parsePlatform(argv = process.argv.slice(2)) {
  const idx = argv.indexOf('--platform');
  const p = idx !== -1 ? argv[idx + 1] : 'instagram';
  return SITES[p] ? p : 'instagram';
}

async function hasSessionCookie(ctx, site) {
  const cookies = await ctx.cookies(site.url);
  return cookies.some((c) => c.name === site.cookie && c.domain.includes(site.domain));
}

/** Opens the inbox in `page`; true when it stays there instead of going to a login page. */
async function sessionWorks(page, site) {
  await page.goto(site.check, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2500);
  return !site.loggedOut.test(page.url());
}

module.exports = { SITES, parsePlatform, hasSessionCookie, sessionWorks };
