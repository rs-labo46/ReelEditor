// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  forgetProject,
  lastProject,
  rememberProject,
} from "../src/hooks/lastProject";

afterEach(() => sessionStorage.clear());

describe("最後に開いたプロジェクト", () => {
  it("利用者IDごとに選択したプロジェクトを保持する", () => {
    rememberProject("1", "12");
    rememberProject("2", "34");
    expect(lastProject("1")).toBe("12");
    expect(lastProject("2")).toBe("34");
    expect(lastProject("3")).toBeNull();
    forgetProject("1", "12");
    expect(lastProject("1")).toBeNull();
    expect(lastProject("2")).toBe("34");
  });
  it("不正なIDや別プロジェクトの削除を無視する", () => {
    rememberProject("1", "12");
    rememberProject("1", "../3");
    forgetProject("1", "13");
    expect(lastProject("1")).toBe("12");
  });
});

it("不正な利用者IDや保存値を採用しない", () => {
  rememberProject("../1", "12");
  expect(lastProject("../1")).toBeNull();
  expect(sessionStorage.length).toBe(0);
  sessionStorage.setItem("reeleditor-last-project:1", "0");
  expect(lastProject("1")).toBeNull();
});

it("ブラウザが記憶機能を拒否しても編集や保存を妨げない", () => {
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("denied", "QuotaExceededError"); });
  try { expect(() => rememberProject("1", "12")).not.toThrow(); }
  finally { spy.mockRestore(); }
  rememberProject("1", "12");
  const remove = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
  try { expect(() => forgetProject("1", "12")).not.toThrow(); expect(lastProject("1")).toBe("12"); }
  finally { remove.mockRestore(); }
  const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
  try { expect(lastProject("1")).toBeNull(); }
  finally { get.mockRestore(); }
});
