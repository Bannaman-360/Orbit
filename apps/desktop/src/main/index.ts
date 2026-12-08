import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell, type MenuItemConstructorOptions } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { copyFile, constants as fsFlags, open, mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_NAME } from '../brand';
import { chaptersOf } from '@ace/engine/src/chapters';
import { instaPartner } from '@ace/engine/src/insta360';
import { extractOrientation, type GpmfRequest } from '@ace/telemetry/node';
import { setupImporter } from './importer';
import { deepEncoders, setupEncoder } from './encoder';
import { setupMapTiles } from './mapTiles';
import { log, setupDiagnostics } from './diagnostics';
import { consoleLevel } from './diagnosticsText';
import { AUDIO_EXT, findImportable, hasExt, matchMissing, VIDEO_EXT, type Wanted } from './importPaths';
import { setupProjects } from './projects';
import { setupUpdater } from './updater';
import { setupLicence } from './licence';
import { guardNavigation } from './navigation';
import { cancelModel, downloadModel, modelStates, readModelFile, removeModel, removeRetiredModels } from './models';

const SELFTEST = process.argv.includes('--selftest');
/** Opens the copyright notices and licences of the libraries and AI models the app uses. */
async function openNotices() {
  const file = app.isPackaged ? path.join(process.resourcesPath, 'THIRD-PARTY-NOTICES.txt') : path.join(app.getAppPath(), 'resources', 'THIRD-PARTY-NOTICES.txt');
  const err = await shell.openPath(file);
  if (err) void dialog.showMessageBox({ type: 'info', message: 'Third-party notices', detail: `They couldn’t be opened (${err}). The file is ${file}.` });
}
// The app was called Action Cam Editor before Pluto. Keep its projects, licences and settings by
// moving the old data folder to Pluto's the first time this version opens, or by carrying on in the
// old one if the move isn't possible. (A self-test never touches the real profile.)
const legacyProfile = path.join(app.getPath('appData'), 'Action Cam Editor');
const profile = path.join(app.getPath('appData'), APP_NAME);
if (!SELFTEST && !existsSync(profile) && existsSync(legacyProfile)) {
  try { renameSync(legacyProfile, profile); } catch { /* keep using the old folder */ }
}
// Only an old folder that couldn't be moved is still used; a new install starts in Pluto's.
app.setPath('userData', !existsSync(profile) && existsSync(legacyProfile) ? legacyProfile : profile);
app.setName(APP_NAME);
const devIcon = app.isPackaged ? undefined : path.join(app.getAppPath(), 'build/icon.png');
app.setAboutPanelOptions({ applicationName: APP_NAME, iconPath: devIcon });
// Says who is asking for map tiles (OpenFreeMap's terms ask for a clear User-Agent).
app.userAgentFallback = `Pluto/${app.getVersion()} (+https://github.com/Bannaman-360/Pluto)`;
const SELFTEST_MODE = process.argv.find((a) => a.startsWith('--selftest-mode='))?.split('=')[1] ?? 'full';
// For a reported clip: `--selftest-file=<path> --selftest-at=<seconds>` and other `--selftest-<key>=` values
// reach the renderer as `selftestArgs` (diagnostic modes such as `clipshake`).
const selftestArg = (k: string) => process.argv.find((a) => a.startsWith(`--selftest-${k}=`))?.slice(`--selftest-${k}=`.length) ?? '';
// The repository (fixtures, self-test output) exists only in development, or for a self-test of the
// installed app that is told where it is (ACE_REPO_ROOT). An installed app never touches it.
const REPO_ROOT = !app.isPackaged ? path.resolve(app.getAppPath(), '..', '..') : SELFTEST && process.env.ACE_REPO_ROOT ? path.resolve(process.env.ACE_REPO_ROOT) : '';
const FIXTURES = REPO_ROOT && path.join(REPO_ROOT, 'fixtures');
const SELFTEST_OUT = REPO_ROOT ? path.join(REPO_ROOT, 'selftest-out') : path.join(app.getPath('temp'), 'ace-selftest-out');

// Self-tests run in the background: no Dock icon, no visible window, no sound, never in front of
// what the user is doing, and with their own app data (layout, autosave, proxies).
// `--selftest-show` brings the window back for watching a test.
const HIDDEN = SELFTEST && !process.argv.includes('--selftest-show');
if (SELFTEST) app.setPath('userData', path.join(app.getPath('appData'), 'ace-selftest'));
else {
  // Before it had a name, the app kept its data (layout, autosave, previews) under “desktop”:
  // carry that over once.
  const now = app.getPath('userData'), before = path.join(app.getPath('appData'), 'desktop');
  if (now !== before && !existsSync(now) && existsSync(path.join(before, 'Local Storage'))) {
    try { cpSync(before, now, { recursive: true }); } catch { /* start fresh */ }
  }
}
setupLicence({ userData: app.getPath('userData'), testPro: SELFTEST && !app.isPackaged && SELFTEST_MODE !== 'licence', selftest: SELFTEST, appName: APP_NAME });
setupDiagnostics({ dir: path.join(app.getPath('userData'), 'logs'), window: () => win, encoders: () => deepEncoders(), quiet: SELFTEST });
if (HIDDEN) {
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
  // A hidden window must keep drawing at full speed.
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
}

/** Files the renderer may read: ones the user picked, plus anything under fixtures/. */
const readable = new Set<string>();
// A self-test of a reported clip may read that one file.
if (SELFTEST && selftestArg('file')) readable.add(path.resolve(selftestArg('file')));
/** Files the renderer may write: ones the user chose in a save dialog. */
const writable = new Set<string>();
const handles = new Map<string, FileHandle>();
let win: BrowserWindow | null = null;

const inside = (p: string, dir: string) => !!dir && path.resolve(p).startsWith(dir + path.sep);
const canRead = (p: string) => readable.has(path.resolve(p)) || writable.has(path.resolve(p)) || inside(p, FIXTURES) || (SELFTEST && inside(p, SELFTEST_OUT));
const canWrite = (p: string) => writable.has(path.resolve(p)) || (SELFTEST && inside(p, SELFTEST_OUT)) || (!!FIXTURES && inside(p, path.join(FIXTURES, 'synthetic')));
const autosavePath = () => path.join(app.getPath('userData'), 'autosave.acproj');

function allowRead(paths: string[]) {
  for (const p of paths) readable.add(path.resolve(p));
}

async function handle(p: string): Promise<FileHandle> {
  if (!canRead(p)) throw new Error('File access denied');
  let h = handles.get(p);
  if (!h) {
    h = await open(p, 'r');
    handles.set(p, h);
  }
  return h;
}

async function readRange(p: string, offset: number, length: number): Promise<Buffer> {
  const h = await handle(p);
  const buf = Buffer.allocUnsafe(length);
  const { bytesRead } = await h.read(buf, 0, length, offset);
  return bytesRead === length ? buf : buf.subarray(0, bytesRead);
}

async function listMedia(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listMedia(p)));
    else if (hasExt(e.name, VIDEO_EXT)) out.push(p);
  }
  return out.sort();
}

const asBytes = (b: Buffer) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

ipcMain.handle('app:info', () => ({ selftest: SELFTEST, selftestMode: SELFTEST_MODE, selftestArgs: SELFTEST ? Object.fromEntries(process.argv.filter((a) => /^--selftest-[a-z]+=/.test(a)).map((a) => [a.slice(11, a.indexOf('=')), a.slice(a.indexOf('=') + 1)])) : {}, fixtures: SELFTEST ? FIXTURES : '', packaged: app.isPackaged, name: APP_NAME, version: app.getVersion(), versions: process.versions }));

// --- Dialogs -----------------------------------------------------------------

/**
 * Lets the user choose files. macOS decides what to grey out from its own idea of file types,
 * which can wrongly rule out a camera's files, so there every file can be picked and the
 * extension is checked afterwards.
 */
async function pickFiles(name: string, extensions: string[]): Promise<string[]> {
  const upper = extensions.map((e) => e.toUpperCase());
  const filters = process.platform === 'darwin' ? undefined : [{ name, extensions: [...new Set([...extensions, ...upper])] }];
  const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'], filters });
  if (r.canceled) return [];
  const good = r.filePaths.filter((p) => hasExt(p, extensions));
  const bad = r.filePaths.filter((p) => !good.includes(p));
  if (bad.length) {
    await dialog.showMessageBox(win!, {
      type: 'info',
      message: bad.length === 1 ? `“${path.basename(bad[0]!)}” can’t be imported here.` : `${bad.length} of the files can’t be imported here.`,
      detail: `These work: ${extensions.map((e) => `.${e}`).join(', ')}.`,
    });
  }
  allowRead(good);
  return good;
}

/** Where the last import came from: the next one starts there. */
let lastImportDir: string | undefined;
/**
 * Choosing videos to import: files or (on a Mac, where one dialog can do both) whole folders.
 * Whatever can't be imported comes back as `skipped`, for the window to mention.
 */
ipcMain.handle('dialog:open-media', async () => {
  const mac = process.platform === 'darwin';
  const r = await dialog.showOpenDialog(win!, {
    properties: ['openFile', 'multiSelections', ...(mac ? (['openDirectory'] as const) : [])],
    filters: mac ? undefined : [{ name: 'Video and sound', extensions: [...VIDEO_EXT, ...AUDIO_EXT].flatMap((e) => [e, e.toUpperCase()]) }],
    defaultPath: lastImportDir,
    buttonLabel: 'Import',
  });
  if (r.canceled || !r.filePaths.length) return { video: [], audio: [], skipped: [] };
  lastImportDir = path.dirname(r.filePaths[0]!);
  return importable(r.filePaths);
});
/** Files dragged onto the window from Finder / Explorer. Only what is importable becomes readable. */
ipcMain.handle('media:import-paths', async (_e, paths: unknown) => {
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === 'string' && path.isAbsolute(p))) throw new Error('Bad paths');
  return importable(paths as string[]);
});
async function importable(paths: string[]) {
  const found = await findImportable(paths);
  allowRead([...found.video, ...found.audio]);
  return found;
}

ipcMain.handle('dialog:open-audio', async () => {
  return pickFiles('Audio', AUDIO_EXT);
});

ipcMain.handle('dialog:open-lut', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: '3D LUT', extensions: ['cube', 'CUBE'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  allowRead(r.filePaths);
  return r.filePaths[0];
});

ipcMain.handle('dialog:open-project', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'Project', extensions: ['acproj'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const text = await readFile(r.filePaths[0], 'utf8');
  allowProjectMedia(text);
  await projects.remember(r.filePaths[0], { opened: Date.now() });
  return { path: r.filePaths[0], text };
});

/** A project the user opened may read the media files it references. */
function allowProjectMedia(text: string) {
  const found: string[] = [];
  const walk = (v: unknown, key = '') => {
    if (typeof v === 'string') {
      if (['mediaPath', 'path', 'lutPath', 'library'].includes(key) && path.isAbsolute(v)) found.push(v);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  try {
    walk(JSON.parse(text));
  } catch {
    /* not JSON */
  }
  allowRead(found);
}
const projects = setupProjects({ allowMedia: allowProjectMedia, chosen: (p) => writable.has(path.resolve(p)) });

ipcMain.handle('dialog:open-theme', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'Theme or interface settings', extensions: ['acetheme', 'json'] }] });
  return r.canceled || !r.filePaths[0] ? null : readFile(r.filePaths[0], 'utf8');
});

ipcMain.handle('dialog:save', async (_e, kind: 'project' | 'video' | 'mov' | 'image' | 'theme' | 'lut' | 'srt', defaultName: string) => {
  const filters = {
    project: [{ name: 'Project', extensions: ['acproj'] }],
    video: [{ name: 'MP4 video', extensions: ['mp4'] }],
    mov: [{ name: 'QuickTime movie (ProRes)', extensions: ['mov'] }],
    image: [{ name: 'Image', extensions: ['jpg', 'png'] }],
    theme: [{ name: 'Theme or interface settings', extensions: ['acetheme'] }],
    lut: [{ name: 'Cube LUT', extensions: ['cube'] }],
    srt: [{ name: 'Subtitles', extensions: ['srt'] }],
  }[kind];
  const r = await dialog.showSaveDialog(win!, { defaultPath: defaultName, filters });
  if (r.canceled || !r.filePath) return null;
  writable.add(path.resolve(r.filePath));
  return r.filePath;
});

/** Folders chosen for batch exports: new files may be made inside them. */
const exportDirs = new Set<string>();
ipcMain.handle('dialog:export-folder', async () => {
  const r = await dialog.showOpenDialog(win!, { title: 'Choose a folder for the videos', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  exportDirs.add(path.resolve(r.filePaths[0]));
  return r.filePaths[0];
});
/** A free file name inside a chosen export folder ("Name.mp4", else "Name 2.mp4"…), which may then be written. */
ipcMain.handle('export:path-in-folder', async (_e, dir: string, name: string, ext: 'mp4' | 'mov') => {
  const d = path.resolve(dir);
  if (!exportDirs.has(d) && !(SELFTEST && (d === SELFTEST_OUT || inside(d, SELFTEST_OUT)))) throw new Error('Choose the folder first');
  const base = (path.basename(String(name)).replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim() || 'Video').slice(0, 120);
  const e = ext === 'mov' ? 'mov' : 'mp4';
  for (let i = 1; i < 10000; i++) {
    const p = path.join(d, `${base}${i > 1 ? ` ${i}` : ''}.${e}`);
    if (existsSync(p) || writable.has(p)) continue;
    writable.add(p);
    writable.add(`${p}.part`);
    return p;
  }
  throw new Error('No free file name in that folder');
});
ipcMain.handle('file:reveal', async (_e, p: string) => {
  if (!canWrite(p)) throw new Error('File access denied');
  shell.showItemInFolder(p);
});

// --- File access ---------------------------------------------------------------

ipcMain.handle('file:stat', async (_e, p: string) => {
  if (!canRead(p)) throw new Error('File access denied');
  return { path: p, size: (await stat(p)).size };
});

/** The chapters of the recording a file belongs to, in order (files next to it, which may then be read too). */
ipcMain.handle('media:chapters', async (_e, p: string) => {
  if (!canRead(p)) throw new Error('File access denied');
  const dir = path.dirname(p);
  const names = await readdir(dir).catch(() => [] as string[]);
  const found = chaptersOf(path.basename(p), names).map((c) => ({ path: path.join(dir, c.name), part: c.part }));
  allowRead(found.map((c) => c.path));
  return found;
});

/** The other file of a recording an Insta360 keeps in two (one lens each), which may then be read too. */
ipcMain.handle('media:lens-pair', async (_e, p: string) => {
  if (!canRead(p)) throw new Error('File access denied');
  const other = instaPartner(path.basename(p));
  if (!other) return null;
  const dir = path.dirname(p);
  const names = await readdir(dir).catch(() => [] as string[]);
  const name = names.find((n) => n.toLowerCase() === other.name.toLowerCase());
  if (!name) return null;
  const found = path.join(dir, name);
  allowRead([found]);
  return { path: found, second: other.second };
});

ipcMain.handle('file:read', async (_e, p: string, offset: number, length: number) => asBytes(await readRange(p, offset, length)));

ipcMain.handle('file:read-all', async (_e, p: string) => {
  if (!canRead(p)) throw new Error('File access denied');
  return asBytes(await readFile(p));
});

ipcMain.handle('file:write', async (_e, p: string, data: Uint8Array | string) => {
  if (!canWrite(p)) throw new Error('File access denied');
  await mkdir(path.dirname(p), { recursive: true });
  await handles.get(p)?.close();
  handles.delete(p);
  await writeFile(p, data);
  readable.add(path.resolve(p));
  return p;
});

/** Positional writes for streaming exports. Call file:create first. */
const writeHandles = new Map<string, FileHandle>();
// Each render writes beside its destination, so a finished movie can replace it with one rename.
const exportDestinations = new Map<string, string>();
ipcMain.handle('export:begin', async (_e, destination: string) => {
  if (!canWrite(destination)) throw new Error('File access denied');
  const dir = path.dirname(path.resolve(destination));
  await mkdir(dir, { recursive: true });
  const temp = path.join(dir, `.pluto-${randomUUID()}${path.extname(destination)}`);
  await (await open(temp, 'wx')).close();
  exportDestinations.set(temp, destination);
  writable.add(temp);
  return temp;
});
ipcMain.handle('export:end', async (_e, temp: string, publish: boolean) => {
  const destination = exportDestinations.get(temp);
  if (!destination) throw new Error('Unknown export');
  exportDestinations.delete(temp);
  writable.delete(temp);
  readable.delete(temp);
  const writer = writeHandles.get(temp);
  writeHandles.delete(temp);
  try {
    await writer?.close();
    if (publish) {
      const reader = handles.get(destination);
      handles.delete(destination);
      await reader?.close();
      await rename(temp, destination);
      return;
    }
  } finally {
    await rm(temp, { force: true });
  }
});

ipcMain.handle('file:create', async (_e, p: string) => {
  if (!canWrite(p)) throw new Error('File access denied');
  await mkdir(path.dirname(p), { recursive: true });
  await writeHandles.get(p)?.close();
  writeHandles.set(p, await open(p, 'w'));
});
ipcMain.handle('file:write-at', async (_e, p: string, position: number, data: Uint8Array) => {
  const h = writeHandles.get(p);
  if (!h) throw new Error('File not open for writing');
  await h.write(data, 0, data.byteLength, position);
});
ipcMain.handle('file:close', async (_e, p: string) => {
  await writeHandles.get(p)?.close();
  writeHandles.delete(p);
  readable.add(path.resolve(p));
});
/** A cancelled or failed export: the half-written file goes, so no broken video is left behind. */
ipcMain.handle('file:discard', async (_e, p: string) => {
  if (!canWrite(p)) throw new Error('File access denied');
  await writeHandles.get(p)?.close();
  writeHandles.delete(p);
  await unlink(p).catch(() => {});
});

/** Closes files kept open inside a folder that is about to be emptied (Windows can't delete open files). */
async function releaseInside(dir: string) {
  for (const [p, h] of [...handles]) if (inside(p, dir)) { handles.delete(p); await h.close().catch(() => {}); }
}

/** Lets go of a file opened for reading (a file kept open would stop its card from being ejected). */
ipcMain.handle('file:release', async (_e, p: string) => {
  const h = handles.get(p);
  handles.delete(p);
  await h?.close();
});

// --- 10-bit / ProRes export (bundled ffmpeg) ---------------------------------------
setupEncoder({ canWrite });

// --- Map imagery under the GPS map gauge -------------------------------------------
setupMapTiles();

// --- Memory cards -----------------------------------------------------------------
// Self-tests never look at the computer's real drives: a folder of theirs stands in.
const TEST_DRIVES = path.join(SELFTEST_OUT, 'drives');
if (SELFTEST) mkdirSync(TEST_DRIVES, { recursive: true });
const importer = setupImporter({
  window: () => win,
  allowRead,
  record: path.join(app.getPath('userData'), 'imported.json'),
  dest: SELFTEST ? path.join(SELFTEST_OUT, 'imported') : path.join(app.getPath('videos'), APP_NAME),
  drives: SELFTEST ? TEST_DRIVES : undefined,
});

// --- Preview proxies ------------------------------------------------------------
// Low-resolution copies of media for smooth preview on slower machines. Stored in the app's
// data folder, named from the source file's path, size and modification time (so an edited
// source gets a fresh proxy).
const proxyDir = () => path.join(app.getPath('userData'), 'proxies');
/** Where something worked out once from a file is kept, in the data folder's `kind` folder. */
async function workedOutPath(src: string, kind: string, ext: string, tag = '') {
  if (!canRead(src)) throw new Error('File access denied');
  const st = await stat(src);
  const key = createHash('sha1').update(`${path.resolve(src)}|${st.size}|${st.mtimeMs}|${kind}${tag}`).digest('hex').slice(0, 20);
  const dir = path.join(app.getPath('userData'), kind);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${key}.${ext}`);
  const exists = await stat(file).then(() => true, () => false);
  readable.add(file);
  writable.add(file);
  return { path: file, exists };
}
/** Where a file's motion worked out from its picture is kept (see flowStab.ts). */
ipcMain.handle('motion:path', (_e, src: string) => workedOutPath(src, 'motion', 'json'));
/** Where the words spoken in a file are kept (see spokenWords.ts). */
ipcMain.handle('words:path', (_e, src: string) => workedOutPath(src, 'words', 'json'));
/** Where a file's sound levels and spectrum are kept (see soundSpectrum.ts). */
ipcMain.handle('sound:path', (_e, src: string, tag: string) => workedOutPath(src, 'sound', 'bin', String(tag ?? '')));
/** Where a file's sound with the voice cleaned up is kept (see voiceClean.ts). */
ipcMain.handle('voice:path', (_e, src: string, tag: string) => workedOutPath(src, 'voice', 'pcm', String(tag ?? '')));
const inProxyDir = (p: string) => inside(p, proxyDir());
ipcMain.handle('proxy:path', async (_e, src: string, level: number, tag = '') => {
  if (!canRead(src)) throw new Error('File access denied');
  const st = await stat(src);
  const key = createHash('sha1').update(`${path.resolve(src)}|${st.size}|${st.mtimeMs}${tag}`).digest('hex').slice(0, 20);
  const file = path.join(proxyDir(), `${key}-${Math.round(level)}.mp4`);
  const exists = await stat(file).then(() => true, () => false);
  readable.add(file);
  writable.add(file);
  writable.add(`${file}.part`);
  return { path: file, exists };
});
/** Finishes a proxy: the .part file becomes the real one. */
ipcMain.handle('proxy:finish', async (_e, file: string) => {
  if (!inProxyDir(file)) throw new Error('File access denied');
  await rename(`${file}.part`, file);
  readable.add(path.resolve(file));
});
ipcMain.handle('proxy:discard', async (_e, file: string) => {
  if (!inProxyDir(file)) throw new Error('File access denied');
  await unlink(`${file}.part`).catch(() => {});
});

// --- Relink: find where missing files went --------------------------------------------
ipcMain.handle('media:relink', async (_e, wanted: Wanted[], folder?: string) => {
  let dir = SELFTEST ? folder : undefined;
  if (!dir) {
    const r = await dialog.showOpenDialog(win!, { title: 'Find the missing videos', message: 'Choose a folder (or the memory card) they might be in. Folders inside it are searched too.', properties: ['openDirectory'], defaultPath: lastImportDir });
    if (r.canceled || !r.filePaths[0]) return null;
    dir = r.filePaths[0];
  }
  const found = await findImportable([dir]);
  // (A file that can't be looked at, say it went while searching, is just left out.)
  const candidates = (await Promise.all([...found.video, ...found.audio].map(async (p) => stat(p).then((s) => ({ path: p, size: s.size }), () => null)))).filter((c) => c !== null);
  const matches = matchMissing(wanted, candidates);
  allowRead(matches.map((m) => m.to));
  return { folder: path.basename(dir), matches };
});

// --- Preview proxies: how much room they take, and clearing them ------------------------
ipcMain.handle('proxy:usage', async () => {
  const files = await readdir(proxyDir()).catch(() => [] as string[]);
  let bytes = 0;
  for (const f of files) bytes += (await stat(path.join(proxyDir(), f)).catch(() => ({ size: 0 }))).size;
  return { files: files.filter((f) => f.endsWith('.mp4')).length, bytes };
});
ipcMain.handle('proxy:clear', async () => {
  await releaseInside(proxyDir());
  const files = await readdir(proxyDir()).catch(() => [] as string[]);
  for (const f of files) if (/^[0-9a-f]{20}-\d+\.mp4(\.part)?$/.test(f)) await unlink(path.join(proxyDir(), f)).catch(() => {});
});
ipcMain.handle('proxy:reveal', async () => { await mkdir(proxyDir(), { recursive: true }); if (!SELFTEST) void shell.openPath(proxyDir()); });

ipcMain.handle('media:list-fixtures', () => (FIXTURES ? listMedia(FIXTURES) : []));

ipcMain.handle('telemetry:orientation', async (_e, p: string, req: GpmfRequest) => extractOrientation((o, l) => readRange(p, o, l), req));

// --- Autosave ------------------------------------------------------------------

ipcMain.handle('autosave:load', async () => {
  try {
    const text = await readFile(autosavePath(), 'utf8');
    // Media referenced by the last session may be read again.
    allowProjectMedia(text);
    return text;
  } catch {
    return null;
  }
});
/** Keeps the last session under another name, so the app starts fresh (nothing is deleted). */
ipcMain.handle('autosave:aside', async () => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  await rename(autosavePath(), autosavePath().replace(/\.acproj$/, `-set-aside-${stamp}.acproj`)).catch(() => {});
});
/** Saves one at a time (the window saves often), so two never write the same file at once. */
let autosaving: Promise<void> = Promise.resolve();
ipcMain.handle('autosave:save', (_e, text: string) => {
  const run = autosaving.then(async () => {
    await mkdir(path.dirname(autosavePath()), { recursive: true });
    // Written next to it first: a crash or power cut mid-write never leaves a half-written autosave.
    const tmp = `${autosavePath()}.saving`;
    await writeFile(tmp, String(text));
    await rename(tmp, autosavePath());
  });
  autosaving = run.catch(() => {});
  return run;
});

// --- Self-test -------------------------------------------------------------------

ipcMain.handle('selftest:capture', async (_e, name: string) => {
  if (!SELFTEST) throw new Error('Only in self-tests');
  await mkdir(SELFTEST_OUT, { recursive: true });
  const img = await win!.webContents.capturePage();
  // A name may keep one folder ("adshots/edit-0001.jpg"); a .jpg name is saved as JPEG.
  const parts = name.split('/').map((x) => path.basename(x)).filter((x) => x && x !== '..').slice(-2);
  const jpg = /\.jpe?g$/i.test(parts[parts.length - 1] ?? '');
  const p = path.join(SELFTEST_OUT, ...parts) + (jpg ? '' : '.png');
  if (!inside(p, SELFTEST_OUT)) throw new Error('Outside selftest-out');
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, jpg ? img.toJPEG(94) : img.toPNG());
  return p;
});
// Self-test only: run code as if the user had clicked (full screen needs a user gesture).
ipcMain.handle('selftest:gesture', async (_e, code: string) => (SELFTEST ? win!.webContents.executeJavaScript(code, true) : null));
// Where the window's processor time goes (seconds since start): script, style, layout, all tasks.
ipcMain.handle('selftest:metrics', async () => {
  if (!SELFTEST) throw new Error('Only in self-tests');
  const d = win!.webContents.debugger;
  if (!d.isAttached()) { d.attach('1.3'); await d.sendCommand('Performance.enable'); }
  const r = (await d.sendCommand('Performance.getMetrics')) as { metrics: { name: string; value: number }[] };
  const out: Record<string, number> = Object.fromEntries(r.metrics.filter((m) => /Duration|Count|Nodes/.test(m.name)).map((m) => [m.name, m.value]));
  // Processor use of each kind of process since the last call (% of one core), and memory (MB).
  for (const p of app.getAppMetrics()) {
    const k = p.type === 'Tab' ? 'renderer' : p.type === 'GPU' ? 'gpu' : p.type === 'Browser' ? 'main' : 'other';
    out[`cpu.${k}`] = (out[`cpu.${k}`] ?? 0) + p.cpu.percentCPUUsage;
    out.cpu = (out.cpu ?? 0) + p.cpu.percentCPUUsage;
    out.memMB = (out.memMB ?? 0) + p.memory.workingSetSize / 1024;
  }
  return out;
});
// Real mouse and key presses (proper hit-testing and pointer capture), for interface tests.
ipcMain.handle('selftest:input', (_e, ev: Electron.MouseInputEvent | Electron.KeyboardInputEvent) => { if (SELFTEST) win!.webContents.sendInputEvent(ev); });
ipcMain.handle('selftest:out', (_e, name: string) => path.join(SELFTEST_OUT, path.basename(name)));
// Self-test only: pretend memory cards, and a look at what was copied. Stays inside selftest-out.
ipcMain.handle('selftest:files', async (_e, what: string, a: string, b: string | number | Uint8Array) => {
  if (!SELFTEST) throw new Error('Only in self-tests');
  const here = (p: string) => { const f = path.resolve(SELFTEST_OUT, p); if (!inside(f, SELFTEST_OUT)) throw new Error('Outside selftest-out'); return f; };
  if (what === 'copy') { const to = here(b as string); await mkdir(path.dirname(to), { recursive: true }); await copyFile(path.isAbsolute(a) && canRead(a) ? a : here(a), to, fsFlags.COPYFILE_FICLONE); }
  if (what === 'write') { const to = here(a); await mkdir(path.dirname(to), { recursive: true }); await writeFile(to, b as string | Uint8Array); }
  if (what === 'move') { await mkdir(path.dirname(here(b as string)), { recursive: true }); await rename(here(a), here(b as string)); }
  if (what === 'remove' && /^(drives|imported|away)/.test(a)) await rm(here(a), { recursive: true, force: true });
  if (what === 'mkdir') await mkdir(here(a), { recursive: true });
  if (what === 'hash') return createHash('sha256').update(await readFile(path.isAbsolute(a) ? a : here(a))).digest('hex');
  if (what === 'open') return handles.size;
  if (what === 'dest') await importer.setDest(a ? here(a) : undefined);
  if (what === 'forget') await importer.forget();
  if (what === 'slow') importer.setSlow(b as number);
  if (what === 'list') {
    const walk = async (d: string): Promise<string[]> => (await Promise.all((await readdir(d, { withFileTypes: true }).catch(() => [])).map(async (e) => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) return walk(p);
      const s = await stat(p);
      return [`${path.relative(here(a), p)}|${s.size}|${Math.round(s.mtimeMs / 1000)}`];
    }))).flat();
    return (await walk(here(a))).sort();
  }
  return null;
});
// The last lines the window printed, so a test that hangs or crashes says where it got to.
const selftestTail: string[] = [];
let selftestFinished = false;
async function selftestReport(report: unknown) {
  if (selftestFinished) return;
  selftestFinished = true;
  await mkdir(SELFTEST_OUT, { recursive: true });
  await writeFile(path.join(SELFTEST_OUT, 'report.json'), JSON.stringify(report, null, 2));
}
ipcMain.handle('selftest:done', async (_e, report: unknown) => {
  if (!SELFTEST) throw new Error('Only in self-tests');
  await selftestReport(report);
  setTimeout(() => app.quit(), 200);
});
if (SELFTEST) {
  // A test that never finishes writes what it was doing and stops (scripts/selftest.sh gives the
  // limit; a bare run gets 30 minutes), instead of running on until something kills it.
  const limit = Number(process.argv.find((a) => a.startsWith('--selftest-timeout='))?.split('=')[1]) || 1800;
  setTimeout(() => {
    void selftestReport({ error: `Timed out after ${limit} s: the test never finished. Last lines from the window are under lastLines.`, fails: [`timed out after ${limit} s`], lastLines: selftestTail }).finally(() => app.exit(1));
  }, limit * 1000).unref();
  app.on('render-process-gone', (_e, _wc, d) => {
    if (d.reason === 'clean-exit') return;
    void selftestReport({ error: `The window stopped (${d.reason}, exit code ${d.exitCode}) before the test finished.`, fails: [`window stopped: ${d.reason}`], lastLines: selftestTail }).finally(() => app.exit(1));
  });
}

// --- Window appearance & menu bar ---------------------------------------------------------------

const MAC = process.platform === 'darwin';
// The window follows the app's theme: light/dark, and the see-through material behind panels.
ipcMain.handle('ui:window', (_e, o: { mode: 'auto' | 'light' | 'dark'; translucent: boolean }) => {
  nativeTheme.themeSource = o.mode === 'light' || o.mode === 'dark' ? o.mode : 'system';
  if (MAC && win) win.setVibrancy(o.translucent ? 'under-window' : null);
});

// --- Updates -------------------------------------------------------------------
const updater = setupUpdater({
  enabled: app.isPackaged && !SELFTEST,
  send: (s) => win?.webContents.send('update:state', s),
  busy: () => (importer.busy() ? 'Recordings are still being copied from the card. Restart to update once that’s done.' : null),
});
ipcMain.handle('update:state', () => updater.state());
ipcMain.handle('update:check', () => updater.check());
ipcMain.handle('update:install', () => updater.install());
ipcMain.handle('update:releases', (_e, url?: string) => updater.openReleases(url));

// --- AI models (see models.ts) ----------------------------------------------------------
ipcMain.handle('models:list', () => modelStates());
ipcMain.handle('models:download', async (e, id: string) => {
  let shown = 0;
  try {
    await downloadModel(id, (f) => { if (f - shown > 0.005 || f >= 1) { shown = f; if (!e.sender.isDestroyed()) e.sender.send('models:progress', id, f); } });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
});
ipcMain.handle('models:cancel', (_e, id: string) => cancelModel(id));
ipcMain.handle('models:remove', (_e, id: string) => removeModel(id));
ipcMain.handle('models:read', async (_e, id: string, name: string) => asBytes(await readModelFile(id, name)));

const send = (cmd: string) => () => win?.webContents.send('menu:command', cmd);
/** The menu bar. Shortcuts are handled in the window (they can be changed), so none are set here. */
function buildMenu() {
  const it = (label: string, cmd: string): MenuItemConstructorOptions => ({ label, click: send(cmd) });
  const sep: MenuItemConstructorOptions = { type: 'separator' };
  const template: MenuItemConstructorOptions[] = [
    ...(MAC ? [{ label: app.name, submenu: [{ role: 'about' }, it('Check for Updates…', 'checkUpdates'), sep, it('Customize…', 'customize'), sep, { role: 'services' }, sep, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, sep, { role: 'quit' }] as MenuItemConstructorOptions[] }] : []),
    { label: 'File', submenu: [it('Import Media…', 'import'), it('Import from Memory Card…', 'card'), it('Add Music…', 'music'), sep, it('Projects…', 'projects'), it('New Project', 'newProject'), it('Open Project…', 'open'), sep, it('Save Project', 'save'), it('Save Project As…', 'saveAs'), sep, it('Export Video…', 'export'), it('Save Frame…', 'grab'), sep, MAC ? { role: 'close' } : { role: 'quit' }] },
    { label: 'Edit', submenu: [it('Undo', 'undo'), it('Redo', 'redo'), sep, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, sep, it('Split', 'split'), it('Split and Delete Left', 'delLeft'), it('Split and Delete Right', 'delRight'), it('Duplicate Clip', 'duplicate'), it('Delete', 'delete'), sep, it('Add Keyframe', 'keyframe'), it('Add Marker', 'marker'), it('Add Text', 'text'), it('Track Subject…', 'track')] },
    { label: 'View', submenu: [it('Media', 'toggleMedia'), it('Inspector', 'toggleInspector'), it('Timeline', 'toggleTimeline'), it('Markers', 'markersPanel'), it('Scopes', 'scopesPanel'), sep, it('Customize…', 'customize'), it('Arrange Interface', 'arrange'), it('Undo Interface Change', 'undoUi'), sep, it('Show Before / After', 'compare'), it('Full-Screen Preview', 'fullscreen'), { role: 'togglefullscreen', label: 'Enter Full Screen Window' }, ...(app.isPackaged ? [] : [sep, { role: 'reload' }, { role: 'toggleDevTools' }] as MenuItemConstructorOptions[])] },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, ...(MAC ? [sep, { role: 'front' }] as MenuItemConstructorOptions[] : [])] },
    { label: 'Help', submenu: [...(MAC ? [] : [it('Check for Updates…', 'checkUpdates'), sep]), it('Show Tour Again', 'tour'), it('Welcome Screen', 'welcome'), sep, it('Keyboard Shortcuts', 'shortcuts'), sep, it('Report a Problem…', 'report'), sep, { label: 'Third-Party Notices', click: () => void openNotices() }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  buildMenu();
  win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1100,
    minHeight: 700,
    // On a Mac the app's toolbar is the title bar, and panels sit on the system material.
    backgroundColor: MAC ? '#00000000' : nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ececf0',
    ...(MAC ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 18, y: 19 }, vibrancy: 'under-window' as const, visualEffectState: 'followWindow' as const } : {}),
    title: APP_NAME,
    icon: devIcon,
    show: !HIDDEN,
    focusable: !HIDDEN,
    // (Full screen then fills the hidden window instead of taking over a display.)
    fullscreenable: !HIDDEN,
    skipTaskbar: HIDDEN,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  if (HIDDEN) win.webContents.setAudioMuted(true);
  win.on('close', (e) => {
    if (!importer.busy() || SELFTEST) return;
    const go = dialog.showMessageBoxSync(win!, { type: 'warning', message: 'Recordings are still being copied from the card.', detail: 'Closing now stops the import. What was copied completely is kept, and nothing on the card changes.', buttons: ['Keep Importing', 'Stop and Close'], defaultId: 0, cancelId: 0 });
    if (go === 0) e.preventDefault();
  });
  win.on('enter-full-screen', () => win?.webContents.send('win:fullscreen', true));
  win.on('leave-full-screen', () => win?.webContents.send('win:fullscreen', false));
  win.webContents.on('console-message', (e) => {
    if (SELFTEST) {
      console.log(`[renderer] ${e.message}`);
      selftestTail.push(e.message.slice(0, 400));
      if (selftestTail.length > 40) selftestTail.shift();
    }
    // Uncaught errors, failed promises and GPU errors in the window all arrive here.
    const level = consoleLevel(e.level, e.message);
    if (level) log(level, 'window', e.message);
  });
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(RENDERER_HTML);
}
const RENDERER_HTML = path.join(__dirname, '../renderer/index.html');
// Web links open in the browser; nothing else may replace the editor's page.
guardNavigation(() => process.env.ELECTRON_RENDERER_URL || pathToFileURL(RENDERER_HTML).href, (m) => log('warn', 'window', m));

// --- Files opened from Finder / Explorer (double-click, Open With, dropped on the Dock icon) ---
const opened: string[] = [];
let loaded = false;
const isOpenable = (p: string) => path.isAbsolute(p) && (hasExt(p, ['acproj']) || hasExt(p, VIDEO_EXT) || hasExt(p, AUDIO_EXT));
async function deliverOpened() {
  if (!win || !loaded || !opened.length) return;
  const paths = opened.splice(0);
  const project = paths.find((p) => hasExt(p, ['acproj']));
  if (project) {
    try {
      const text = await readFile(project, 'utf8');
      allowProjectMedia(text);
      await projects.remember(project, { opened: Date.now() });
      win.webContents.send('open:project', { path: project, text });
    } catch { /* unreadable: ignore */ }
  }
  const media = paths.filter((p) => !hasExt(p, ['acproj']));
  if (media.length) win.webContents.send('open:media', await importable(media));
  if (win.isMinimized()) win.restore();
  win.focus();
}
const openPaths = (paths: string[]) => { opened.push(...paths.filter(isOpenable)); void deliverOpened(); };
app.on('open-file', (e, p) => { e.preventDefault(); openPaths([p]); });
// One copy of the app: opening it again (or a file with it) goes to the window already open.
if (!SELFTEST && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', (_e, argv) => {
  openPaths(argv.slice(1));
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});
openPaths(process.argv.slice(app.isPackaged ? 1 : 2));

app.whenReady().then(() => {
  if (!HIDDEN && devIcon) app.dock?.setIcon(devIcon);
  createWindow();
  void removeRetiredModels();
  // Smooth slow motion used to make copies of clips here; it's made while exporting now.
  void rm(path.join(app.getPath('userData'), 'ai-copies'), { recursive: true, force: true }).catch(() => {});
  win!.webContents.on('did-finish-load', () => { loaded = true; setTimeout(() => void deliverOpened(), 1500); });
});
app.on('window-all-closed', () => app.quit());
let closing = false;
app.on('will-quit', (e) => {
  if (importer.busy() && !closing) { closing = true; e.preventDefault(); void importer.close().then(() => app.quit()); return; }
  for (const h of handles.values()) void h.close();
  for (const h of writeHandles.values()) void h.close();
});
