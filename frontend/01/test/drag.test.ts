import { describe, expect, it } from "vitest";
import { dragPreview } from "../src/editor/drag";

// 5秒ずつのクリップ（各480px、隙間1px）を想定する。
const equal = [
  { left: 0, right: 480 },
  { left: 481, right: 961 },
];

describe("ドラッグ中の位置計算", () => {
  it("右へ25px動かすと長い隣のクリップと即座に入れ替わる", () => {
    expect(dragPreview(equal, 0, 24)).toEqual({
      to: 0,
      offset: 0,
      shift: 0,
    });
    expect(dragPreview(equal, 0, 25)).toEqual({
      to: 1,
      offset: 481,
      shift: -481,
    });
  });

  it("左方向も同じ距離で判定し、元に戻すと移動先が戻る", () => {
    expect(dragPreview(equal, 1, -24).to).toBe(1);
    expect(dragPreview(equal, 1, -25)).toEqual({
      to: 0,
      offset: -481,
      shift: 481,
    });
    expect(dragPreview(equal, 1, -10).to).toBe(1);
  });

  it("長いクリップから短いクリップへ移動しても長い方の幅は要求しない", () => {
    const bounds = [
      { left: 0, right: 768 },
      { left: 769, right: 961 },
    ];
    expect(dragPreview(bounds, 0, 24).to).toBe(0);
    expect(dragPreview(bounds, 0, 25)).toEqual({
      to: 1,
      offset: 193,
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
    expect(dragPreview(bounds, 0, 226).to).toBe(2);
    expect(dragPreview(bounds, 0, 226).shift).toBe(-101);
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

// 幅の異なるクリップでも、移動先の両側に余分な空白を作らない。
it("短いクリップから長いクリップへ移動すると両者の表示位置が揃う", () => {
  const bounds = [
    { left: 0, right: 40 },
    { left: 41, right: 809 },
  ];
  expect(dragPreview(bounds, 0, 24)).toEqual({ to: 0, offset: 0, shift: 0 });
  expect(dragPreview(bounds, 0, 25)).toEqual({ to: 1, offset: 769, shift: -41 });
  expect(dragPreview(bounds, 1, -10).to).toBe(1);
  expect(dragPreview(bounds, 1, -11)).toEqual({ to: 0, offset: -41, shift: 769 });
});

it("短い隣のクリップは幅の4分の1を判定距離とする", () => {
  const bounds = [
    { left: 0, right: 480 },
    { left: 481, right: 513 },
  ];
  expect(dragPreview(bounds, 0, 8).to).toBe(0);
  expect(dragPreview(bounds, 0, 9)).toEqual({ to: 1, offset: 33, shift: -481 });
});

it("3場面の入れ替えでも1pxの隙間だけを維持する", () => {
  const bounds = [
    { left: 0, right: 100 },
    { left: 101, right: 301 },
    { left: 302, right: 602 },
  ];
  expect(dragPreview(bounds, 0, 225).to).toBe(1);
  expect(dragPreview(bounds, 0, 226)).toEqual({ to: 2, offset: 502, shift: -101 });
  expect(dragPreview(bounds, 1, -25)).toEqual({ to: 0, offset: -101, shift: 201 });
  expect(dragPreview(bounds, 1, 25)).toEqual({ to: 2, offset: 301, shift: -201 });
});
