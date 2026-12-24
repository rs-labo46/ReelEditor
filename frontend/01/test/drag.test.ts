import { describe, expect, it } from "vitest";
import { dragPreview } from "../src/editor/drag";

// 5秒ずつのクリップ（各480px、隙間1px）を想定する。
const equal = [
  { left: 0, right: 480 },
  { left: 481, right: 961 },
];

describe("ドラッグ中の位置計算", () => {
  it("右へ動かすと隣の中央を越えた時点で移動先が変わる", () => {
    expect(dragPreview(equal, 0, 240)).toEqual({
      to: 0,
      offset: 240,
      shift: 0,
    });
    expect(dragPreview(equal, 0, 241)).toEqual({
      to: 1,
      offset: 241,
      shift: -481,
    });
  });

  it("左方向も同じ距離で判定し、元に戻すと移動先が戻る", () => {
    expect(dragPreview(equal, 1, -240).to).toBe(1);
    expect(dragPreview(equal, 1, -241)).toEqual({
      to: 0,
      offset: -241,
      shift: 481,
    });
    expect(dragPreview(equal, 1, -100).to).toBe(1);
  });

  it("長いクリップから短いクリップへ移動しても長い方の幅は要求しない", () => {
    const bounds = [
      { left: 0, right: 768 },
      { left: 769, right: 961 },
    ];
    expect(dragPreview(bounds, 0, 96).to).toBe(0);
    expect(dragPreview(bounds, 0, 97)).toEqual({
      to: 1,
      offset: 97,
      shift: -769,
    });
    expect(dragPreview(bounds, 0, 900).offset).toBe(193);
  });

  it("3場面を一度に越えた場合も通過したクリップをずらす", () => {
    const bounds = [
      { left: 0, right: 100 },
      { left: 101, right: 301 },
      { left: 302, right: 602 },
    ];
    expect(dragPreview(bounds, 0, 360).to).toBe(2);
    expect(dragPreview(bounds, 0, 360).shift).toBe(-101);
    expect(dragPreview(bounds, 2, -999)).toEqual({
      to: 0,
      offset: -302,
      shift: 301,
    });
  });
});

it("移動量0と左端より外のドラッグでは並び順を変えない", () => {
  expect(dragPreview(equal, 0, 0)).toEqual({ to: 0, offset: 0, shift: 0 });
  expect(dragPreview(equal, 0, -10)).toEqual({ to: 0, offset: 0, shift: 0 });
  expect(dragPreview(equal, 1, 10)).toEqual({ to: 1, offset: 0, shift: 0 });
});
