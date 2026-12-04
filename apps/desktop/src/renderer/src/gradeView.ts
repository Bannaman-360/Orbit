// What the preview shows for grading, outside the edit itself: the scopes (fed from the finished
// picture of one clip) and the qualifier's matte. Set by the Scopes panel and the Color panel,
// read by the preview's draw loop.

export const gradeView = {
  /** The scopes want a new picture (the Scopes panel is open). */
  scopes: null as null | { device: GPUDevice; analyse: (tex: GPUTexture, enc: GPUCommandEncoder) => void; drawn: () => void },
  /** When the scopes last got one (ms). */
  last: 0,
  /** The clip the scopes read (the one being graded); missing = the bottom layer. */
  clipId: null as string | null,
  /** Shows what one of this clip's qualifiers picks, in grey. */
  matteClip: null as string | null,
  /** Which qualifier (its place in the clip's list). */
  matteIndex: 0,
};

/** The renderer's matte number for a clip: the place of the shown qualifier among those switched on (-1 = none). */
export function matteFor(clip: { id: string; qualifiers?: { off?: boolean }[]; off?: string[] }): number {
  const list = clip.qualifiers ?? [];
  const q = list[gradeView.matteIndex];
  if (gradeView.matteClip !== clip.id || !q || q.off || clip.off?.includes('qualifier')) return -1;
  return list.slice(0, gradeView.matteIndex).filter((x) => !x.off).length;
}

/** Scopes refresh at most this often (ms): enough to follow a grade, light on playback. */
export const SCOPE_EVERY_MS = 90;
