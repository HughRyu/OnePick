import assert from 'node:assert/strict';
import { ytdlpExtraArgs, ytdlpDownloadExtraArgs } from '../src/parsers/ytdlp-platforms.js';

for (const [label, args] of [
  ['parse', ytdlpExtraArgs('youtube')],
  ['download/validation', ytdlpDownloadExtraArgs('youtube')]
]) {
  assert.equal(args.includes('--extractor-args'), false, `${label}: YouTube must not force the fragile web player client`);
  assert.equal(args.includes('--remote-components'), false, `${label}: YouTube must use the installed yt-dlp-ejs package instead of fetching remote JS`);
  const runtimeIndex = args.indexOf('--js-runtimes');
  assert.notEqual(runtimeIndex, -1, `${label}: YouTube must enable the Node JS runtime for yt-dlp SABR/n-challenge`);
  assert.equal(args[runtimeIndex + 1], 'node:/usr/local/bin/node', `${label}: YouTube must use the container Node binary`);
}
console.log('youtube parser profile policy passed');
