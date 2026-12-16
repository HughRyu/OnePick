import assert from 'node:assert/strict';
import { inspectCookieText, validatePlatformCookieText, PLATFORM_COOKIE_SPECS } from '../src/cookie-validation.js';

const NOW = Date.UTC(2026, 11, 16, 0, 0, 0);
const NOW_SECONDS = Math.floor(NOW / 1000);

function cookieLine({
  domain,
  name,
  value = 'placeholder-value',
  expires = NOW_SECONDS + 86400,
  path = '/',
  secure = true,
  httpOnly = false,
  includeSubdomains = true
}) {
  const line = [
    domain,
    includeSubdomains ? 'TRUE' : 'FALSE',
    path,
    secure ? 'TRUE' : 'FALSE',
    String(expires),
    name,
    value
  ].join('\t');
  return httpOnly ? `#HttpOnly_${line}` : line;
}

function cookieFile(lines = []) {
  return ['# Netscape HTTP Cookie File', ...lines].join('\n') + '\n';
}

function jsonResponse(status, payload) {
  return {
    status,
    ok: status >= 200 && status < 300,
    url: '',
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(payload)
  };
}

function htmlResponse(status, url, body = '') {
  return {
    status,
    ok: status >= 200 && status < 300,
    url,
    headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
    text: async () => body
  };
}

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`not ok - ${name}`);
    throw error;
  }
}

await test('invalid Netscape lines and wrong domains never pass as valid', async () => {
  let called = false;
  const text = cookieFile([
    cookieLine({ domain: '.bilibili.com', name: 'SESSDATA', expires: NOW_SECONDS - 60, value: 'expired-secret' }),
    cookieLine({ domain: '.bilibili.com', name: 'bili_jct', value: 'active-secret' }),
    cookieLine({ domain: '.example.com', name: 'SESSDATA', value: 'wrong-domain-secret' }),
    'this is not a cookie line'
  ]);
  const summary = inspectCookieText(text, 'bilibili', { now: NOW });
  assert.equal(summary.count, 3);
  assert.equal(summary.invalidLines, 1);
  assert.equal(summary.expiredLines, 1);
  assert.equal(summary.activeLines, 2);
  assert.equal(summary.important.SESSDATA, false);
  assert.deepEqual(summary.expiredRequired, ['SESSDATA']);
  assert.equal(JSON.stringify(summary).includes('secret'), false);

  const result = await validatePlatformCookieText(text, 'bilibili', {
    now: NOW,
    fetchImpl: async () => { called = true; throw new Error('must not fetch'); }
  });
  assert.equal(result.ok, false);
  assert.equal(result.verified, false);
  assert.equal(result.state, 'invalid');
  assert.match(result.reason, /格式异常/);
  assert.equal(called, false);
});

await test('expired or out-of-domain login markers are rejected before network', async () => {
  let called = false;
  const expired = cookieFile([
    cookieLine({ domain: '.instagram.com', name: 'sessionid', expires: NOW_SECONDS - 1 }),
    cookieLine({ domain: '.instagram.com', name: 'csrftoken' })
  ]);
  const expiredResult = await validatePlatformCookieText(expired, 'instagram', {
    now: NOW,
    fetchImpl: async () => { called = true; throw new Error('must not fetch'); }
  });
  assert.equal(expiredResult.state, 'invalid');
  assert.equal(expiredResult.ok, false);
  assert.deepEqual(expiredResult.expiredRequired, ['sessionid / sessionid_ss']);
  assert.match(expiredResult.reason, /已过期/);

  const wrongDomain = cookieFile([
    cookieLine({ domain: '.example.com', name: 'sessionid' })
  ]);
  const wrongResult = await validatePlatformCookieText(wrongDomain, 'instagram', {
    now: NOW,
    fetchImpl: async () => { called = true; throw new Error('must not fetch'); }
  });
  assert.equal(wrongResult.state, 'invalid');
  assert.match(wrongResult.reason, /缺少登录态关键 Cookie/);
  assert.equal(called, false);
});

await test('Bilibili real nav response controls validity and jar filters cookies', async () => {
  let seen = null;
  const text = cookieFile([
    cookieLine({ domain: '.bilibili.com', name: 'SESSDATA', value: 'good-session', httpOnly: true }),
    cookieLine({ domain: '.bilibili.com', name: 'bili_jct', value: 'active-csrf' }),
    cookieLine({ domain: '.bilibili.com', name: 'DedeUserID', value: '12345' }),
    cookieLine({ domain: '.bilibili.com', name: 'expired_cookie', value: 'expired-value', expires: NOW_SECONDS - 1 }),
    cookieLine({ domain: '.example.com', name: 'other_cookie', value: 'other-domain-value' })
  ]);
  const valid = await validatePlatformCookieText(text, 'bilibili', {
    now: NOW,
    fetchImpl: async (url, options) => {
      seen = { url, options };
      return jsonResponse(200, { code: 0, data: { isLogin: true, mid: 12345, uname: 'x' } });
    }
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.verified, true);
  assert.equal(valid.state, 'valid');
  assert.match(seen.options.headers.cookie, /SESSDATA=good-session/);
  assert.doesNotMatch(seen.options.headers.cookie, /expired_cookie|other_cookie/);

  const notLoggedIn = await validatePlatformCookieText(text, 'bilibili', {
    now: NOW,
    fetchImpl: async () => jsonResponse(200, { code: -101, data: { isLogin: false, mid: 0 } })
  });
  assert.equal(notLoggedIn.ok, false);
  assert.equal(notLoggedIn.state, 'invalid');
  assert.match(notLoggedIn.reason, /未登录/);
});

await test('TikTok requires an identified account and supports #HttpOnly_ rows', async () => {
  let cookieHeader = '';
  const text = cookieFile([
    cookieLine({ domain: '.tiktok.com', name: 'sessionid', value: 'tiktok-session', httpOnly: true }),
    cookieLine({ domain: '.tiktok.com', name: 'sessionid_ss', value: 'tiktok-session-ss' })
  ]);
  const valid = await validatePlatformCookieText(text, 'tiktok', {
    now: NOW,
    fetchImpl: async (_url, options) => {
      cookieHeader = options.headers.cookie || '';
      return jsonResponse(200, { message: 'success', data: { user_id: 123, user_id_str: '123' } });
    }
  });
  assert.equal(valid.state, 'valid');
  assert.equal(valid.ok, true);
  assert.ok(cookieHeader.includes('sessionid=tiktok-session'));

  const rejected = await validatePlatformCookieText(text, 'tiktok', {
    now: NOW,
    fetchImpl: async () => jsonResponse(200, { message: 'error', data: {} })
  });
  assert.equal(rejected.state, 'invalid');
  assert.equal(rejected.ok, false);
});

await test('Douyin uses self-profile identity and rejects status_code 8', async () => {
  const text = cookieFile([
    cookieLine({ domain: '.douyin.com', name: 'sessionid', value: 'dy-session' }),
    cookieLine({ domain: '.www.douyin.com', name: 'sid_tt', value: 'dy-ss' })
  ]);
  const valid = await validatePlatformCookieText(text, 'douyin', {
    now: NOW,
    fetchImpl: async () => jsonResponse(200, { status_code: 0, user: { uid: '123', nickname: 'someone' } })
  });
  assert.equal(valid.state, 'valid');
  assert.equal(valid.ok, true);

  const rejected = await validatePlatformCookieText(text, 'douyin', {
    now: NOW,
    fetchImpl: async () => jsonResponse(200, { status_code: 8, status_msg: '用户未登录' })
  });
  assert.equal(rejected.state, 'invalid');
  assert.equal(rejected.ok, false);
});

await test('Instagram verifies current user and rejects server 401', async () => {
  const text = cookieFile([
    cookieLine({ domain: '.instagram.com', name: 'sessionid', value: 'ig-session' }),
    cookieLine({ domain: '.instagram.com', name: 'ds_user_id', value: '123' })
  ]);
  const valid = await validatePlatformCookieText(text, 'instagram', {
    now: NOW,
    fetchImpl: async () => jsonResponse(200, { user: { username: 'someone', pk: '123' } })
  });
  assert.equal(valid.state, 'valid');
  assert.equal(valid.ok, true);

  const rejected = await validatePlatformCookieText(text, 'instagram', {
    now: NOW,
    fetchImpl: async () => jsonResponse(401, { require_login: true, message: 'login required' })
  });
  assert.equal(rejected.state, 'invalid');
  assert.equal(rejected.ok, false);
});

await test('AcFun accepts result 0 with userInfo and rejects result 21', async () => {
  const text = cookieFile([
    cookieLine({ domain: '.acfun.cn', name: 'auth_key', value: 'ac-session' }),
    cookieLine({ domain: '.acfun.cn', name: 'acPasstoken', value: 'ac-token' }),
    cookieLine({ domain: '.acfun.cn', name: 'ac_username', value: 'encoded' })
  ]);
  const valid = await validatePlatformCookieText(text, 'acfun', {
    now: NOW,
    fetchImpl: async () => jsonResponse(200, { result: 0, userInfo: { userId: 123, username: 'someone' } })
  });
  assert.equal(valid.state, 'valid');
  assert.equal(valid.ok, true);

  const rejected = await validatePlatformCookieText(text, 'acfun', {
    now: NOW,
    fetchImpl: async () => jsonResponse(200, { result: 21, error_msg: '未登录' })
  });
  assert.equal(rejected.state, 'invalid');
  assert.equal(rejected.ok, false);
});

await test('Pinterest uses authenticated client_context even when resource endpoint is 404', async () => {
  const text = cookieFile([
    cookieLine({ domain: '.pinterest.com', name: '_pinterest_sess', value: 'pin-session' }),
    cookieLine({ domain: '.pinterest.com', name: '_auth', value: '1' })
  ]);
  const valid = await validatePlatformCookieText(text, 'pinterest', {
    now: NOW,
    fetchImpl: async () => jsonResponse(404, {
      resource_response: { status: 'failure' },
      client_context: { is_authenticated: true, user: { id: '123', username: 'someone' } }
    })
  });
  assert.equal(valid.state, 'valid');
  assert.equal(valid.ok, true);

  const rejected = await validatePlatformCookieText(text, 'pinterest', {
    now: NOW,
    fetchImpl: async () => jsonResponse(404, {
      resource_response: { status: 'failure' },
      client_context: { is_authenticated: false, user: null }
    })
  });
  assert.equal(rejected.state, 'invalid');
  assert.equal(rejected.ok, false);
});

await test('Facebook distinguishes login redirect, verified settings, and blocked 400', async () => {
  const text = cookieFile([
    cookieLine({ domain: '.facebook.com', name: 'c_user', value: '123' }),
    cookieLine({ domain: '.facebook.com', name: 'xs', value: 'fb-session' })
  ]);
  const loginRedirect = await validatePlatformCookieText(text, 'facebook', {
    now: NOW,
    fetchImpl: async () => htmlResponse(200, 'https://www.facebook.com/login/?next=x', '<form>login</form>')
  });
  assert.equal(loginRedirect.state, 'invalid');
  assert.equal(loginRedirect.ok, false);

  const verified = await validatePlatformCookieText(text, 'facebook', {
    now: NOW,
    fetchImpl: async () => htmlResponse(200, 'https://www.facebook.com/settings', '<a href="/logout">Log out</a>')
  });
  assert.equal(verified.state, 'valid');
  assert.equal(verified.ok, true);

  const blocked = await validatePlatformCookieText(text, 'facebook', {
    now: NOW,
    fetchImpl: async () => htmlResponse(400, 'https://www.facebook.com/settings', 'bad request')
  });
  assert.equal(blocked.state, 'unverified');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.verified, false);
});

await test('Xiaohongshu, Kuaishou, and Weibo never report structural checks as valid', async () => {
  let called = false;
  const mustNotFetch = async () => { called = true; throw new Error('must not fetch'); };

  const xhs = cookieFile([
    cookieLine({ domain: '.xiaohongshu.com', name: 'web_session', value: 'xhs-session' }),
    cookieLine({ domain: '.xiaohongshu.com', name: 'a1', value: 'xhs-a1' }),
    cookieLine({ domain: '.xiaohongshu.com', name: 'websectiga', value: 'old', expires: NOW_SECONDS - 10 })
  ]);
  const xhsResult = await validatePlatformCookieText(xhs, 'xiaohongshu', { now: NOW, fetchImpl: mustNotFetch });
  assert.equal(xhsResult.state, 'unverified');
  assert.equal(xhsResult.ok, false);
  assert.equal(xhsResult.verified, false);
  assert.deepEqual(xhsResult.expiredImportant, ['websectiga']);
  assert.match(xhsResult.reason, /不能判定为有效/);

  const kuaishouGuest = cookieFile([
    cookieLine({ domain: '.kuaishou.com', name: 'did', value: 'device' }),
    cookieLine({ domain: '.kuaishou.com', name: 'clientid', value: 'guest' })
  ]);
  const kuaishouGuestResult = await validatePlatformCookieText(kuaishouGuest, 'kuaishou', { now: NOW, fetchImpl: mustNotFetch });
  assert.equal(kuaishouGuestResult.state, 'invalid');
  assert.equal(kuaishouGuestResult.ok, false);
  assert.match(kuaishouGuestResult.reason, /缺少登录态关键 Cookie/);

  const kuaishouLogin = cookieFile([
    cookieLine({ domain: '.kuaishou.com', name: 'userId', value: '123' }),
    cookieLine({ domain: '.kuaishou.com', name: 'kuaishou.server_st', value: 'session' })
  ]);
  const kuaishouLoginResult = await validatePlatformCookieText(kuaishouLogin, 'kuaishou', { now: NOW, fetchImpl: mustNotFetch });
  assert.equal(kuaishouLoginResult.state, 'unverified');
  assert.equal(kuaishouLoginResult.ok, false);

  const weibo = cookieFile([
    cookieLine({ domain: '.weibo.com', name: 'SUB', value: 'weibo-session' }),
    cookieLine({ domain: '.weibo.com', name: 'SUBP', value: 'weibo-session-p' }),
    cookieLine({ domain: '.weibo.com', name: 'ALF', value: 'expired', expires: NOW_SECONDS - 10 })
  ]);
  const weiboResult = await validatePlatformCookieText(weibo, 'weibo', { now: NOW, fetchImpl: mustNotFetch });
  assert.equal(weiboResult.state, 'unverified');
  assert.equal(weiboResult.ok, false);
  assert.deepEqual(weiboResult.expiredImportant, ['ALF']);

  const expiredWeibo = cookieFile([
    cookieLine({ domain: '.weibo.com', name: 'SUB', value: 'expired', expires: NOW_SECONDS - 10 })
  ]);
  const expiredWeiboResult = await validatePlatformCookieText(expiredWeibo, 'weibo', { now: NOW, fetchImpl: mustNotFetch });
  assert.equal(expiredWeiboResult.state, 'invalid');
  assert.equal(called, false);
});

await test('Twitter summary counts only X cookies applicable to x.com', async () => {
  const text = cookieFile([
    cookieLine({ domain: '.x.com', name: 'auth_token', value: 'x-auth' }),
    cookieLine({ domain: '.x.com', name: 'ct0', value: 'x-csrf' }),
    cookieLine({ domain: '.x.com', name: 'twid', value: 'u%3D1' }),
    cookieLine({ domain: '.twitter.com', name: 'guest_id', value: 'legacy-guest' })
  ]);
  const summary = inspectCookieText(text, 'twitter', { now: NOW });
  assert.equal(summary.count, 4);
  assert.equal(summary.applicableLines, 3);
  assert.equal(summary.activeApplicableLines, 3);
  assert.deepEqual(summary.missingRequired, []);
  assert.equal(summary.important.auth_token, true);
  assert.equal(summary.important.twid, true);
  assert.equal(summary.verification, 'x-home-session');
  assert.equal(JSON.stringify(summary).includes('x-auth'), false);
});

await test('timeouts, rate limits, and unknown platforms are not reported as valid', async () => {
  const text = cookieFile([
    cookieLine({ domain: '.bilibili.com', name: 'SESSDATA', value: 'session' })
  ]);
  const timeout = await validatePlatformCookieText(text, 'bilibili', {
    now: NOW,
    timeoutMs: 1,
    fetchImpl: async () => { throw new DOMException('timed out', 'TimeoutError'); }
  });
  assert.equal(timeout.state, 'unreachable');
  assert.equal(timeout.ok, false);
  assert.equal(timeout.verified, false);

  const limited = await validatePlatformCookieText(text, 'bilibili', {
    now: NOW,
    fetchImpl: async () => jsonResponse(429, { message: 'rate limited' })
  });
  assert.equal(limited.state, 'rate-limited');
  assert.equal(limited.ok, false);

  const generic = cookieFile([
    cookieLine({ domain: '.example.com', name: 'anything', value: 'value' })
  ]);
  const genericResult = await validatePlatformCookieText(generic, 'example', {
    now: NOW,
    fetchImpl: async () => { throw new Error('must not fetch'); }
  });
  assert.equal(genericResult.state, 'unverified');
  assert.equal(genericResult.ok, false);
  assert.equal(genericResult.verified, false);
});

await test('every configured verifier is explicitly declared', async () => {
  for (const [platform, spec] of Object.entries(PLATFORM_COOKIE_SPECS)) {
    assert.ok(spec.loginHost, `${platform} must define loginHost`);
    assert.ok(Array.isArray(spec.requiredGroups) && spec.requiredGroups.length > 0, `${platform} must define requiredGroups`);
    assert.ok(Array.isArray(spec.keyNames) && spec.keyNames.length > 0, `${platform} must define keyNames`);
    if (!spec.verification) {
      assert.equal(spec.endpoint, '');
    }
  }
});

console.log(`\n${passed} cookie validation tests passed.`);
