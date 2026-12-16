// Real login-state validation for platform cookies.
//
// A structurally valid Netscape cookie file is NOT proof that a login is still
// usable: cookies can be expired, scoped to another domain, lack the fields
// that identify a logged-in session, or have been invalidated by the site.
// This module therefore separates structural inspection from server-side
// verification and only returns ok:true after the site confirms the login.

const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const EMPTY_VALUE_PLACEHOLDER = '';

export const PLATFORM_COOKIE_SPECS = Object.freeze({
  bilibili: {
    loginHost: 'www.bilibili.com',
    endpoint: 'https://api.bilibili.com/x/web-interface/nav',
    verification: 'bilibili-nav',
    requiredGroups: [['SESSDATA']],
    keyNames: ['SESSDATA', 'bili_jct', 'DedeUserID']
  },
  tiktok: {
    loginHost: 'www.tiktok.com',
    endpoint: 'https://www.tiktok.com/passport/web/account/info/?aid=1988',
    verification: 'tiktok-account-info',
    requiredGroups: [['sessionid', 'sessionid_ss']],
    keyNames: ['sessionid', 'sessionid_ss', 'sid_guard', 'uid_tt']
  },
  douyin: {
    loginHost: 'www.douyin.com',
    endpoint: 'https://www.douyin.com/aweme/v1/web/user/profile/self/?aid=6383&device_platform=webapp&version_code=170400',
    verification: 'douyin-self-profile',
    requiredGroups: [['sessionid', 'sessionid_ss', 'sid_tt']],
    keyNames: ['sessionid', 'sid_tt', 'sid_guard', 'uid_tt', 'passport_csrf_token', 's_v_web_id']
  },
  xiaohongshu: {
    loginHost: 'www.xiaohongshu.com',
    endpoint: '',
    verification: '',
    requiredGroups: [['web_session']],
    keyNames: ['a1', 'web_session', 'webId', 'websectiga', 'gid']
  },
  kuaishou: {
    loginHost: 'www.kuaishou.com',
    endpoint: '',
    verification: '',
    requiredGroups: [['userId'], ['kuaishou.server_st', 'kuaishou.api_st']],
    keyNames: ['did', 'userId', 'kuaishou.server_st', 'kuaishou.api_st']
  },
  weibo: {
    loginHost: 'weibo.com',
    endpoint: '',
    verification: '',
    requiredGroups: [['SUB']],
    keyNames: ['SUB', 'SUBP', 'SRF', 'SRT', 'ALF']
  },
  instagram: {
    loginHost: 'www.instagram.com',
    endpoint: 'https://www.instagram.com/api/v1/accounts/current_user/',
    verification: 'instagram-current-user',
    requiredGroups: [['sessionid', 'sessionid_ss']],
    keyNames: ['sessionid', 'sessionid_ss', 'ds_user_id', 'csrftoken']
  },
  facebook: {
    loginHost: 'www.facebook.com',
    endpoint: 'https://www.facebook.com/settings',
    verification: 'facebook-settings-session',
    requiredGroups: [['c_user'], ['xs']],
    keyNames: ['c_user', 'xs', 'datr', 'sb']
  },
  acfun: {
    loginHost: 'www.acfun.cn',
    endpoint: 'https://www.acfun.cn/rest/pc-direct/user/userInfo',
    verification: 'acfun-user-info',
    requiredGroups: [['auth_key']],
    keyNames: ['auth_key', 'acPasstoken', 'ac_username']
  },
  twitter: {
    loginHost: 'x.com',
    endpoint: 'https://x.com/home',
    verification: 'x-home-session',
    requiredGroups: [['auth_token'], ['ct0'], ['twid']],
    keyNames: ['auth_token', 'ct0', 'twid']
  },
  pinterest: {
    loginHost: 'www.pinterest.com',
    endpoint: 'https://www.pinterest.com/resource/UserResource/get/?source_url=%2F&data=%7B%22options%22%3A%7B%22field_set_key%22%3A%22profile_me%22%7D%7D',
    verification: 'pinterest-auth-context',
    requiredGroups: [['_pinterest_sess']],
    keyNames: ['_pinterest_sess', '_auth', 'csrftoken']
  }
});

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyIdentity(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  return typeof value === 'string' ? value.trim().length > 0 : Boolean(value);
}

function normalizeCookieDomain(domain = '') {
  return String(domain || '').trim().toLowerCase();
}

function cookieDomainApplies(cookie, hostname = '') {
  const host = String(hostname || '').toLowerCase();
  const raw = normalizeCookieDomain(cookie.domain);
  const bare = raw.replace(/^\./, '');
  if (!host || !bare) return false;
  if (host === bare) return true;
  const allowsSubdomains = cookie.includeSubdomains || raw.startsWith('.');
  return allowsSubdomains && host.endsWith(`.${bare}`);
}

function cookiePathApplies(cookiePath = '/', requestPath = '/') {
  const cPath = String(cookiePath || '/');
  const rPath = String(requestPath || '/');
  if (cPath === '/' || rPath === cPath) return true;
  if (!rPath.startsWith(cPath)) return false;
  return cPath.endsWith('/') || rPath[cPath.length] === '/';
}

function parseRequestTarget(url = '') {
  const parsed = new URL(url);
  return {
    hostname: parsed.hostname.toLowerCase(),
    pathname: parsed.pathname || '/',
    secure: parsed.protocol === 'https:'
  };
}

function cookieAppliesToRequest(cookie, target) {
  if (!cookieDomainApplies(cookie, target.hostname)) return false;
  if (!cookiePathApplies(cookie.path, target.pathname)) return false;
  if (cookie.secure && !target.secure) return false;
  return true;
}

function parseNetscapeCookieText(text = '', { now = Date.now() } = {}) {
  const nowSeconds = Math.floor(now / 1000);
  const rows = [];
  let invalidLines = 0;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    let line = rawLine.replace(/\r$/, '');
    if (!line) continue;
    if (line.startsWith('#')) {
      if (/^#HttpOnly_/i.test(line)) line = line.replace(/^#HttpOnly_/i, '');
      else continue;
    }
    const parts = line.split('\t');
    if (parts.length !== 7 || !parts[0] || !parts[5] || /[\s;=]/.test(parts[5])) {
      invalidLines += 1;
      continue;
    }
    const includeSubdomains = ['TRUE', 'FALSE'].includes(String(parts[1]).toUpperCase())
      ? String(parts[1]).toUpperCase() === 'TRUE'
      : null;
    const secure = ['TRUE', 'FALSE'].includes(String(parts[3]).toUpperCase())
      ? String(parts[3]).toUpperCase() === 'TRUE'
      : null;
    const rawExpires = String(parts[4] || '0').trim();
    const numericExpires = rawExpires === '' ? 0 : Number(rawExpires);
    if (includeSubdomains === null || secure === null || !Number.isFinite(numericExpires) || numericExpires < 0) {
      invalidLines += 1;
      continue;
    }
    const expires = numericExpires > 0 ? Math.floor(numericExpires) : 0;
    rows.push({
      domain: normalizeCookieDomain(parts[0]),
      includeSubdomains,
      path: parts[2] || '/',
      secure,
      expires,
      name: parts[5],
      value: String(parts[6] ?? ''),
      expired: expires > 0 && expires <= nowSeconds
    });
  }
  return { rows, invalidLines };
}

function uniqueGroupLabels(groups = []) {
  return groups.map(group => group.join(' / '));
}

function inspectCookieTextInternal(text = '', platformId = '', { now = Date.now() } = {}) {
  const id = String(platformId || '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const spec = PLATFORM_COOKIE_SPECS[id] || null;
  const { rows, invalidLines } = parseNetscapeCookieText(text, { now });
  const target = spec?.loginHost
    ? { hostname: spec.loginHost, pathname: '/', secure: true }
    : null;
  const relevant = target ? rows.filter(row => cookieAppliesToRequest(row, target)) : [];
  const activeRelevant = relevant.filter(row => !row.expired && row.value !== EMPTY_VALUE_PLACEHOLDER);
  const expiredRelevant = relevant.filter(row => row.expired);
  const activeNames = new Set(activeRelevant.map(row => row.name));
  const expiredRelevantNames = new Set(expiredRelevant.map(row => row.name));
  const requiredGroups = spec?.requiredGroups || [];
  const missingRequiredGroups = requiredGroups.filter(group => !group.some(name => activeNames.has(name)));
  const expiredRequiredGroups = missingRequiredGroups.filter(group => group.some(name => expiredRelevantNames.has(name)));
  const keyNames = spec?.keyNames || [];
  const important = Object.fromEntries(keyNames.map(name => [name, activeNames.has(name)]));
  const missingImportant = keyNames.filter(name => !activeNames.has(name));
  const expiredImportant = missingImportant.filter(name => expiredRelevantNames.has(name));
  const summary = {
    platform: id,
    exists: rows.length > 0,
    count: rows.length,
    validLines: rows.length,
    invalidLines,
    expiredLines: rows.filter(row => row.expired).length,
    activeLines: rows.filter(row => !row.expired && row.value !== EMPTY_VALUE_PLACEHOLDER).length,
    applicableLines: relevant.length,
    activeApplicableLines: activeRelevant.length,
    domains: [...new Set(rows.map(row => row.domain))].sort(),
    names: [...new Set(rows.map(row => row.name))].sort(),
    important,
    missingImportant,
    expiredImportant,
    requiredGroups: requiredGroups.map(group => [...group]),
    missingRequired: uniqueGroupLabels(missingRequiredGroups),
    expiredRequired: uniqueGroupLabels(expiredRequiredGroups),
    verification: spec?.verification || '',
    checkedAt: new Date(now).toISOString()
  };
  return {
    id,
    spec,
    rows,
    targetUrl: spec?.endpoint || (spec?.loginHost ? `https://${spec.loginHost}/` : ''),
    summary,
    missingRequiredGroups,
    expiredRequiredGroups
  };
}

/**
 * Return only non-sensitive structural metadata. Cookie values are never
 * included in the returned object.
 */
export function inspectCookieText(text = '', platformId = '', { now = Date.now() } = {}) {
  return inspectCookieTextInternal(text, platformId, { now }).summary;
}

function makeResult(summary, state, reason, extra = {}) {
  const ok = state === 'valid';
  return {
    ...summary,
    ...extra,
    ok,
    verified: ok,
    state,
    reason
  };
}

function notifyState(summary, state, reason, extra = {}) {
  return makeResult(summary, state, reason, extra);
}

function buildCookieJar(rows, targetUrl, now) {
  const target = parseRequestTarget(targetUrl);
  const selected = new Map();
  for (const row of rows) {
    if (row.expired || row.value === EMPTY_VALUE_PLACEHOLDER) continue;
    if (!cookieAppliesToRequest(row, target)) continue;
    // Prefer the most specific domain/path when duplicate cookie names exist.
    const specificity = row.domain.replace(/^\./, '').length * 1000
      + String(row.path || '/').length
      + (row.domain.startsWith('.') ? 0 : 1);
    const previous = selected.get(row.name);
    if (!previous || specificity > previous.specificity) {
      selected.set(row.name, { row, specificity });
    }
  }
  return [...selected.values()].map(item => `${item.row.name}=${item.row.value}`).join('; ');
}

function networkReasonForPlatform(platformName = '该站点') {
  return `无法连接 ${platformName} 登录态校验接口（网络、代理或超时），本次不能确认 Cookie 是否有效。`;
}

async function fetchText(fetchImpl, url, options = {}, timeoutMs = 15000) {
  let signal;
  try {
    signal = AbortSignal.timeout(timeoutMs);
  } catch {
    signal = undefined;
  }
  try {
    const response = await fetchImpl(url, { ...options, signal });
    const text = await response.text();
    return { response, text, error: null };
  } catch (error) {
    return { response: null, text: '', error };
  }
}

function parseJsonSafe(text = '') {
  try {
    const parsed = JSON.parse(text);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRateLimitStatus(status) {
  return status === 429;
}

function isAuthenticationRejectedStatus(status) {
  return status === 401 || status === 403;
}

function getHttpStatus(response) {
  return Number(response?.status || 0);
}

function isAbortOrTimeout(error) {
  const name = String(error?.name || '');
  return name === 'AbortError' || name === 'TimeoutError' || name === 'AbortSignalTimeoutError';
}

function invalidReasonFromStructure(result) {
  if (result.summary.invalidLines > 0) {
    return `Cookie 文件有 ${result.summary.invalidLines} 条格式异常，未发起登录态校验。`;
  }
  if (result.summary.count === 0) return 'Cookie 文件中没有可用的 Netscape Cookie 条目。';
  if (result.missingRequiredGroups.length) {
    const labels = uniqueGroupLabels(result.missingRequiredGroups);
    const expiredLabels = uniqueGroupLabels(result.expiredRequiredGroups);
    if (expiredLabels.length) {
      return `登录态关键 Cookie 已过期或域名/路径不适用于目标站点：${expiredLabels.join('、')}。`;
    }
    return `缺少登录态关键 Cookie：${labels.join('、')}。`;
  }
  return '';
}

function unverifiedReasonForPlatform(id, summary) {
  const platformNames = {
    xiaohongshu: '小红书',
    kuaishou: '快手',
    weibo: '微博'
  };
  const name = platformNames[id] || id || '该站点';
  if (id === 'xiaohongshu') {
    const expired = summary.expiredImportant.length
      ? `部分辅助字段已过期（${summary.expiredImportant.join('、')}），`
      : '';
    return `${expired}关键登录 Cookie 尚未过期；但小红书登录接口要求前端签名，OnePick 当前无法可靠核验服务端登录态。仅格式与有效期正常，不能判定为有效。`;
  }
  if (id === 'kuaishou') {
    return '登录态关键字段已存在且未过期，但 OnePick 尚未接入可靠的快手账号只读校验接口；仅格式与有效期正常，不能判定为有效。';
  }
  if (id === 'weibo') {
    const expired = summary.expiredImportant.length
      ? `；辅助 Cookie ${summary.expiredImportant.join('、')} 已过期`
      : '';
    return `SUB 等基础登录字段尚未过期${expired}，但微博只读接口当前会稳定返回统一风控码 -100，无法区分登录态有效与接口风控，因此仅能标记为未验证。`;
  }
  return `${name} 的 Cookie 结构正常，但 OnePick 尚未接入可靠的账号只读校验接口，不能仅凭文件格式判定为有效。`;
}

const VERIFIERS = {
  bilibili: async ({ result, fetchImpl, timeoutMs, endpoint }) => {
    const { summary, rows, spec } = result;
    const url = endpoint || spec.endpoint;
    const target = new URL(url);
    const jar = buildCookieJar(rows, target, Date.now());
    const fetched = await fetchText(fetchImpl, url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': DESKTOP_UA,
        accept: 'application/json, text/plain, */*',
        referer: 'https://www.bilibili.com/',
        cookie: jar
      }
    }, timeoutMs);
    if (fetched.error) {
      return makeResult(summary, isAbortOrTimeout(fetched.error) ? 'unreachable' : 'unreachable', networkReasonForPlatform('Bilibili'));
    }
    const status = getHttpStatus(fetched.response);
    if (isRateLimitStatus(status) || status === 412) {
      return makeResult(summary, 'rate-limited', `Bilibili 校验接口返回风控/限流（HTTP ${status}），本次无法确认 Cookie 登录态。`, { httpStatus: status });
    }
    if (isAuthenticationRejectedStatus(status)) {
      return makeResult(summary, 'invalid', `Bilibili 拒绝了当前登录 Cookie（HTTP ${status}）。`, { httpStatus: status });
    }
    const payload = parseJsonSafe(fetched.text);
    if (!payload) {
      return makeResult(summary, 'unverified', `Bilibili 校验接口返回 HTTP ${status}，但响应不是可识别的 JSON。`, { httpStatus: status });
    }
    if (payload.code === 0 && payload.data?.isLogin === true && nonEmptyIdentity(payload.data?.mid)) {
      return makeResult(summary, 'valid', '已通过 Bilibili nav 接口真实验证，当前登录态有效。', { httpStatus: status, verification: 'bilibili-nav' });
    }
    if (payload.code === -101 || payload.data?.isLogin === false || payload.data?.mid === 0) {
      return makeResult(summary, 'invalid', `Bilibili 明确返回未登录（code ${payload.code ?? '未知'}）。`, { httpStatus: status, errorCode: payload.code ?? null });
    }
    if ([-412, -509, -799].includes(payload.code)) {
      return makeResult(summary, 'rate-limited', `Bilibili 校验接口返回限流/风控（code ${payload.code}），本次无法确认 Cookie 登录态。`, { httpStatus: status, errorCode: payload.code });
    }
    return makeResult(summary, 'unverified', `Bilibili 校验接口返回 code ${payload.code ?? '未知'}，无法确认登录态。`, { httpStatus: status, errorCode: payload.code ?? null });
  },

  tiktok: async ({ result, fetchImpl, timeoutMs, endpoint }) => {
    const { summary, rows, spec } = result;
    const url = endpoint || spec.endpoint;
    const jar = buildCookieJar(rows, new URL(url), Date.now());
    const fetched = await fetchText(fetchImpl, url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': DESKTOP_UA,
        accept: 'application/json, text/plain, */*',
        referer: 'https://www.tiktok.com/',
        cookie: jar
      }
    }, timeoutMs);
    if (fetched.error) return makeResult(summary, 'unreachable', networkReasonForPlatform('TikTok'));
    const status = getHttpStatus(fetched.response);
    if (isRateLimitStatus(status)) return makeResult(summary, 'rate-limited', 'TikTok 校验接口返回限流（HTTP 429），本次无法确认 Cookie 登录态。', { httpStatus: status });
    if (isAuthenticationRejectedStatus(status)) return makeResult(summary, 'invalid', `TikTok 拒绝了当前登录 Cookie（HTTP ${status}）。`, { httpStatus: status });
    const payload = parseJsonSafe(fetched.text);
    if (!payload) return makeResult(summary, 'unverified', `TikTok 校验接口返回 HTTP ${status}，但响应不是可识别的 JSON。`, { httpStatus: status });
    const userId = payload.data?.user_id_str || payload.data?.user_id;
    if (String(payload.message || '').toLowerCase() === 'success' && nonEmptyIdentity(userId)) {
      return makeResult(summary, 'valid', '已通过 TikTok 账户信息接口真实验证，当前登录态有效。', { httpStatus: status });
    }
    if (String(payload.message || '').toLowerCase() === 'error' || (status === 200 && payload.data && !nonEmptyIdentity(userId))) {
      return makeResult(summary, 'invalid', 'TikTok 账户信息接口明确返回未登录或会话错误。', { httpStatus: status });
    }
    return makeResult(summary, 'unverified', `TikTok 校验接口返回异常（message ${payload.message || '未知'}），无法确认登录态。`, { httpStatus: status });
  },

  douyin: async ({ result, fetchImpl, timeoutMs, endpoint }) => {
    const { summary, rows, spec } = result;
    const url = endpoint || spec.endpoint;
    const jar = buildCookieJar(rows, new URL(url), Date.now());
    const fetched = await fetchText(fetchImpl, url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': DESKTOP_UA,
        accept: 'application/json, text/plain, */*',
        referer: 'https://www.douyin.com/',
        cookie: jar
      }
    }, timeoutMs);
    if (fetched.error) return makeResult(summary, 'unreachable', networkReasonForPlatform('抖音'));
    const status = getHttpStatus(fetched.response);
    if (isRateLimitStatus(status)) return makeResult(summary, 'rate-limited', '抖音校验接口返回限流（HTTP 429），本次无法确认 Cookie 登录态。', { httpStatus: status });
    if (isAuthenticationRejectedStatus(status)) return makeResult(summary, 'invalid', `抖音拒绝了当前登录 Cookie（HTTP ${status}）。`, { httpStatus: status });
    const payload = parseJsonSafe(fetched.text);
    if (!payload) return makeResult(summary, 'unverified', `抖音校验接口返回 HTTP ${status}，但响应不是可识别的 JSON。`, { httpStatus: status });
    const user = isObject(payload.user) ? payload.user : null;
    const hasIdentity = user && nonEmptyIdentity(user.uid || user.unique_id || user.nickname || user.sec_uid || user.short_id);
    if (payload.status_code === 0 && hasIdentity) {
      return makeResult(summary, 'valid', '已通过抖音当前用户资料接口真实验证，当前登录态有效。', { httpStatus: status });
    }
    if (payload.status_code === 8 || (payload.status_code !== 0 && /未登录|登录/.test(String(payload.status_msg || payload.message || '')))) {
      return makeResult(summary, 'invalid', `抖音明确返回未登录（status_code ${payload.status_code ?? '未知'}）。`, { httpStatus: status, errorCode: payload.status_code ?? null });
    }
    return makeResult(summary, 'unverified', `抖音校验接口返回 status_code ${payload.status_code ?? '未知'}，无法确认登录态。`, { httpStatus: status, errorCode: payload.status_code ?? null });
  },

  instagram: async ({ result, fetchImpl, timeoutMs, endpoint }) => {
    const { summary, rows, spec } = result;
    const url = endpoint || spec.endpoint;
    const jar = buildCookieJar(rows, new URL(url), Date.now());
    const fetched = await fetchText(fetchImpl, url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': DESKTOP_UA,
        accept: 'application/json, text/plain, */*',
        referer: 'https://www.instagram.com/',
        'x-ig-app-id': '936619743392459',
        cookie: jar
      }
    }, timeoutMs);
    if (fetched.error) return makeResult(summary, 'unreachable', networkReasonForPlatform('Instagram'));
    const status = getHttpStatus(fetched.response);
    if (isRateLimitStatus(status)) return makeResult(summary, 'rate-limited', 'Instagram 校验接口返回限流（HTTP 429），本次无法确认 Cookie 登录态。', { httpStatus: status });
    const payload = parseJsonSafe(fetched.text);
    if (status === 401 || status === 403 || payload?.require_login === true) {
      return makeResult(summary, 'invalid', `Instagram 拒绝了当前登录 Cookie（HTTP ${status}${payload?.require_login === true ? '，要求重新登录' : ''}）。`, { httpStatus: status });
    }
    if (status === 200 && payload?.user && nonEmptyIdentity(payload.user.username || payload.user.pk || payload.user.id)) {
      return makeResult(summary, 'valid', '已通过 Instagram 当前用户接口真实验证，当前登录态有效。', { httpStatus: status });
    }
    return makeResult(summary, 'unverified', `Instagram 校验接口返回 HTTP ${status}，无法确认 Cookie 登录态。`, { httpStatus: status });
  },

  facebook: async ({ result, fetchImpl, timeoutMs, endpoint }) => {
    const { summary, rows, spec } = result;
    const url = endpoint || spec.endpoint;
    const jar = buildCookieJar(rows, new URL(url), Date.now());
    const fetched = await fetchText(fetchImpl, url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'user-agent': DESKTOP_UA,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        referer: 'https://www.facebook.com/',
        cookie: jar
      }
    }, timeoutMs);
    if (fetched.error) return makeResult(summary, 'unreachable', networkReasonForPlatform('Facebook'));
    const status = getHttpStatus(fetched.response);
    if (isRateLimitStatus(status)) return makeResult(summary, 'rate-limited', 'Facebook 校验接口返回限流（HTTP 429），本次无法确认 Cookie 登录态。', { httpStatus: status });
    let finalUrl = '';
    try { finalUrl = new URL(fetched.response?.url || url); } catch {}
    const finalPath = finalUrl?.pathname || '';
    const body = fetched.text || '';
    if (/\/checkpoint\b|challenge/i.test(finalPath)) {
      return makeResult(summary, 'unverified', 'Facebook 将请求导向安全验证/风控页，本次无法确认 Cookie 登录态。', { httpStatus: status });
    }
    if (/\/login(?:\b|\/|\.php)/i.test(finalPath)) {
      return makeResult(summary, 'invalid', 'Facebook 将当前会话重定向到登录页，登录态已失效或未登录。', { httpStatus: status });
    }
    if (status === 401 || status === 403) {
      return makeResult(summary, 'invalid', `Facebook 拒绝了当前登录 Cookie（HTTP ${status}）。`, { httpStatus: status });
    }
    const strongLoggedIn = status === 200 && /\/settings(?:\/|$)/i.test(finalPath)
      && /\b(logout|log out|sign out)\b/i.test(body);
    if (strongLoggedIn) {
      return makeResult(summary, 'valid', '已通过 Facebook 设置页会话真实验证，当前登录态有效。', { httpStatus: status });
    }
    if (status >= 500 || status === 400) {
      return makeResult(summary, 'unverified', `Facebook 校验接口返回 HTTP ${status}，无法可靠确认 Cookie 登录态。`, { httpStatus: status });
    }
    return makeResult(summary, 'unverified', `Facebook 校验页面未提供足以确认登录态的成功标志（HTTP ${status}），本次不判定为有效。`, { httpStatus: status });
  },

  acfun: async ({ result, fetchImpl, timeoutMs, endpoint }) => {
    const { summary, rows, spec } = result;
    const url = endpoint || spec.endpoint;
    const jar = buildCookieJar(rows, new URL(url), Date.now());
    const fetched = await fetchText(fetchImpl, url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': DESKTOP_UA,
        accept: 'application/json, text/plain, */*',
        referer: 'https://www.acfun.cn/',
        cookie: jar
      }
    }, timeoutMs);
    if (fetched.error) return makeResult(summary, 'unreachable', networkReasonForPlatform('AcFun'));
    const status = getHttpStatus(fetched.response);
    if (isRateLimitStatus(status)) return makeResult(summary, 'rate-limited', 'AcFun 校验接口返回限流（HTTP 429），本次无法确认 Cookie 登录态。', { httpStatus: status });
    if (isAuthenticationRejectedStatus(status)) return makeResult(summary, 'invalid', `AcFun 拒绝了当前登录 Cookie（HTTP ${status}）。`, { httpStatus: status });
    const payload = parseJsonSafe(fetched.text);
    if (!payload) return makeResult(summary, 'unverified', `AcFun 校验接口返回 HTTP ${status}，但响应不是可识别的 JSON。`, { httpStatus: status });
    if (payload.result === 0 && isObject(payload.userInfo) && nonEmptyIdentity(payload.userInfo.userId || payload.userInfo.id || payload.userInfo.username)) {
      return makeResult(summary, 'valid', '已通过 AcFun 当前用户接口真实验证，当前登录态有效。', { httpStatus: status });
    }
    if (payload.result === 21 || /未登录|请登录|登录/.test(String(payload.error_msg || ''))) {
      return makeResult(summary, 'invalid', `AcFun 明确返回未登录（result ${payload.result ?? '未知'}）。`, { httpStatus: status, errorCode: payload.result ?? null });
    }
    return makeResult(summary, 'unverified', `AcFun 校验接口返回 result ${payload.result ?? '未知'}，无法确认登录态。`, { httpStatus: status, errorCode: payload.result ?? null });
  },

  pinterest: async ({ result, fetchImpl, timeoutMs, endpoint }) => {
    const { summary, rows, spec } = result;
    const url = endpoint || spec.endpoint;
    const jar = buildCookieJar(rows, new URL(url), Date.now());
    const fetched = await fetchText(fetchImpl, url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': DESKTOP_UA,
        accept: 'application/json, text/plain, */*',
        referer: 'https://www.pinterest.com/',
        'x-pinterest-appstate': 'active',
        'x-requested-with': 'XMLHttpRequest',
        'x-pinterest-pws-handler': 'www/settings/[id]/index.js',
        cookie: jar
      }
    }, timeoutMs);
    if (fetched.error) return makeResult(summary, 'unreachable', networkReasonForPlatform('Pinterest'));
    const status = getHttpStatus(fetched.response);
    const payload = parseJsonSafe(fetched.text);
    const context = isObject(payload?.client_context) ? payload.client_context : null;
    if (isRateLimitStatus(status)) return makeResult(summary, 'rate-limited', 'Pinterest 校验接口返回限流（HTTP 429），本次无法确认 Cookie 登录态。', { httpStatus: status });
    if (context?.is_authenticated === true && nonEmptyIdentity(context.user?.id || context.user?.username)) {
      return makeResult(summary, 'valid', '已通过 Pinterest 返回的已认证用户上下文真实验证，当前登录态有效。', { httpStatus: status });
    }
    if (context?.is_authenticated === false) {
      return makeResult(summary, 'invalid', 'Pinterest 返回未认证用户上下文，当前 Cookie 不是有效登录态。', { httpStatus: status });
    }
    if (status === 401 || status === 403) {
      return makeResult(summary, 'invalid', `Pinterest 拒绝了当前登录 Cookie（HTTP ${status}）。`, { httpStatus: status });
    }
    return makeResult(summary, 'unverified', `Pinterest 校验接口返回 HTTP ${status}，未返回可识别的认证上下文，无法确认登录态。`, { httpStatus: status });
  }
};

function structuralFailureOrNull(result) {
  const reason = invalidReasonFromStructure(result);
  if (!reason) return null;
  return makeResult(result.summary, 'invalid', reason);
}

/**
 * Validate a platform's Netscape Cookie text.
 *
 * Only states returned as `valid` have been confirmed by a site-side account
 * API. `unverified` means the file passed structural/expiry/domain checks but
 * no reliable remote check exists; it is deliberately not reported as ok.
 */
export async function validatePlatformCookieText(text = '', platformId = '', {
  now = Date.now(),
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
  endpoint = ''
} = {}) {
  const result = inspectCookieTextInternal(text, platformId, { now });
  const structuralFailure = structuralFailureOrNull(result);
  if (structuralFailure) return structuralFailure;

  const id = result.id;
  const spec = result.spec;
  if (!spec) {
    return makeResult(result.summary, 'unverified', unverifiedReasonForPlatform(id, result.summary));
  }
  if (!spec.verification || typeof VERIFIERS[id] !== 'function') {
    return makeResult(result.summary, 'unverified', unverifiedReasonForPlatform(id, result.summary));
  }
  if (typeof fetchImpl !== 'function') {
    return makeResult(result.summary, 'unreachable', networkReasonForPlatform(id));
  }
  return VERIFIERS[id]({
    result,
    fetchImpl,
    timeoutMs,
    endpoint: endpoint || spec.endpoint
  });
}
