import { escapeHtml } from '../timetable/render.js';

export const CHECK_INTERVAL = 72 * 60 * 60 * 1000;
export const RELEASE_URL = 'https://api.github.com/repos/aamalsk/bunkish/releases/latest';

export function compareVersions(left, right) {
  const parse = value => {
    if (typeof value !== 'string' || !/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) throw new Error('Unsupported application or release version. Expected a version such as 0.1.0.');
    const parts = value.replace(/^v/, '').split('.').map(Number);
    if (!parts.every(Number.isSafeInteger)) throw new Error('Invalid version number.');
    return parts;
  };
  const a = parse(left), b = parse(right);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
}

export function releaseResult({ status, body }, installed) {
  if (status === 404) throw new Error('Update unavailable: no public release has been published yet.');
  if (status === 403 || status === 429) throw new Error('Unable to check for updates: GitHub is limiting requests. Try again later.');
  if (status !== 200) throw new Error('Unable to check for updates: GitHub could not complete the request.');
  let release;
  try { release = typeof body === 'string' ? JSON.parse(body) : body; }
  catch { throw new Error('Update unavailable: GitHub returned malformed release information.'); }
  if (!release || release.draft !== false || release.prerelease !== false || !Array.isArray(release.assets)
      || typeof release.published_at !== 'string' || !Number.isFinite(Date.parse(release.published_at))
      || !(release.body === null || typeof release.body === 'string')) throw new Error('Update unavailable: invalid release information.');
  if (compareVersions(installed, release.tag_name) >= 0) return null;
  const assets = release.assets.filter(asset => asset?.name === 'Bunkish.apk' && asset.state === 'uploaded');
  if (assets.length !== 1) throw new Error('Update unavailable: this release does not contain a single uploaded Bunkish.apk.');
  const asset = assets[0];
  let url;
  try { url = new URL(asset.browser_download_url); } catch { /* rejected below */ }
  if (!url || url.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash
      || url.pathname !== `/aamalsk/bunkish/releases/download/${encodeURIComponent(release.tag_name)}/Bunkish.apk`
      || !Number.isSafeInteger(asset.size) || asset.size <= 0 || !/^sha256:[a-fA-F0-9]{64}$/.test(asset.digest)) {
    throw new Error('Update unavailable: APK download or verification metadata is missing or invalid.');
  }
  return { version: release.tag_name, publishedAt: release.published_at, notes: (release.body || '').slice(0, 100000),
    url: asset.browser_download_url, size: asset.size, digest: asset.digest };
}

export function formatBytes(bytes) { return `${(Math.max(0, bytes) / (1024 * 1024)).toFixed(2)} MB`; }

// Deliberately small Markdown subset. Escape first; only emit our own inert tags.
export function renderNotes(notes) {
  const inline = value => escapeHtml(value).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  const output = [];
  let list = '';
  for (const line of notes.split(/\r?\n/)) {
    const item = line.match(/^\s*(?:[-*+] |\d+\. )(.*)$/);
    const type = item && (/^\s*\d/.test(line) ? 'ol' : 'ul');
    if (list && type !== list) { output.push(`</${list}>`); list = ''; }
    if (item) {
      if (!list) { list = type; output.push(`<${list}>`); }
      output.push(`<li>${inline(item[1])}</li>`);
    } else {
      const heading = line.match(/^#{1,6}\s+(.+)$/);
      if (heading) output.push(`<h4>${inline(heading[1])}</h4>`);
      else if (line.trim()) output.push(`<p>${inline(line)}</p>`);
    }
  }
  if (list) output.push(`</${list}>`);
  return output.join('') || '<p>No release notes provided.</p>';
}
