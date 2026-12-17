// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { Editor } from "../src/editor/Editor";
import { Timeline } from "../src/editor/Timeline";
import type { EditState, LocalSource, MediaInfo } from "../src/editor/types";

// 動画デコードを必要としない形で編集画面の操作を検証する
vi.mock("../src/editor/Preview", () => ({
  Preview: () => <div>プレビュー</div>,
}));

const info: MediaInfo = {
  durationUs: 10_000_000,
  width: 720,
  height: 1280,
  rotation: 0,
  hasAudio: true,
  sizeBytes: 100,
  fpsNum: 30,
  fpsDen: 1,
  videoOriginUs: 0,
  audioOffsetUs: 0,
  audioLayout: "stereo",
  videoCodec: "h264",
  audioCodec: "aac",
  sampleAspectRatio: { num: 1, den: 1 },
};

// 5秒ずつの場面を2つ作り、移動先と編集後の状態を比較できるようにする
function exampleEdit(): EditState {
  const source: LocalSource = {
    localId: "s1",
    file: new File(["video"], "brewing.mp4", { type: "video/mp4" }),
    url: "blob:sample",
    info,
  };
  return {
    sources: [source],
    clips: [
      {
        id: "c1",
        sourceId: "s1",
        startUs: 0,
        endUs: 5_000_000,
        cropX: 5000,
        cropY: 5000,
      },
      {
        id: "c2",
        sourceId: "s1",
        startUs: 5_000_000,
        endUs: 10_000_000,
        cropX: 5000,
        cropY: 5000,
      },
    ],
    revision: 1,
    savedRevision: null,
  };
}

beforeEach(() => {
  // jsdomは実動画を読み込まないため、動画要素のloadを代替する
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  // HTML要素の位置とサイズをテスト用に返す
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const index = Number(this.dataset.clipIndex ?? "-1");
      const left = index === -1 ? 0 : index * 240;
      const width = index === -1 ? 480 : 240;
      return {
        left,
        top: 0,
        right: left + width,
        bottom: 100,
        width,
        height: 100,
        x: left,
        y: 0,
        toJSON: () => ({}),
      };
    },
  );
  // Pointer Capture非対応のjsdomでもドラッグのイベントを検証可能にする
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", {
    configurable: true,
    value: () => false,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("編集ツールとドラッグ並べ替え", () => {
  it("素材一覧を開閉しても動画選択欄を重複させない", () => {
    const { container } = render(
      <Editor
        edit={exampleEdit()}
        apply={vi.fn()}
        files={vi.fn()}
        blocked={false}
        isSaved={false}
      />,
    );
    const toggle = screen.getByRole("button", { name: "素材一覧 1/3" });
    const media = screen.getByRole("complementary", { name: "動画素材" });
    const list = document.getElementById(
      toggle.getAttribute("aria-controls") ?? "",
    );
    expect(list).not.toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(media.getAttribute("data-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(media.getAttribute("data-expanded")).toBe("false");
    expect(container.querySelectorAll('input[type="file"]')).toHaveLength(1);
  });

  it("固定パネルを表示せず、切り出しボタンで設定を開閉できる", () => {
    const edit = exampleEdit();
    render(
      <Editor
        edit={edit}
        apply={vi.fn()}
        files={vi.fn()}
        blocked={false}
        isSaved={false}
      />,
    );
    expect(
      screen.queryByRole("region", { name: "選択中の場面の編集設定" }),
    ).toBeNull();
    expect(screen.queryByRole("region", { name: "切り出し設定" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "切り出し" }));
    expect(screen.getByRole("region", { name: "切り出し設定" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "設定を閉じる" }));
    expect(screen.queryByRole("region", { name: "切り出し設定" })).toBeNull();
  });

  it("画面位置ボタンから調整スライダーを開く", () => {
    render(
      <Editor
        edit={exampleEdit()}
        apply={vi.fn()}
        files={vi.fn()}
        blocked={false}
        isSaved={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "画面位置" }));
    expect(screen.getByRole("region", { name: "画面位置設定" })).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "画面位置設定" })).getAllByRole(
        "slider",
      ),
    ).toHaveLength(2);
  });

  it("切り出しの適用で元クリップの時間を更新する", () => {
    const edit = exampleEdit();
    const apply = vi.fn();
    render(
      <Editor
        edit={edit}
        apply={apply}
        files={vi.fn()}
        blocked={false}
        isSaved={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "切り出し" }));
    fireEvent.change(screen.getByLabelText("開始（秒）"), {
      target: { value: "1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "切り出しを適用" }));
    expect(apply).toHaveBeenCalledOnce();
    const changed = apply.mock.calls[0][0](edit) as EditState;
    expect(changed.clips[0].startUs).toBe(1_000_000);
  });

  it("前へ・後ろへボタンを表示せず、ドラッグ用つまみを表示する", () => {
    render(
      <Timeline
        edit={exampleEdit()}
        selected="c1"
        positionUs={0}
        blocked={false}
        apply={vi.fn()}
        onSelect={vi.fn()}
        onSeek={vi.fn()}
        onOpenTool={vi.fn()}
        openTool={null}
      />,
    );
    expect(screen.queryByRole("button", { name: "前へ" })).toBeNull();
    expect(screen.queryByRole("button", { name: "後ろへ" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "場面1をドラッグして並べ替え" }),
    ).toBeTruthy();
  });

  it("ドラッグして指を離すとmoveClipで順番が変わる", () => {
    const edit = exampleEdit();
    const apply = vi.fn();
    render(
      <Timeline
        edit={edit}
        selected="c1"
        positionUs={0}
        blocked={false}
        apply={apply}
        onSelect={vi.fn()}
        onSeek={vi.fn()}
        onOpenTool={vi.fn()}
        openTool={null}
      />,
    );
    const handle = screen.getByRole("button", {
      name: "場面1をドラッグして並べ替え",
    });
    fireEvent.pointerDown(handle, {
      pointerId: 1,
      isPrimary: true,
      button: 0,
      clientX: 20,
      clientY: 20,
    });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 380, clientY: 20 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 380, clientY: 20 });
    expect(apply).toHaveBeenCalledOnce();
    const changed = apply.mock.calls[0][0](edit) as EditState;
    expect(changed.clips.map((clip) => clip.id)).toEqual(["c2", "c1"]);
  });

  it("ドラッグ中はクリップが追従し、隣が移動しても編集データを確定しない", () => {
    const edit = exampleEdit();
    const apply = vi.fn();
    render(
      <Timeline
        edit={edit}
        selected="c1"
        positionUs={0}
        blocked={false}
        apply={apply}
        onSelect={vi.fn()}
        onSeek={vi.fn()}
        onOpenTool={vi.fn()}
        openTool={null}
      />,
    );
    const handle = screen.getByRole("button", {
      name: "場面1をドラッグして並べ替え",
    });
    const first = handle.closest<HTMLElement>("[data-clip-index]");
    const second = screen
      .getByRole("button", { name: "場面2をドラッグして並べ替え" })
      .closest<HTMLElement>("[data-clip-index]");
    fireEvent.pointerDown(handle, {
      pointerId: 1,
      isPrimary: true,
      button: 0,
      clientX: 220,
      clientY: 20,
    });
    // 8px未満はクリックの誤操作として扱う。
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 224, clientY: 20 });
    expect(first?.style.transform).toBe("");
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 270, clientY: 20 });
    expect(first?.style.transform).toBe("translateX(50px)");
    expect(second?.style.transform).toBe("translateX(0px)");
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 350, clientY: 20 });
    expect(first?.style.transform).toBe("translateX(130px)");
    expect(second?.style.transform).toBe("translateX(-240px)");
    expect(apply).not.toHaveBeenCalled();
    // 一時的な表示を元に戻せることも確認する。
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 270, clientY: 20 });
    expect(second?.style.transform).toBe("translateX(0px)");
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 270, clientY: 20 });
    expect(first?.style.transform).toBe("");
    expect(apply).not.toHaveBeenCalled();
  });

  it("左方向へのドラッグを中断したら表示だけ戻して並べ替えない", () => {
    const apply = vi.fn();
    render(
      <Timeline
        edit={exampleEdit()}
        selected="c2"
        positionUs={0}
        blocked={false}
        apply={apply}
        onSelect={vi.fn()}
        onSeek={vi.fn()}
        onOpenTool={vi.fn()}
        openTool={null}
      />,
    );
    const handle = screen.getByRole("button", {
      name: "場面2をドラッグして並べ替え",
    });
    const first = screen
      .getByRole("button", { name: "場面1をドラッグして並べ替え" })
      .closest<HTMLElement>("[data-clip-index]");
    fireEvent.pointerDown(handle, {
      pointerId: 1,
      isPrimary: true,
      button: 0,
      clientX: 460,
      clientY: 20,
    });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 330, clientY: 20 });
    expect(first?.style.transform).toBe("translateX(240px)");
    fireEvent.pointerCancel(handle, { pointerId: 1 });
    expect(first?.style.transform).toBe("");
    expect(apply).not.toHaveBeenCalled();
  });

  it("キーボードの右矢印でも同じ並べ替えができる", () => {
    const edit = exampleEdit();
    const apply = vi.fn();
    render(
      <Timeline
        edit={edit}
        selected="c1"
        positionUs={0}
        blocked={false}
        apply={apply}
        onSelect={vi.fn()}
        onSeek={vi.fn()}
        onOpenTool={vi.fn()}
        openTool={null}
      />,
    );
    fireEvent.keyDown(
      screen.getByRole("button", { name: "場面1をドラッグして並べ替え" }),
      { key: "ArrowRight" },
    );
    expect(apply).toHaveBeenCalledOnce();
    expect((apply.mock.calls[0][0](edit) as EditState).clips[0].id).toBe("c2");
  });
  it("保存状態に応じて未保存・保存済みの表示が切り替わる", () => {
    const edit = exampleEdit();
    const apply = vi.fn();
    const files = vi.fn();

    // 初期状態は未保存
    const { rerender } = render(
      <Editor
        edit={edit}
        apply={apply}
        files={files}
        blocked={false}
        isSaved={false}
      />,
    );

    // 未保存が表示される
    expect(screen.getByLabelText("編集内容は未保存")).toBeTruthy();

    // 保存成功後の状態を再現する
    rerender(
      <Editor
        edit={edit}
        apply={apply}
        files={files}
        blocked={false}
        isSaved={true}
      />,
    );

    // 保存済みが表示される
    expect(screen.getByLabelText("編集内容は保存済み")).toBeTruthy();

    // 未保存の表示が消える
    expect(screen.queryByLabelText("編集内容は未保存")).toBeNull();
  });
});
