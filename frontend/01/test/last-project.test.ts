// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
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
