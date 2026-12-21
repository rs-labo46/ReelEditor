// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  addClip,
  addSource,
  checkEdit,
  cropRect,
  EMPTY,
  MAX_BYTES,
  moveClip,
  removeClip,
  removeLocalSource,
  seconds,
  setCrop,
  splitClip,
  trimClip,
  updateClip,
  validClip,
} from "../src/editor/edit";
import type { Clip, LocalSource } from "../src/editor/types";
function source(id = "s", size = 5): LocalSource {
  const file = new File(["video"], "test.mp4", { type: "video/mp4" });
  Object.defineProperty(file, "size", { value: size });
  return {
    localId: id,
    file,
    url: `blob:${id}`,
    info: {
      durationUs: 4_000_000,
      width: 720,
      height: 1280,
      rotation: 0,
      hasAudio: false,
      sizeBytes: size,
      fpsNum: 30,
      fpsDen: 1,
      videoOriginUs: 0,
      audioOffsetUs: null,
      audioLayout: "",
      videoCodec: "h264",
      audioCodec: null,
      sampleAspectRatio: { num: 1, den: 1 },
    },
  };
}
const prepared = () => addClip(addSource(EMPTY, source()), "s", "c");
describe("編集状態の境界・不変条件", () => {
  it("素材の容量、本数、重複、版番号を検査する", () => {
    const s = addSource(EMPTY, source("a", MAX_BYTES));
    expect(() => addSource(s, source("a"))).toThrow();
    expect(() => addSource(s, source("b", 0))).toThrow();
    expect(() => addSource(s, source("b", MAX_BYTES + 1))).toThrow();
    const three = addSource(
      addSource(s, source("b", MAX_BYTES)),
      source("c", MAX_BYTES),
    );
    expect(three.sources).toHaveLength(3);
    expect(() => addSource(three, source("d"))).toThrow();
    expect(() =>
      addSource({ ...EMPTY, revision: Number.MAX_SAFE_INTEGER }, source()),
    ).toThrow();
    expect(() =>
      addSource(
        { ...EMPTY, sources: [source("a", 3 * MAX_BYTES)] },
        source("b"),
      ),
    ).toThrow();
  });
  it("素材削除は関連する場面も削除する", () => {
    const s = prepared();
    expect(() => removeLocalSource(s, "missing")).toThrow();
    const next = addClip(addSource(s, source("b")), "b", "d");
    expect(removeLocalSource(next, "s").clips.map((c) => c.id)).toEqual(["d"]);
    expect(next.sources).toHaveLength(2);
  });
  it("追加・分割・移動・削除の不正IDと位置を拒否する", () => {
    const s = prepared();
    const three = addClip(addClip(s, "s", "d"), "s", "e");
    for (const fn of [
      () => addClip(s, "missing", "d"),
      () => addClip(s, "s", ""),
      () => addClip(s, "s", "c"),
      () => addClip(three, "s", "f"),
      () => splitClip(s, "missing", 1, "d"),
      () => splitClip(three, "c", 1, "f"),
      () => splitClip(s, "c", 1.5, "d"),
      () => splitClip(s, "c", 1, ""),
      () => splitClip({ ...s, revision: Number.MAX_SAFE_INTEGER }, "c", 1, "d"),
      () => trimClip(s, "missing", 0, 1),
      () => setCrop(s, "missing", 0, 0),
      () => updateClip(s, "missing", s.clips[0]),
      () => moveClip(s, "missing", 0),
      () => moveClip(s, "c", 0.5),
      () => moveClip(s, "c", -1),
      () => moveClip(s, "c", 1),
      () => removeClip(s, "missing"),
    ])
      expect(fn).toThrow();
    expect(moveClip(s, "c", 0)).toBe(s);
    expect(trimClip(s, "c", 0, 4_000_000)).toBe(s);
    expect(setCrop(s, "c", 5000, 5000)).toBe(s);
    expect(removeClip(s, "c").clips).toEqual([]);
  });
  it("クリップの元動画参照、時間、画面位置を検査する", () => {
    const s = prepared();
    const c = s.clips[0];
    const src = s.sources[0];
    expect(validClip(c, src)).toBe(true);
    expect(validClip(c, undefined)).toBe(false);
    expect(validClip(c, source("other"))).toBe(false);
    const invalid: Partial<Clip>[] = [
      { startUs: 0.5 },
      { endUs: 1.5 },
      { startUs: -1 },
      { startUs: c.endUs },
      { endUs: c.endUs + 1 },
      { cropX: -1 },
      { cropY: 10001 },
      { cropX: 1.5 },
    ];
    for (const patch of invalid) {
      expect(validClip({ ...c, ...patch }, src)).toBe(false);
      expect(() => updateClip(s, "c", { ...c, ...patch })).toThrow();
    }
    expect(() => checkEdit({ ...s, sources: [] }, false)).toThrow();
    expect(() => checkEdit(EMPTY, false)).toThrow();
    expect(() => checkEdit(EMPTY, true)).not.toThrow();
    expect(() =>
      checkEdit(
        {
          ...s,
          clips: Array.from({ length: 4 }, (_, i) => ({
            ...c,
            id: String(i),
            endUs: 1_000_000,
          })),
        },
        false,
      ),
    ).toThrow();
    expect(() => seconds(-1)).toThrow();
  });
  it("回転・SAR・画面位置を検査する", () => {
    expect(cropRect(1280, 720, 90, 1, 0, 0)).toMatchObject({
      fullW: 720,
      fullH: 1280,
      x: 0,
      y: 0,
    });
    expect(cropRect(1280, 720, 270, 1, 10000, 10000)).toMatchObject({
      fullW: 720,
      fullH: 1280,
      x: 0,
      y: 0,
    });
    expect(cropRect(720, 1280, 0, 2, 10000, 0)).toMatchObject({
      fullW: 1440,
      fullH: 1280,
      x: 720,
    });
    const invalid: [number, number, number, number, number, number][] = [
      [1.5, 1280, 0, 1, 0, 0],
      [720, 1.5, 0, 1, 0, 0],
      [720, 0, 0, 1, 0, 0],
      [720, 1280, 45, 1, 0, 0],
      [720, 1280, 0, Infinity, 0, 0],
      [720, 1280, 0, 1, -1, 0],
      [720, 1280, 0, 1, 0, 0.5],
    ];
    for (const args of invalid) expect(() => cropRect(...args)).toThrow();
  });
});
