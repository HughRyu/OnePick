import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectPlatform, listSupportedPlatforms, parseMedia } from '../src/parsers/index.js';
import { ytdlpDownloadExtraArgs } from '../src/parsers/ytdlp-platforms.js';
import { extractTwitterStatusId, parseTwitter, validateTwitterCookieText } from '../src/parsers/twitter.js';
assert.ok(ytdlpDownloadExtraArgs('twitter').includes('twitter:api=syndication'), 'anonymous download retains syndication');
assert.ok(ytdlpDownloadExtraArgs('twitter', true).includes('twitter:api=graphql'), 'authenticated download uses GraphQL');

const tweetUrl = 'https://x.com/example/status/1812345678901234567';

assert.equal(detectPlatform(tweetUrl).id, 'twitter');
assert.equal(detectPlatform('https://twitter.com/example/status/1812345678901234567').id, 'twitter');
assert.equal(extractTwitterStatusId(`${tweetUrl}?s=20`), '1812345678901234567');
assert.equal(listSupportedPlatforms().find(p => p.id === 'twitter')?.parser, 'dedicated');

const originalFetch = globalThis.fetch;
const originalCookieDir = process.env.COOKIE_DIR;
const cookieRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onepick-twitter-cookie-'));
process.env.COOKIE_DIR = cookieRoot;
fs.writeFileSync(path.join(cookieRoot, 'twitter.txt'), [
  '# Netscape HTTP Cookie File',
  '.x.com\tTRUE\t/\tTRUE\t2147483647\tauth_token\tsecret-x-cookie',
  '.twitter.com\tTRUE\t/\tTRUE\t2147483647\tct0\tsecret-twitter-cookie'
].join('\n'));

try {
  let syndicationUrl = '';
  globalThis.fetch = async (url, options = {}) => {
    syndicationUrl = String(url);
    assert.equal('Cookie' in (options.headers || {}), false, 'syndication must never receive X login cookies');
    return new Response(JSON.stringify({
      id_str: '1812345678901234567',
      text: 'Router test tweet',
      mediaDetails: [{
        type: 'video',
        video_info: {
          variants: [
            { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/router-test-high.mp4' },
            { content_type: 'video/mp4', bitrate: 256000, url: 'https://video.twimg.com/router-test-low.mp4' }
          ]
        }
      }]
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const parsed = await parseMedia({ input: tweetUrl });
  assert.equal(parsed.parser, 'twitter');
  assert.equal(parsed.engine, 'twitter-syndication');
  assert.equal(parsed.items[0].url, 'https://video.twimg.com/router-test-high.mp4');
  assert.equal(parsed.anonymous, true, 'dedicated X parser must report anonymous public-endpoint mode');
  assert.match(syndicationUrl, /cdn\.syndication\.twimg\.com\/tweet-result/);
  assert.match(syndicationUrl, /[?&]token=[^&]+/, 'syndication request must include generated token');

  const worst = await parseMedia({ input: tweetUrl, preferences: { mode: 'video', quality: 'worst' } });
  assert.equal(worst.items[0].url, 'https://video.twimg.com/router-test-low.mp4', 'worst must choose the lowest bitrate MP4 variant');

  await assert.rejects(
    () => parseMedia({ input: tweetUrl, preferences: { mode: 'audio', quality: 'best' } }),
    /仅支持视频和图片下载，不支持单独提取音频/
  );

  const fallbackCalls = [];
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    fallbackCalls.push({ target, options });
    if (/cdn\.syndication\.twimg\.com\/tweet-result/.test(target)) {
      assert.equal('Cookie' in (options.headers || {}), false, 'syndication must not receive X login cookies');
      throw new TypeError('synthetic syndication transport failure');
    }
    if (/api\.vxtwitter\.com\/example\/status\/1812345678901234567/.test(target)) {
      return new Response(JSON.stringify({
        tweetID: '1812345678901234567',
        text: 'Fallback test tweet',
        media_extended: [{
          type: 'video',
          url: 'https://video.twimg.com/fallback-test.mp4',
          size: { width: 1280, height: 720 }
        }]
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected fetch target: ${target}`);
  };

  const fallback = await parseMedia({ input: tweetUrl });
  assert.equal(fallback.parser, 'twitter');
  assert.equal(fallback.engine, 'twitter-vxtwitter');
  assert.equal(fallback.items[0].url, 'https://video.twimg.com/fallback-test.mp4');
  assert.equal(fallbackCalls.length, 2, 'syndication failure must fall back exactly once');
  assert.match(fallbackCalls[0].target, /cdn\.syndication\.twimg\.com\/tweet-result/);
  assert.match(fallbackCalls[1].target, /api\.vxtwitter\.com\/example\/status\/1812345678901234567/);

  const noMediaCalls = [];
  globalThis.fetch = async (url) => {
    const target = String(url);
    noMediaCalls.push(target);
    if (/cdn\.syndication\.twimg\.com\/tweet-result/.test(target)) {
      return new Response(JSON.stringify({ id_str: '1812345678901234567', text: 'No direct media', mediaDetails: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (/api\.vxtwitter\.com\/example\/status\/1812345678901234567/.test(target)) {
      throw new TypeError('synthetic vxtwitter transport failure');
    }
    throw new Error(`unexpected fetch target: ${target}`);
  };

  await assert.rejects(
    () => parseMedia({ input: tweetUrl }),
    /syndication: empty media details; vxtwitter: synthetic vxtwitter transport failure/
  );
  assert.equal(noMediaCalls.length, 2, 'empty syndication must try vxtwitter exactly once');

  const ytdlpFallbackCalls = [];
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    ytdlpFallbackCalls.push({ target, options });
    if (/cdn\.syndication\.twimg\.com\/tweet-result/.test(target)) {
      return new Response(JSON.stringify({ id_str: '1812345678901234567', text: 'No direct media', mediaDetails: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (/api\.vxtwitter\.com\/example\/status\/1812345678901234567/.test(target)) {
      return new Response('<html>upstream error page</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
    throw new Error(`unexpected fetch target: ${target}`);
  };

  let fallbackUrl = '';
  let fallbackArgs = [];
  const parseYtDlp = async (candidateUrl, args, _preferences, platformId) => {
    fallbackUrl = candidateUrl;
    fallbackArgs = args;
    assert.equal(platformId, 'twitter');
    return {
      engine: 'yt-dlp',
      title: 'yt-dlp fallback',
      author: 'example',
      cover: '',
      duration: null,
      webpageUrl: candidateUrl,
      items: [{
        type: 'video',
        url: 'https://video.twimg.com/ytdlp-fallback.mp4',
        filename: 'yt-dlp-fallback.mp4',
        ext: 'mp4',
        formatId: 'fallback',
        quality: '720p'
      }]
    };
  };
  const ytdlpFallback = await parseTwitter({
    url: tweetUrl,
    platform: detectPlatform(tweetUrl),
    preferences: { mode: 'video', quality: 'best' },
    parseYtDlp: parseYtDlp
  });
  assert.equal(ytdlpFallback.engine, 'yt-dlp', 'both public metadata adapters failing must fall back to yt-dlp');
  assert.match(ytdlpFallback.items[0].url, /^\/api\/ytdlp-download\?/, 'yt-dlp fallback media must use the yt-dlp download route, not a direct CDN fetch');
  const fallbackDownloadUrl = new URL(ytdlpFallback.items[0].url, 'http://127.0.0.1');
  assert.equal(fallbackDownloadUrl.searchParams.get('source'), tweetUrl, 'yt-dlp fallback download route must preserve the original status URL');
  assert.equal(fallbackDownloadUrl.searchParams.get('mode'), 'video');
  assert.equal(fallbackDownloadUrl.searchParams.get('quality'), 'best');
  assert.equal(fallbackUrl, tweetUrl, 'yt-dlp fallback must receive the original status URL');
  assert.equal(fallbackArgs.includes('--cookies'), true, 'native fallback must use existing authorized cookies');
  assert.ok(fallbackArgs.includes('twitter:api=graphql'), 'authenticated metadata must not be overwritten by syndication');
  assert.equal(ytdlpFallback.anonymous, false);
  assert.notEqual(fallbackArgs[fallbackArgs.indexOf('--cookies') + 1], path.join(cookieRoot, 'twitter.txt'), 'yt-dlp must only write a disposable cookie copy');
  assert.equal(fs.existsSync(fallbackArgs[fallbackArgs.indexOf('--cookies') + 1]), false, 'runtime cookies must be removed');
  for (const call of ytdlpFallbackCalls) assert.equal('Cookie' in (call.options.headers || {}), false);
  assert.equal(ytdlpFallbackCalls.length, 2, 'dedicated adapters must be tried before yt-dlp fallback');

  const authFallbackCalls = [];
  const authFallback = await parseTwitter({
    url: tweetUrl,
    platform: detectPlatform(tweetUrl),
    preferences: { mode: 'video', quality: 'best' },
    parseYtDlp: async (candidateUrl, args, _preferences, platformId) => {
      authFallbackCalls.push([...args]);
      assert.equal(platformId, 'twitter');
      if (args.includes('--cookies')) throw new Error('ERROR: [twitter] Error(s) while querying API: Could not authenticate you (code 32)');
      return {
        engine: 'yt-dlp',
        title: 'anonymous fallback',
        author: 'example',
        cover: '',
        duration: null,
        webpageUrl: candidateUrl,
        items: [{
          type: 'video',
          url: 'https://video.twimg.com/anonymous.mp4',
          filename: 'anonymous.mp4',
          ext: 'mp4',
          formatId: 'anonymous',
          quality: '720p'
        }]
      };
    }
  });
  assert.equal(authFallback.anonymous, true, 'anonymous retry must clear the authenticated flag');
  assert.equal(authFallbackCalls.length, 2, 'auth failure must retry yt-dlp once without cookies');
  assert.equal(authFallbackCalls[0].includes('--cookies'), true);
  assert.ok(authFallbackCalls[0].includes('twitter:api=graphql'));
  assert.equal(authFallbackCalls[1].includes('--cookies'), false);
  assert.ok(authFallbackCalls[1].includes('twitter:api=syndication'));

  const liveCookie = [
    '# Netscape HTTP Cookie File',
    '.x.com\tTRUE\t/\tTRUE\t2147483647\tauth_token\tfixture-auth-token',
    '.x.com\tTRUE\t/\tTRUE\t2147483647\tct0\tfixture-csrf-token',
    '.x.com\tTRUE\t/\tTRUE\t2147483647\ttwid\tu%3D12345',
    '#HttpOnly_.x.com\tTRUE\t/\tTRUE\t2147483647\tguest_id\tguest-fixture',
    '.twitter.com\tTRUE\t/\tTRUE\t2147483647\tother_cookie\tshould-not-be-sent-to-x'
  ].join('\n');
  const htmlSessionResponse = (status, url, body) => ({
    status,
    ok: status >= 200 && status < 300,
    url,
    headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
    text: async () => body
  });
  const loggedInHtml = '<!doctype html><script>window.__STATE__="{\\"viewerId\\":\\"12345\\",\\"viewerScreenName\\":\\"fixture\\"}";</script>';
  const loggedOutHtml = '<!doctype html><title>X. It’s what’s happening / X</title>';
  let checkRequest = null;
  const validCheck = await validateTwitterCookieText(liveCookie, {
    now: 1_800_000_000_000,
    fetchImpl: async (url, options) => {
      checkRequest = { url: String(url), options };
      return htmlSessionResponse(200, 'https://x.com/home', loggedInHtml);
    }
  });
  assert.equal(validCheck.ok, true, 'only an authenticated X session response may report valid');
  assert.equal(validCheck.state, 'valid');
  assert.equal(validCheck.verified, true);
  assert.equal(validCheck.verification, 'x-home-session');
  assert.equal(validCheck.applicableLines, 4);
  assert.equal(validCheck.activeApplicableLines, 4);
  assert.equal(checkRequest.url, 'https://x.com/home');
  assert.equal(checkRequest.options.method, 'GET');
  assert.equal(checkRequest.options.redirect, 'follow');
  assert.equal(checkRequest.options.headers.authorization, undefined, 'HTML session probe must not send an API bearer');
  assert.equal(checkRequest.options.headers['x-csrf-token'], undefined);
  assert.match(checkRequest.options.headers.cookie, /auth_token=fixture-auth-token/);
  assert.match(checkRequest.options.headers.cookie, /ct0=fixture-csrf-token/);
  assert.match(checkRequest.options.headers.cookie, /guest_id=guest-fixture/, '#HttpOnly_ rows must still be sent');
  assert.doesNotMatch(checkRequest.options.headers.cookie, /other_cookie/, 'cookies scoped only to twitter.com must not be sent to x.com');

  const redirectCheck = await validateTwitterCookieText(liveCookie, {
    now: 1_800_000_000_000,
    fetchImpl: async () => htmlSessionResponse(200, 'https://x.com/', loggedOutHtml)
  });
  assert.equal(redirectCheck.ok, false, 'an anonymous home redirect must not be reported valid');
  assert.equal(redirectCheck.state, 'invalid');
  assert.equal(redirectCheck.httpStatus, 200);
  assert.match(redirectCheck.reason, /未登录|失效/);

  const rejectedCheck = await validateTwitterCookieText(liveCookie, {
    now: 1_800_000_000_000,
    fetchImpl: async () => htmlSessionResponse(401, 'https://x.com/home', 'Unauthorized')
  });
  assert.equal(rejectedCheck.ok, false);
  assert.equal(rejectedCheck.state, 'invalid');
  assert.equal(rejectedCheck.httpStatus, 401);

  const missingMarkerCheck = await validateTwitterCookieText(liveCookie, {
    now: 1_800_000_000_000,
    fetchImpl: async () => htmlSessionResponse(200, 'https://x.com/home', '<html><body>unexpected page</body></html>')
  });
  assert.equal(missingMarkerCheck.ok, false, 'HTTP 200 without viewer markers must not be reported valid');
  assert.equal(missingMarkerCheck.state, 'unverified');

  const movedEndpointCheck = await validateTwitterCookieText(liveCookie, {
    now: 1_800_000_000_000,
    fetchImpl: async () => htmlSessionResponse(404, 'https://x.com/home', 'Not Found')
  });
  assert.equal(movedEndpointCheck.ok, false, 'an HTTP 404 must never be reported valid');
  assert.equal(movedEndpointCheck.state, 'unknown');
  assert.equal(movedEndpointCheck.httpStatus, 404);

  await assert.rejects(
    () => parseMedia({ input: 'https://x.com/someuser' }),
    /主页\/用户页链接|不是单条推文/
  );
} finally {
  globalThis.fetch = originalFetch;
  fs.rmSync(cookieRoot, { recursive: true, force: true });
  if (originalCookieDir === undefined) delete process.env.COOKIE_DIR;
  else process.env.COOKIE_DIR = originalCookieDir;
}

console.log('twitter parser tests passed');
