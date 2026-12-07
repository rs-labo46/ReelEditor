import { describe, expect, it } from "vitest";
import { encodingProgress } from "../src/export/progress";

describe("MP4書き出し進捗", () => {
  it("出力フレーム数から求めた動画時間を基準にする", () => {
    // 300フレーム = 10秒。5秒処理した時点で変換工程の半分。
    expect(encodingProgress(0, 300)).toBe(15);
    expect(encodingProgress(5_000_000, 300)).toBe(52);
    expect(encodingProgress(10_000_000, 300)).toBe(90);
  });
  it("異常な時刻や範囲外の値で100%を表示しない", () => {
    expect(encodingProgress(-1, 300)).toBe(15);
    expect(encodingProgress(Infinity, 300)).toBe(15);
    expect(encodingProgress(1_000_000, 0)).toBe(15);
    expect(encodingProgress(20_000_000, 300)).toBe(90);
  });
});
