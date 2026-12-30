import { describe, expect, it } from "vitest";

import { moveClip, snapTime, splitClipAt, trimClipEnd } from "@melodystory/timeline-engine";

const clip = { id: "clip-1", start_time: 12, end_time: 18, locked: false };

describe("timeline editing", () => {
  it("moves an unlocked clip and clamps it to the song duration", () => {
    expect(moveClip(clip, 3.5, 218)).toMatchObject({ start_time: 15.5, end_time: 21.5 });
    expect(moveClip(clip, 400, 218)).toMatchObject({ start_time: 212, end_time: 218 });
    expect(moveClip(clip, -40, 218)).toMatchObject({ start_time: 0, end_time: 6 });
    expect(clip).toMatchObject({ start_time: 12, end_time: 18 });
  });

  it("never changes a locked clip", () => {
    const locked = { ...clip, locked: true };
    expect(moveClip(locked, 3, 218)).toBe(locked);
    expect(trimClipEnd(locked, 15)).toBe(locked);
    expect(splitClipAt(locked, 15)).toBeNull();
  });

  it("trims to a minimum duration and splits only inside the clip", () => {
    expect(trimClipEnd(clip, 1)).toMatchObject({ start_time: 12, end_time: 12.25 });
    const parts = splitClipAt(clip, 15);
    expect(parts).not.toBeNull();
    expect(parts?.[0]).toMatchObject({ id: "clip-1", start_time: 12, end_time: 15 });
    expect(parts?.[1]).toMatchObject({ id: "clip-1-b", start_time: 15, end_time: 18 });
    expect(splitClipAt(clip, 12.05)).toBeNull();
  });

  it("snaps to the selected musical subdivision", () => {
    const snapped = snapTime(1.1, 120, 2); // half-beats at 120 BPM are 0.25 seconds
    expect(snapped).toBe(1);
    expect(snapTime(1.14, 120, 2)).toBe(1.25);
    expect(snapTime(1.1, 0, 2)).toBe(1.1);
  });
});
