import { buildParseResponse, normalizeParsePreferences, parseWithYtDlp } from './shared.js';
import { ytdlpDownloadExtraArgs } from './ytdlp-platforms.js';
import { withRuntimeCookieArgs } from '../youtube-cookie-store.js';

export function extractTwitterStatusId(url = '') {
  const text = String(url || '');
  const patterns = [
    /\/(?:status|statuses)\/(\d{8,})/i,
    /[?&](?:tweet_id|id)=(\d{8,})/i
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[1];
  }
  return '';
}

function isProfileOrHome(url = '') {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/+$/g, '');
    if (!path || path === '/') return true;
    return /^\/[^/]+$/i.test(path) && !extractTwitterStatusId(url);
  } catch {
    return false;
  }
}

function isLoginOrChallenge(url = '') {
  return /\/(?:login|account\/access|i\/flow\/login|i\/flow\/signup)|captcha|challenge|verify/i.test(String(url || ''));
}

function safeFilename(title, ext = 'mp4') {
  return `${title || 'twitter-video'}`.replace(/[\\/:*?"<>|\n\r]+/g, '_').slice(0, 80) + `.${ext}`;
}

function summarizeTweetText(text = '', fallback = '') {
  return String(text || fallback || 'twitter-video').replace(/https?:\/\/\S+/g, '').trim().slice(0, 80) || fallback || 'twitter-video';
}

function pickBestMp4Variant(variants = [], preferences = {}) {
  const mp4 = variants
    .filter(item => item?.url && /video\/mp4/i.test(item.content_type || item.contentType || ''))
    .map(item => ({ ...item, bitrate: Number(item.bitrate || 0) }))
    .sort((a, b) => b.bitrate - a.bitrate);
  if (!mp4.length) return null;
  // Syndication only reports bitrate, not a stable height ladder. Preserve the
  // best playable MP4 for named heights; `worst` deliberately picks the lowest bitrate.
  if (preferences?.quality === 'worst') return mp4[mp4.length - 1];
  return mp4[0];
}

function twitterPreferenceError(preferences = {}) {
  if (preferences?.mode === 'audio') {
    const error = new Error('X/Twitter 专用解析当前仅支持视频和图片下载，不支持单独提取音频。');
    error.statusCode = 422;
    throw error;
  }
}

function extractMediaDetails(payload = {}, preferences = {}, engine = 'twitter-syndication') {
  const details = [
    ...(Array.isArray(payload.mediaDetails) ? payload.mediaDetails : []),
    ...(Array.isArray(payload.photos) ? payload.photos : [])
  ];
  const title = summarizeTweetText(payload.text, payload.id_str || payload.id || 'twitter-media');
  const items = [];
  for (const [index, media] of details.entries()) {
    const type = String(media.type || '').toLowerCase();
    const variants = media.video_info?.variants || media.videoInfo?.variants || media.variants || [];
    const best = pickBestMp4Variant(variants, preferences);
    if (best?.url) {
      items.push({
        type: 'video',
        url: best.url,
        filename: safeFilename(`${title}-${index + 1}`, 'mp4'),
        ext: 'mp4',
        formatId: `twitter-syndication-${best.bitrate || 'mp4'}`,
        width: media.original_info?.width || media.originalInfo?.width || null,
        height: media.original_info?.height || media.originalInfo?.height || null,
        filesize: null,
        quality: best.bitrate ? `${Math.round(best.bitrate / 1000)}kbps` : ''
      });
      continue;
    }
    const imageUrl = media.media_url_https || media.mediaUrlHttps || media.url || '';
    if (imageUrl && (type === 'photo' || /pbs\.twimg\.com/i.test(imageUrl))) {
      items.push({
        type: 'image',
        url: imageUrl,
        filename: safeFilename(`${title}-${index + 1}`, 'jpg'),
        ext: 'jpg',
        formatId: 'twitter-syndication-image',
        width: media.original_info?.width || media.originalInfo?.width || null,
        height: media.original_info?.height || media.originalInfo?.height || null,
        filesize: null
      });
    }
  }
  return {
    engine,
    preferences,
    title,
    author: payload.user?.name || payload.user?.screen_name || payload.user?.screenName || '',
    cover: items.find(item => item.type === 'image')?.url || details.find(item => item.media_url_https)?.media_url_https || '',
    duration: null,
    webpageUrl: payload.url || '',
    items
  };
}

function extractVxTwitterDetails(payload = {}, preferences = {}) {
  const title = summarizeTweetText(payload.text, payload.tweetID || 'twitter-media');
  const extended = Array.isArray(payload.media_extended) ? payload.media_extended : [];
  const directUrls = Array.isArray(payload.mediaURLs) ? payload.mediaURLs : [];
  const items = [];
  for (const [index, media] of extended.entries()) {
    const mediaUrl = media.url || directUrls[index] || '';
    if (!mediaUrl) continue;
    const isImage = String(media.type || '').toLowerCase() === 'image' || /pbs\.twimg\.com/i.test(mediaUrl);
    const ext = isImage ? 'jpg' : 'mp4';
    items.push({
      type: isImage ? 'image' : 'video',
      url: mediaUrl,
      filename: safeFilename(`${title}-${index + 1}`, ext),
      ext,
      formatId: `twitter-vxtwitter-${media.type || ext}`,
      width: media.size?.width || null,
      height: media.size?.height || null,
      filesize: null,
      quality: media.size?.height ? `${media.size.height}p` : ''
    });
  }
  if (!items.length) {
    for (const [index, mediaUrl] of directUrls.entries()) {
      const isImage = /pbs\.twimg\.com/i.test(mediaUrl);
      const ext = isImage ? 'jpg' : 'mp4';
      items.push({
        type: isImage ? 'image' : 'video',
        url: mediaUrl,
        filename: safeFilename(`${title}-${index + 1}`, ext),
        ext,
        formatId: `twitter-vxtwitter-${ext}`,
        width: null,
        height: null,
        filesize: null,
        quality: ''
      });
    }
  }
  return {
    engine: 'twitter-vxtwitter',
    preferences,
    title,
    author: payload.user_name || payload.user_screen_name || '',
    cover: extended.find(item => item.thumbnail_url)?.thumbnail_url || '',
    duration: extended.find(item => item.duration_millis)?.duration_millis ? Math.round(Number(extended.find(item => item.duration_millis).duration_millis) / 1000) : null,
    webpageUrl: payload.tweetURL || '',
    items
  };
}

function twitterDiagnosticHint(message = '') {
  const text = String(message || '');
  if (/login|sign in|authentication|unauthorized|forbidden|private|protected|not authorized|HTTP 401|HTTP 403/i.test(text)) {
    return 'X/Twitter 会先尝试匿名媒体接口，再使用已配置的 Cookie 访问原生接口；请检查登录态、账户访问权限及代理出口。';
  }
  if (/not found|404|unavailable|does not exist|No video|empty/i.test(text)) {
    return '请确认这是包含视频或图片的公开推文链接，不是用户主页、已删除推文或私密/受保护内容。';
  }
  if (/rate limit|too many requests|429/i.test(text)) return 'X/Twitter 返回限流。建议等待或更换代理出口后重试。';
  return '请确认推文包含公开媒体且代理出口可访问 X/Twitter；该专用解析器不会向第三方端点转发账户 Cookie。';
}

function twitterSyndicationToken(statusId = '') {
  return ((Number(statusId) / 1e15) * Math.PI).toString(36).replace(/0+|\./g, '');
}

async function fetchSyndicationTweet(statusId) {
  const token = twitterSyndicationToken(statusId);
  const endpoint = `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(statusId)}&lang=zh-cn&token=${encodeURIComponent(token)}`;
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    'Accept': 'application/json,text/plain,*/*',
    'Referer': 'https://platform.twitter.com/'
  };
  // The syndication endpoint is public. Never forward X account cookies to
  // a separate twimg.com registrable domain.
  const response = await fetch(endpoint, { redirect: 'follow', headers });
  const text = await response.text();
  if (!response.ok) throw new Error(`syndication HTTP ${response.status}`);
  try { return JSON.parse(text); } catch { throw new Error('syndication did not return JSON'); }
}

async function fetchVxTwitterTweet(url, statusId) {
  let screenName = '';
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split('/').filter(Boolean);
    screenName = parts[0] || '';
  } catch {}
  const path = screenName ? `${encodeURIComponent(screenName)}/status/${encodeURIComponent(statusId)}` : `i/status/${encodeURIComponent(statusId)}`;
  const endpoint = `https://api.vxtwitter.com/${path}`;
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    'Accept': 'application/json,text/plain,*/*'
  };
  const response = await fetch(endpoint, { redirect: 'follow', headers });
  const text = await response.text();
  if (!response.ok) throw new Error(`vxtwitter HTTP ${response.status}`);
  try { return JSON.parse(text); } catch { throw new Error('vxtwitter did not return JSON'); }
}

function twitterCookieAuthFailure(error) {
  return /Could not authenticate you|not authorized|unauthorized|HTTP Error 401|HTTP Error 403/i.test(String(error?.message || error || ''));
}

// X only renders the logged-in viewer state on its authenticated home page.
const TWITTER_SESSION_URL = 'https://x.com/home';
const TWITTER_COOKIE_REQUIRED_NAMES = ['auth_token', 'ct0', 'twid'];

function twitterCookieDomainApplies(domain = '', host = 'x.com') {
  const value = String(domain || '').trim().replace(/^\./, '').toLowerCase();
  return Boolean(value) && (host === value || host.endsWith(`.${value}`));
}

function twitterCookiePathApplies(cookiePath = '', requestPath = '/home') {
  const value = String(cookiePath || '/');
  return requestPath === value || requestPath.startsWith(value.endsWith('/') ? value : `${value}/`);
}

function twitterCookieRows(text = '') {
  const rows = [];
  let invalidLines = 0;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    if (!rawLine) continue;
    const line = rawLine.startsWith('#HttpOnly_') ? rawLine.slice('#HttpOnly_'.length) : rawLine;
    if (line.startsWith('#')) continue;
    const parts = line.split('\t');
    if (parts.length !== 7 || !parts[5]) {
      invalidLines += 1;
      continue;
    }
    const expires = Number(parts[4]);
    rows.push({
      domain: parts[0],
      path: parts[2],
      expires: Number.isFinite(expires) ? expires : 0,
      name: parts[5],
      value: String(parts[6] ?? '')
    });
  }
  return { rows, invalidLines };
}

function twitterApiCookieCandidates(text = '', now = Date.now()) {
  const { rows, invalidLines } = twitterCookieRows(text);
  const nowSeconds = now / 1000;
  const applicable = rows.filter(row =>
    twitterCookieDomainApplies(row.domain) && twitterCookiePathApplies(row.path));
  const usable = applicable.filter(row => !(row.expires > 0 && row.expires <= nowSeconds) && row.value !== '');
  return { rows, invalidLines, applicable, usable };
}

/**
 * Validate the X login represented by a Netscape cookie file against X's own
 * authenticated home page. Structural checks never count as "valid": only a
 * response carrying X's server-rendered logged-in viewer confirms the session.
 *
 * X's old v1.1 REST probe (api.x.com/1.1/account/settings.json) now returns
 * HTTP 404 / code 34 even for a valid login, so it must not be used as a
 * login-state check. X only renders `viewerId` and `viewerScreenName` on the
 * home page when auth_token is accepted; anonymous requests land on "/" with
 * no viewer markers.
 */
export async function validateTwitterCookieText(text = '', {
  now = Date.now(),
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
  endpoint = TWITTER_SESSION_URL
} = {}) {
  const nowSeconds = Math.floor(now / 1000);
  const { rows, invalidLines, applicable, usable } = twitterApiCookieCandidates(text, now);
  const names = new Set(usable.map(row => row.name));
  const expiredNames = new Set(applicable.filter(row => row.expires > 0 && row.expires <= nowSeconds).map(row => row.name));
  const missingImportant = TWITTER_COOKIE_REQUIRED_NAMES.filter(name => !names.has(name));
  const expiredImportant = missingImportant.filter(name => expiredNames.has(name));
  const base = {
    count: rows.length,
    validLines: rows.length,
    invalidLines,
    expiredLines: rows.filter(row => row.expires > 0 && row.expires <= nowSeconds).length,
    activeLines: rows.filter(row => !(row.expires > 0 && row.expires <= nowSeconds) && row.value !== '').length,
    applicableLines: applicable.length,
    activeApplicableLines: usable.length,
    domains: [...new Set(rows.map(row => row.domain))].sort(),
    names: [...names].sort(),
    important: Object.fromEntries(TWITTER_COOKIE_REQUIRED_NAMES.map(name => [name, names.has(name)])),
    missingImportant,
    expiredImportant,
    verification: 'x-home-session',
    checkedAt: new Date(now).toISOString()
  };
  const structural = {
    ...base,
    ok: false,
    verified: false,
    state: 'invalid',
    reason: invalidLines > 0
      ? `Cookie 文件有 ${invalidLines} 条格式异常，未发起登录态校验。`
      : `缺少有效的 X 登录 Cookie：${missingImportant.join(', ')}。`
  };
  if (invalidLines > 0 || missingImportant.length) return structural;

  // A browser sends only cookies whose domain/path match x.com/home. Prefer
  // the more specific duplicate when the same name exists on host-only and
  // parent domains. Cookies scoped only to twitter.com are not sent to x.com.
  const selected = new Map();
  for (const row of usable) {
    const specificity = row.domain.replace(/^\./, '').length * 1000 + row.path.length;
    const previous = selected.get(row.name);
    if (!previous || specificity > previous.specificity) selected.set(row.name, { ...row, specificity });
  }
  const jar = [...selected.values()].map(row => `${row.name}=${row.value}`).join('; ');
  const headers = {
    'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'referer': 'https://x.com/',
    'cookie': jar
  };
  let response;
  let rawBody = '';
  try {
    response = await fetchImpl(endpoint, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs)
    });
    rawBody = await response.text();
  } catch {
    return {
      ...base,
      ok: false,
      verified: false,
      state: 'unreachable',
      reason: '无法连接 X 登录态校验页面（网络或代理超时），本次不能确认 Cookie 是否有效。'
    };
  }

  const status = Number(response.status || 0);
  let finalUrl;
  try {
    finalUrl = new URL(response.url || endpoint);
  } catch {
    finalUrl = new URL(endpoint);
  }
  const finalHost = finalUrl.hostname.toLowerCase();
  const finalPath = finalUrl.pathname || '/';
  const isXHost = finalHost === 'x.com' || finalHost.endsWith('.x.com')
    || finalHost === 'twitter.com' || finalHost.endsWith('.twitter.com');
  // X embeds escaped JSON in the SSR page: \"viewerId\":\"...\",\"viewerScreenName\":\"...\".
  // Anonymous and challenge responses do not contain either marker.
  const viewerIdMatch = rawBody.match(/\\?"viewerId\\?"\s*:\s*\\?"([^"\\]+)/);
  const viewerScreenNameMatch = rawBody.match(/\\?"viewerScreenName\\?"\s*:\s*\\?"([^"\\]+)/);
  const hasViewer = Boolean(viewerIdMatch?.[1]?.trim() && viewerScreenNameMatch?.[1]?.trim());

  if (status === 429) {
    return {
      ...base,
      ok: false,
      verified: false,
      state: 'rate-limited',
      httpStatus: status,
      reason: 'X 校验页面返回限流（HTTP 429），本次无法确认 Cookie 登录态，请稍后重试。'
    };
  }
  if (status === 401 || status === 403) {
    return {
      ...base,
      ok: false,
      verified: false,
      state: 'invalid',
      httpStatus: status,
      reason: `X 拒绝了当前登录 Cookie（HTTP ${status}）。该快照中的 X 登录态已失效。`
    };
  }
  if (status >= 200 && status < 300 && isXHost && hasViewer) {
    return {
      ...base,
      ok: true,
      verified: true,
      state: 'valid',
      httpStatus: status,
      reason: '已通过 X 已登录首页会话真实验证，当前登录态有效。'
    };
  }
  const loggedOutPath = finalPath === '/'
    || /^\/(?:i\/flow\/login|i\/flow\/signup|i\/jf\/onboarding|login|account\/access)\b/i.test(finalPath);
  if (status >= 200 && status < 300 && isXHost && loggedOutPath) {
    return {
      ...base,
      ok: false,
      verified: false,
      state: 'invalid',
      httpStatus: status,
      reason: 'X 未返回已登录会话（被重定向到未登录首页或登录入口），该快照中的 X 登录态已失效。'
    };
  }
  if (status >= 200 && status < 300 && isXHost) {
    return {
      ...base,
      ok: false,
      verified: false,
      state: 'unverified',
      httpStatus: status,
      reason: 'X 首页响应中未包含已登录会话标记，无法确认 Cookie 登录态。'
    };
  }
  return {
    ...base,
    ok: false,
    verified: false,
    state: 'unknown',
    httpStatus: status,
    reason: `X 校验页面返回 HTTP ${status}，无法确认 Cookie 登录态。`
  };
}


export async function parseTwitter({ url, platform, preferences, parseYtDlp = parseWithYtDlp } = {}) {
  const resolvedPreferences = normalizeParsePreferences(preferences);
  twitterPreferenceError(resolvedPreferences);
  const statusId = extractTwitterStatusId(url);
  if (isLoginOrChallenge(url)) {
    const error = new Error('X/Twitter 链接指向登录/验证页。请粘贴具体推文链接，或配置 X/Twitter Cookie 后再解析。');
    error.statusCode = 422;
    throw error;
  }
  if (!statusId && isProfileOrHome(url)) {
    const error = new Error('这是 X/Twitter 主页/用户页链接，不是单条推文。请粘贴 /status/<id> 推文链接。');
    error.statusCode = 422;
    throw error;
  }
  if (!statusId) {
    const error = new Error('没有识别到 X/Twitter 推文 ID。请粘贴 /status/<id> 推文链接。');
    error.statusCode = 422;
    throw error;
  }

  const syndicationErrors = [];
  let anonymous = true;
  let parsed = null;
  try {
    const payload = await fetchSyndicationTweet(statusId);
    parsed = extractMediaDetails(payload, resolvedPreferences, 'twitter-syndication');
    if (!parsed.items.length) syndicationErrors.push('syndication: empty media details');
  } catch (error) {
    syndicationErrors.push(`syndication: ${error.message}`);
  }

  if (!parsed?.items.length) {
    try {
      const payload = await fetchVxTwitterTweet(url, statusId);
      parsed = extractVxTwitterDetails(payload, resolvedPreferences);
    } catch (error) {
      syndicationErrors.push(`vxtwitter: ${error.message}`);
    }
  }

  if (!parsed?.items.length) {
    try {
      // Existing account cookies are confined to yt-dlp's domain-scoped jar;
      // neither anonymous adapter receives them. Use a disposable copy because
      // yt-dlp writes its cookie jar on exit. Explicit graphql is essential:
      // api=syndication overwrites even a successful authenticated GraphQL result.
      await withRuntimeCookieArgs('twitter', async cookieArgs => {
        const args = [...ytdlpDownloadExtraArgs('twitter', cookieArgs.length > 0), ...cookieArgs];
        try {
          parsed = await parseYtDlp(url, args, resolvedPreferences, 'twitter');
          if (parsed?.items?.length) anonymous = !cookieArgs.length;
        } catch (cookieError) {
          if (!cookieArgs.length || !twitterCookieAuthFailure(cookieError)) throw cookieError;
          const anonymousArgs = ytdlpDownloadExtraArgs('twitter', false);
          parsed = await parseYtDlp(url, anonymousArgs, resolvedPreferences, 'twitter');
          if (parsed?.items?.length) anonymous = true;
        }
      });

      if (parsed?.items?.length) {
        const filenameFor = (item, index) => item?.filename || `twitter-${index + 1}.${item?.ext || 'mp4'}`;
        parsed = {
          ...parsed,
          items: parsed.items.map((item, index) => ({
            ...item,
            sourceUrl: url,
            url: `/api/ytdlp-download?source=${encodeURIComponent(url)}&filename=${encodeURIComponent(filenameFor(item, index))}&mode=${encodeURIComponent(resolvedPreferences.mode)}&quality=${encodeURIComponent(resolvedPreferences.quality)}`
          }))
        };
      }
    } catch (error) {
      syndicationErrors.push(`yt-dlp: ${error.message}`);
    }
  }

  if (!parsed?.items.length) {
    const reason = syndicationErrors.join('; ') || 'empty media details';
    const wrapped = new Error(`X/Twitter 暂未解析成功。${twitterDiagnosticHint(reason)}诊断：${reason}`);
    wrapped.statusCode = 422;
    throw wrapped;
  }

  return buildParseResponse({
    parsed: { ...parsed, webpageUrl: parsed.webpageUrl || url },
    platform,
    sourceUrl: url,
    resolvedUrl: url,
    extra: { statusId, parser: 'twitter', anonymous }
  });
}

