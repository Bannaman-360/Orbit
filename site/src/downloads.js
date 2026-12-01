// Picks the newest download for each platform from GitHub's release list.
// Shared by the page (to refresh links on load) and build.mjs (to bake them in).
// A platform's file can arrive later than the others (the Mac half is uploaded
// after the release is published), so each platform takes the newest release that has it.

export const PLATFORMS = {
  macArm: /-mac-arm64\.dmg$/,
  macIntel: /-mac-x64\.dmg$/,
  win: /-setup\.exe$/,
  winPortable: /-portable\.exe$/,
};

export function pickDownloads(releases) {
  const out = {};
  const list = (Array.isArray(releases) ? releases : [])
    .filter((r) => r && !r.draft && /^v\d/.test(r.tag_name || ''))
    .sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)));
  for (const r of list) {
    for (const [key, re] of Object.entries(PLATFORMS)) {
      if (out[key]) continue;
      const asset = (r.assets || []).find((a) => re.test(a.name));
      if (asset) out[key] = { url: asset.browser_download_url, version: r.tag_name.replace(/^v/, ''), date: r.published_at };
    }
  }
  return out;
}

/** "0.1.0-beta.24" → "Beta 24"; "1.0.0" → "Version 1.0.0". */
export function versionLabel(v) {
  const m = /-beta\.(\d+)$/.exec(v || '');
  return m ? `Beta ${m[1]}` : v ? `Version ${v}` : '';
}

/** Text for the version line, from the newest version among the picked downloads. */
export function versionLine(picked) {
  const all = Object.values(picked);
  if (!all.length) return '';
  const newest = all.reduce((a, b) => (String(b.date) > String(a.date) ? b : a));
  const d = new Date(newest.date);
  const when = isNaN(d) ? '' : `, ${d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}`;
  return `Latest: ${versionLabel(newest.version)}${when}.`;
}
