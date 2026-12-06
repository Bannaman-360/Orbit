import { describe, expect, it } from 'vitest';
import { captionOverlays, makeCaptions } from './captions';
import { newTextOverlay } from './overlays';
import { addClip, addMarker, clipStarts, emptyTimeline, newClip, timelineDuration } from './timeline';
import { cutRange, cutTranscript, transcriptWords } from './textEdit';

const S = 1e6;

/** Two 4-second clips of the same file, with speech captioned over them. */
function edit(said: { startUs: number; endUs: number; text: string }[] = []) {
  const c = (inUs = 0) => ({ ...newClip('a.mp4', 8 * S, false), inUs, outUs: inUs + 4 * S });
  const tl = addClip(addClip(emptyTimeline(), c()), c(4 * S));
  return { ...tl, overlays: captionOverlays(makeCaptions(said)) };
}

describe('transcriptWords', () => {
  it('reads the captions, in order, and covers each caption exactly', () => {
    const tl = edit([
      { startUs: 1 * S, endUs: 2 * S, text: 'one two three' },
      { startUs: 3 * S, endUs: 4 * S, text: 'four' },
    ]);
    const words = transcriptWords(tl);
    expect(words.map((w) => w.text)).toEqual(['one', 'two', 'three', 'four']);
    expect(words[0]!.startUs).toBe(1 * S);
    expect(words[words.length - 1]!.endUs).toBe(4 * S);
    // Within a caption, each word holds some of it and they follow one another without a gap.
    const first = words.filter((w) => w.captionId === words[0]!.captionId);
    for (let i = 1; i < first.length; i++) expect(first[i]!.startUs).toBe(first[i - 1]!.endUs);
    expect(words.every((w) => w.endUs > w.startUs)).toBe(true);
  });

  it('gives a longer word more of the caption than a short one', () => {
    const words = transcriptWords(edit([{ startUs: 0, endUs: 2 * S, text: 'a extraordinary' }]));
    const [a, long] = [words[0]!, words[1]!];
    expect(long.endUs - long.startUs).toBeGreaterThan((a.endUs - a.startUs) * 2);
  });

  it('has nothing to say when there are no captions', () => {
    expect(transcriptWords(edit())).toEqual([]);
  });
});

describe('cutRange', () => {
  it('cuts a stretch out of one clip, keeps the recording either side, and closes the gap', () => {
    const tl = edit();
    const out = cutRange(tl, 1.5 * S, 2.5 * S);
    expect(timelineDuration(out)).toBe(7 * S);
    // The clip became the part before the cut and the part after it, still the same recording.
    expect(out.clips.length).toBe(3);
    const [a, b] = out.clips;
    expect(a!.id).toBe(tl.clips[0]!.id);
    expect([a!.inUs, a!.outUs]).toEqual([0, 1.5 * S]);
    expect([b!.inUs, b!.outUs]).toEqual([2.5 * S, 4 * S]);
    // The second clip moved up by the length of the cut.
    expect(clipStarts(out)[2]).toBe(3 * S);
  });

  it('cuts across a cut: the tail of one clip and the head of the next', () => {
    const out = cutRange(edit(), 3 * S, 5 * S);
    expect(timelineDuration(out)).toBe(6 * S);
    expect(out.clips.length).toBe(2);
    expect([out.clips[0]!.inUs, out.clips[0]!.outUs]).toEqual([0, 3 * S]);
    expect([out.clips[1]!.inUs, out.clips[1]!.outUs]).toEqual([5 * S, 8 * S]);
  });

  it('takes a clip that is wholly inside the cut with it', () => {
    const c = (inUs: number) => ({ ...newClip('a.mp4', 8 * S, false), inUs, outUs: inUs + 2 * S });
    const tl = addClip(addClip(addClip(emptyTimeline(), c(0)), c(2 * S)), c(4 * S));
    const out = cutRange(tl, 2 * S, 4 * S);
    expect(out.clips.length).toBe(2);
    expect([out.clips[0]!.inUs, out.clips[1]!.inUs]).toEqual([0, 4 * S]);
    expect(timelineDuration(out)).toBe(4 * S);
  });

  it('brings text and markers along with the pictures', () => {
    const base = edit();
    const tl = { ...base, overlays: [...base.overlays, newTextOverlay(6 * S, 7 * S, 'later')], markers: addMarker(base, 5 * S, 'a jump').tl.markers };
    const out = cutRange(tl, 1 * S, 2 * S);
    const text = out.overlays.find((o) => o.text === 'later')!;
    expect([text.startUs, text.endUs]).toEqual([5 * S, 6 * S]);
    expect(out.markers[0]!.t).toBe(4 * S);
  });

  it('trims a caption that the cut runs into', () => {
    const tl = edit([{ startUs: 1 * S, endUs: 2.5 * S, text: 'one two three four five' }]);
    const out = cutRange(tl, 1.5 * S, 2.5 * S);
    const cap = out.overlays.find((o) => o.caption)!;
    expect(cap.startUs).toBe(1 * S);
    expect(cap.endUs).toBe(1.5 * S);
  });

  it('does nothing for a cut too short to be made', () => {
    const tl = edit();
    expect(cutRange(tl, 1 * S, 1.02 * S)).toBe(tl);
  });
});

describe('cutTranscript', () => {
  it('deletes a filled pause from the start of a caption and cuts the edit at its end', () => {
    const tl = edit([{ startUs: 1 * S, endUs: 3 * S, text: 'um so let’s go' }]);
    const um = transcriptWords(tl)[0]!;
    const out = cutTranscript(tl, um.startUs, um.endUs);
    const left = transcriptWords(out);
    expect(left.map((w) => w.text)).toEqual(['so', 'let’s', 'go']);
    // The caption says only what is left, from where the next word starts.
    expect(left[0]!.startUs).toBe(1 * S);
    expect(out.overlays[0]!.text).toBe('so let’s go');
    // The edit is shorter by exactly the words' time; no picture is lost from the recording.
    expect(timelineDuration(tl) - timelineDuration(out)).toBe(um.endUs - um.startUs);
  });

  it('deletes a word from the middle of a sentence and keeps the rest of it', () => {
    const tl = edit([{ startUs: 1 * S, endUs: 4 * S, text: 'that was sick yeah' }]);
    const w = transcriptWords(tl).find((x) => x.text === 'yeah')!;
    const out = cutTranscript(tl, w.startUs, w.endUs);
    expect(transcriptWords(out).map((x) => x.text)).toEqual(['that', 'was', 'sick']);
    expect(out.overlays[0]!.text).toBe('that was sick');
  });

  it('takes a caption whose every word goes with them', () => {
    const tl = edit([
      { startUs: 1 * S, endUs: 1.7 * S, text: 'um' },
      { startUs: 2 * S, endUs: 3.5 * S, text: 'let’s go' },
    ]);
    const um = transcriptWords(tl)[0]!;
    const out = cutTranscript(tl, um.startUs, um.endUs);
    expect(out.overlays.filter((o) => o.caption).length).toBe(1);
    expect(transcriptWords(out).map((w) => w.text)).toEqual(['let’s', 'go']);
  });

  it('cuts two words that span a cut between clips', () => {
    const tl = edit([
      { startUs: 3 * S, endUs: 3.9 * S, text: 'one' },
      { startUs: 4.1 * S, endUs: 5 * S, text: 'two' },
    ]);
    const [one, two] = transcriptWords(tl);
    const out = cutTranscript(tl, one!.startUs, two!.endUs);
    expect(transcriptWords(out)).toEqual([]);
    expect(timelineDuration(out)).toBe(timelineDuration(tl) - (two!.endUs - one!.startUs));
    expect(out.clips.every((c) => c.outUs > c.inUs)).toBe(true);
  });
});
