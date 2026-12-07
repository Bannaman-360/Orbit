import type { ByteReader } from '@ace/engine';
import type { OrientationData } from '@ace/telemetry';
import type { CardRecording, ImportEvent } from '../../main/card';
import type { UpdateState } from '../../main/updater';
import type { ModelState } from '../../main/models';
import type { LicenceState } from '../../main/licence';
export type { LicenceState };
export type { ModelState };
export type { UpdateState };

export interface Card { root: string; name: string }
/** A saved project, as the Projects page lists it. */
export interface ProjectEntry { path: string; name: string; modified: number; inLibrary: boolean; thumb?: string; clips?: number; durationUs?: number }
export interface ProjectMeta { thumb?: string; clips?: number; durationUs?: number }
/** `copies`: where it was imported to, if those files are still there. */
export type ListedRecording = CardRecording & { imported: boolean; copies: string[] | null };
export type { ImportEvent };

/** What a set of files and folders held that can be imported. */
export interface FoundMedia { video: string[]; audio: string[]; skipped: { name: string; why: string }[] }

export interface AceApi {
  info(): Promise<{ selftest: boolean; selftestMode: string; selftestArgs?: Record<string, string>; fixtures: string; packaged?: boolean; name?: string; version?: string; versions: Record<string, string> }>;
  openMediaDialog(): Promise<FoundMedia>;
  importPaths(paths: string[]): Promise<FoundMedia>;
  /** 10-bit HEVC / ProRes: which this computer can write (by encoder name). */
  /** Notes a problem in the log (Help → Report a Problem). */
  logError(source: string, message: string): void;
  reportText(gpu: string): Promise<string>;
  reportCopy(text: string): Promise<void>;
  reportReveal(): Promise<void>;
  /** Puts text on the clipboard. */
  copyText(text: string): Promise<void>;
  /** Self-tests: what would have been copied. */
  selftestCopied(): Promise<string>;
  proxyUsage(): Promise<{ files: number; bytes: number }>;
  proxyClear(): Promise<void>;
  proxyReveal(): Promise<void>;
  /** Looks for missing files in a folder the user picks (null: they cancelled). */
  relink(wanted: { path: string; size?: number }[], folder?: string): Promise<{ folder: string; matches: { from: string; to: string; how: string }[] } | null>;
  encoderAvailable(): Promise<{ hevc10?: string; prores?: string }>;
  /** Pro licence, trial and the free plan's 1080p count. */
  licenceState(): Promise<LicenceState>;
  licenceActivate(key: string): Promise<{ state?: LicenceState; error?: string }>;
  licenceRemove(): Promise<LicenceState>;
  licenceStartTrial(): Promise<{ state?: LicenceState; error?: string }>;
  /** A free 1080p export is starting: ok false when the month's are used up. */
  licenceClaimHd(): Promise<{ ok: boolean; claim?: string; state: LicenceState }>;
  licenceRefundHd(claim: string): Promise<LicenceState>;
  licenceSpendHd(claim: string): Promise<void>;
  licenceBuy(): Promise<void>;
  licenceSelftestReset(): Promise<void>;
  encoderStart(o: { path: string; width: number; height: number; fps: number; kind: 'hevc10' | 'prores'; bitrate: number; exact?: boolean; layout: 'p010le' | 'p210le'; audio?: Uint8Array }): Promise<number>;
  encoderFrame(id: number, data: Uint8Array): Promise<void>;
  encoderFinish(id: number): Promise<void>;
  encoderCancel(id: number): Promise<void>;
  pathsOf(files: File[]): string[];
  /** Files opened with the app from Finder / Explorer. */
  onOpenProject(f: (p: { path: string; text: string }) => void): void;
  onOpenMedia(f: (found: FoundMedia) => void): void;
  openAudioDialog(): Promise<string[]>;
  openLutDialog(): Promise<string | null>;
  openProjectDialog(): Promise<{ path: string; text: string } | null>;
  openThemeDialog(): Promise<string | null>;
  /** Every saved project, most recently changed first. */
  projectsList(): Promise<ProjectEntry[]>;
  projectsOpen(path: string): Promise<{ path: string; text: string }>;
  /** Saves to `path`, or as a new project called `name` in the Projects folder. Returns where it went. */
  projectsSave(o: { path?: string; name?: string; text: string; meta?: ProjectMeta }): Promise<string>;
  projectsRename(path: string, name: string): Promise<string>;
  projectsDuplicate(path: string): Promise<string>;
  /** Moves a Projects-folder project to the Trash; one saved elsewhere just leaves the list. */
  projectsRemove(path: string): Promise<void>;
  projectsReveal(path: string): Promise<void>;
  /** Updates from GitHub Releases (downloaded in the background, installed on Restart). */
  updateState(): Promise<UpdateState>;
  updateCheck(): Promise<UpdateState>;
  /** Quits and installs; returns why not, if it can't now. */
  updateInstall(): Promise<string | null>;
  openReleases(url?: string): Promise<void>;
  onUpdate(f: (s: UpdateState) => void): void;
  /** AI models: which are downloaded, downloading one (progress comes through onModelProgress), removing one, reading a file of one. */
  modelsList(): Promise<ModelState[]>;
  /** Improved copies of clips (AI): where one goes, finishing or discarding it, space used, deleting them all. */
  modelsDownload(id: string): Promise<{ ok: boolean; error?: string }>;
  modelsCancel(id: string): Promise<void>;
  modelsRemove(id: string): Promise<void>;
  modelsRead(id: string, name: string): Promise<Uint8Array>;
  onModelProgress(f: (id: string, fraction: number) => void): () => void;
  setWindow(o: { mode: 'auto' | 'light' | 'dark'; translucent: boolean }): Promise<void>;
  /** Menu bar choices. */
  onCommand(f: (cmd: string) => void): void;
  onWindowFullscreen(f: (on: boolean) => void): void;
  saveDialog(kind: 'project' | 'video' | 'mov' | 'image' | 'theme' | 'lut' | 'srt', defaultName: string): Promise<string | null>;
  /** Choose a folder for batch exports (files may then be made in it). */
  exportFolderDialog(): Promise<string | null>;
  /** A free file name in that folder, which may then be written. */
  pathInFolder(dir: string, name: string, ext: 'mp4' | 'mov'): Promise<string>;
  /** Shows an exported file in Finder / Explorer. */
  reveal(path: string): Promise<void>;
  stat(path: string): Promise<{ path: string; size: number }>;
  /** Files of the same chaptered recording, in order. */
  chapters(path: string): Promise<{ path: string; part: number }[]>;
  /** The other file of an Insta360 recording kept one lens a file (`second`: it holds the second lens), or null. */
  lensPair(path: string): Promise<{ path: string; second: boolean } | null>;
  read(path: string, offset: number, length: number): Promise<Uint8Array>;
  readAll(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array | string): Promise<string>;
  beginExport(destination: string): Promise<string>;
  endExport(temp: string, publish: boolean): Promise<void>;
  createFile(path: string): Promise<void>;
  writeAt(path: string, position: number, data: Uint8Array): Promise<void>;
  closeFile(path: string): Promise<void>;
  /** Closes and deletes a file being written (a cancelled or failed export). */
  discardFile(path: string): Promise<void>;
  /** Stops keeping a file open. */
  release(path: string): Promise<void>;
  cards(): Promise<Card[]>;
  scanCard(root: string): Promise<ListedRecording[]>;
  cardThumb(id: string): Promise<Uint8Array | null>;
  importDest(): Promise<{ path: string; free: number | null }>;
  chooseImportDest(): Promise<{ path: string; free: number | null }>;
  importCard(ids: string[]): Promise<void>;
  /** 'playing' / 'still': whether something plays, so a running import steps aside for it. */
  importControl(what: 'pause' | 'resume' | 'stop' | 'playing' | 'still'): Promise<void>;
  onCards(f: (cards: Card[]) => void): void;
  onImport(f: (e: ImportEvent) => void): void;
  selftestFiles(what: string, a?: string, b?: string | number | Uint8Array): Promise<unknown>;
  proxyPath(src: string, level: number, tag?: string): Promise<{ path: string; exists: boolean }>;
  /** Where a file's motion worked out from its picture is kept. */
  motionPath(src: string): Promise<{ path: string; exists: boolean }>;
  /** Where the words spoken in a file are kept. */
  wordsPath(src: string): Promise<{ path: string; exists: boolean }>;
  /** Where a file's sound levels and spectrum are kept once worked out. */
  soundPath(src: string, tag: string): Promise<{ path: string; exists: boolean }>;
  /** Where a file's sound with the voice cleaned up is kept. */
  voicePath(src: string, tag: string): Promise<{ path: string; exists: boolean }>;
  proxyFinish(file: string): Promise<void>;
  proxyDiscard(file: string): Promise<void>;
  listFixtures(): Promise<string[]>;
  orientation(path: string, req: unknown): Promise<OrientationData>;
  /** One satellite map tile's image bytes (JPEG), or null when it can't be fetched (offline) or the tile is bad. */
  mapTile(kind: 'satellite', z: number, x: number, y: number): Promise<Uint8Array | null>;
  /** Several satellite map tiles at once; null in a place means that tile couldn't be fetched. */
  mapTiles(kind: 'satellite', tiles: [number, number, number][]): Promise<(Uint8Array | null)[]>;
  /** A rendered trail map kept from last time, or null. */
  mapImageRead(key: string): Promise<Uint8Array | null>;
  /** Keeps a rendered trail map (PNG) for next time; false when it can't be written. */
  mapImageWrite(key: string, data: Uint8Array): Promise<boolean>;
  autosaveLoad(): Promise<string | null>;
  autosaveSave(text: string): Promise<void>;
  /** Keeps the last session under another name; the app starts fresh next time. */
  autosaveAside(): Promise<void>;
  capture(name: string): Promise<string>;
  selftestMetrics(): Promise<Record<string, number>>;
  selftestInput(ev: Record<string, unknown>): Promise<void>;
  selftestOut(name: string): Promise<string>;
  selftestGesture(code: string): Promise<unknown>;
  selftestDone(report: unknown): Promise<void>;
}

declare global {
  interface Window {
    ace: AceApi;
  }
}

export const ace = window.ace;

/** ByteReader backed by the main process. */
export function ipcReader(path: string, size: number): ByteReader {
  return {
    size,
    read: (offset, length) => ace.read(path, offset, Math.min(length, size - offset)),
  };
}

export const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
