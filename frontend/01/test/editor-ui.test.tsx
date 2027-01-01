// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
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

  it("ドラッグ中は短い移動で隙間なく入れ替え、指を離すまで編集データを確定しない", () => {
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
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 243, clientY: 20 });
    expect(first?.style.transform).toBe("translateX(0px)");
    expect(second?.style.transform).toBe("translateX(0px)");
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 244, clientY: 20 });
    expect(first?.style.transform).toBe("translateX(240px)");
    expect(second?.style.transform).toBe("translateX(-240px)");
    expect(apply).not.toHaveBeenCalled();
    // 一時的な表示を元に戻せることも確認する。
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 243, clientY: 20 });
    expect(first?.style.transform).toBe("translateX(0px)");
    expect(second?.style.transform).toBe("translateX(0px)");
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 243, clientY: 20 });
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

it("ファイル選択で選択済みファイルを渡し、空の選択では処理しない", () => {
  const files = vi.fn();
  render(<Editor edit={exampleEdit()} apply={vi.fn()} files={files} blocked={false} isSaved={false} feedback={<p>端末内で編集</p>} />);
  expect(screen.getByText("端末内で編集")).toBeTruthy();
  const input = screen.getByLabelText("端末から動画を選択") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [] } });
  expect(files).not.toHaveBeenCalled();
  const file = new File(["video"], "new.mp4", { type: "video/mp4" });
  fireEvent.change(input, { target: { files: [file] } });
  expect(files).toHaveBeenCalledWith([file]);
  expect(screen.getByRole("button", { name: "素材一覧 1/3" }).getAttribute("aria-expanded")).toBe("true");
  expect(input.value).toBe("");
});

it("未使用素材を外す場合は確認せず、使用中の素材は承認後にだけ外す", () => {
  const edit = exampleEdit();
  const unused = { ...edit.sources[0], localId: "s2", url: "blob:unused", file: new File(["video"], "unused.mp4") };
  const initial = { ...edit, sources: [...edit.sources, unused] };
  let state = initial;
  const apply = vi.fn((fn: (s: EditState) => EditState) => { state = fn(state); });
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const ui = render(<Editor edit={initial} apply={apply} files={vi.fn()} blocked={false} isSaved={false} />);
  const [, other] = screen.getAllByRole("button", { name: "外す" });
  fireEvent.click(other);
  expect(confirm).not.toHaveBeenCalled();
  expect(state.sources.map(s => s.localId)).toEqual(["s1"]);
  expect(state.clips).toEqual(edit.clips);
  ui.rerender(<Editor edit={state} apply={apply} files={vi.fn()} blocked={false} isSaved={false} />);
  fireEvent.click(screen.getByRole("button", { name: "外す" }));
  expect(apply).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "外す" }));
  expect(state.sources).toEqual([]);
  expect(state.clips).toEqual([]);
  expect(confirm).toHaveBeenCalledTimes(2);
});

it("素材を場面に追加し、再描画後は追加した場面を選択する", () => {
  let edit = exampleEdit();
  const apply = (fn: (s: EditState) => EditState) => { edit = fn(edit); };
  const files = vi.fn();
  const ui = render(<Editor edit={edit} apply={apply} files={files} blocked={false} isSaved={false} />);
  fireEvent.click(screen.getByRole("button", { name: /場面に追加/ }));
  expect(edit.clips).toHaveLength(3);
  expect(edit.clips[2]).toMatchObject({ sourceId: "s1", startUs: 0, endUs: 10_000_000 });
  ui.rerender(<Editor edit={edit} apply={apply} files={files} blocked={false} isSaved={false} />);
  expect(screen.getByRole("button", { name: /^場面3：/ }).getAttribute("aria-pressed")).toBe("true");
  expect((screen.getByRole("button", { name: /場面に追加/ }) as HTMLButtonElement).disabled).toBe(true);
});

it("別場面の選択とシークで編集対象と再生位置が同期する", () => {
  render(<Editor edit={exampleEdit()} apply={vi.fn()} files={vi.fn()} blocked={false} isSaved={false} />);
  fireEvent.click(screen.getByRole("button", { name: "切り出し" }));
  fireEvent.click(screen.getByRole("button", { name: /^場面2：/ }));
  expect(screen.queryByRole("region", { name: "切り出し設定" })).toBeNull();
  expect(screen.getByRole("button", { name: /^場面2：/ }).getAttribute("aria-pressed")).toBe("true");
  const seek = screen.getByRole("slider", { name: "タイムラインの再生位置" }) as HTMLInputElement;
  expect(seek.value).toBe("5000000");
  fireEvent.change(seek, { target: { value: "7000000" } });
  expect(seek.value).toBe("7000000");
});

it("切り出しの終了秒を変更してから適用できる", () => {
  let edit = exampleEdit();
  render(<Editor edit={edit} apply={fn => { edit = fn(edit); }} files={vi.fn()} blocked={false} isSaved={false} />);
  fireEvent.click(screen.getByRole("button", { name: "切り出し" }));
  fireEvent.change(screen.getByLabelText("終了（秒）"), { target: { value: "4" } });
  fireEvent.click(screen.getByRole("button", { name: "切り出しを適用" }));
  expect(edit.clips[0].endUs).toBe(4_000_000);
});

it.each([{ width: 1280, height: 720, axis: "左右", key: "cropX" }, { width: 720, height: 1600, axis: "上下", key: "cropY" }] as const)("$axisの位置だけ変更し、時間範囲を維持する", ({ width, height, axis, key }) => {
  let edit = exampleEdit();
  edit.sources = [{ ...edit.sources[0], info: { ...info, width, height } }];
  render(<Editor edit={edit} apply={fn => { edit = fn(edit); }} files={vi.fn()} blocked={false} isSaved={false} />);
  fireEvent.click(screen.getByRole("button", { name: "画面位置" }));
  const slider = screen.getByRole("slider", { name: new RegExp(axis + "の位置") }) as HTMLInputElement;
  expect(slider.disabled).toBe(false);
  fireEvent.change(slider, { target: { value: "2500" } });
  expect(edit.clips[0][key]).toBe(2500);
  expect(edit.clips[0]).toMatchObject({ startUs: 0, endUs: 5_000_000, [key === "cropX" ? "cropY" : "cropX"]: 5000 });
});

it("処理中や素材上限では動画追加を無効にする", () => {
  const edit = exampleEdit();
  const apply = vi.fn(); const files = vi.fn();
  const ui = render(<Editor edit={edit} apply={apply} files={files} blocked={true} isSaved={false} />);
  expect((screen.getByLabelText("端末から動画を選択") as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "外す" }) as HTMLButtonElement).disabled).toBe(true);
  const sources = [edit.sources[0], ...["s2", "s3"].map(localId => ({ ...edit.sources[0], localId }))];
  ui.rerender(<Editor edit={{ ...edit, sources }} apply={apply} files={files} blocked={false} isSaved={false} />);
  expect((screen.getByLabelText("端末から動画を選択") as HTMLInputElement).disabled).toBe(true);
  expect(files).not.toHaveBeenCalled();
});

it("各クリップのサムネイルを生成し、一時動画要素のsrcを解除する", async () => {
  const positions = new WeakMap<HTMLMediaElement, number>();
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) { if (this.hasAttribute("src")) queueMicrotask(() => this.dispatchEvent(new Event("loadeddata"))); });
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockImplementation(function (this: HTMLMediaElement) { return positions.get(this) ?? 0; });
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set").mockImplementation(function (this: HTMLMediaElement, value: number) { positions.set(this, value); queueMicrotask(() => this.dispatchEvent(new Event("seeked"))); });
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(10);
  vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(720);
  vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(1280);
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,AAAA");
  const ui = render(<Timeline edit={exampleEdit()} selected="c1" positionUs={0} blocked={false} apply={vi.fn()} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  await waitFor(() => expect(ui.container.querySelectorAll(".studio-clip-frame img")).toHaveLength(14));
  expect(drawImage).toHaveBeenCalledTimes(14); expect(toDataURL).toHaveBeenCalledWith("image/jpeg", 0.64);
  for (const [video] of drawImage.mock.calls) expect((video as HTMLVideoElement).hasAttribute("src")).toBe(false);
});
it("サムネイルの読み込みに失敗してもタイムライン操作を維持する", async () => {
  const load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) { if (this.hasAttribute("src")) queueMicrotask(() => this.dispatchEvent(new Event("error"))); });
  const apply = vi.fn(); const e = exampleEdit();
  const ui = render(<Timeline edit={e} selected="c1" positionUs={0} blocked={false} apply={apply} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  await waitFor(() => expect(load).toHaveBeenCalledTimes(4));
  expect(ui.container.querySelectorAll(".studio-clip-frame img")).toHaveLength(0);
  fireEvent.keyDown(screen.getByRole("button", { name: "場面1をドラッグして並べ替え" }), { key: "ArrowRight" });
  expect(apply).toHaveBeenCalledOnce(); expect((apply.mock.calls[0][0](e) as EditState).clips[0].id).toBe("c2");
});

it.each(["ArrowLeft", "Enter"])("先頭のクリップで移動できないキー操作は順番を変えない: %s", key => {
  const apply = vi.fn(); render(<Timeline edit={exampleEdit()} selected="c1" positionUs={0} blocked={false} apply={apply} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "場面1をドラッグして並べ替え" }), { key }); expect(apply).not.toHaveBeenCalled();
});
it("タイムラインから分割と削除を実行すると選択中の編集データだけを変更する", () => {
  const e = exampleEdit(); const apply = vi.fn<(fn: (state: EditState) => EditState) => void>();
  render(<Timeline edit={e} selected="c1" positionUs={2_000_000} blocked={false} apply={apply} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  fireEvent.click(screen.getByRole("button", { name: "分割" }));
  const divided = apply.mock.calls[0][0](e); expect(divided.clips).toHaveLength(3); expect(divided.clips[0].endUs).toBe(2_000_000); expect(divided.clips[1].startUs).toBe(2_000_000);
  fireEvent.click(screen.getByRole("button", { name: "削除" }));
  expect(apply.mock.calls[1][0](e).clips.map(c => c.id)).toEqual(["c2"]);
});
it("ドラッグ中の別ポインター操作と捕捉喪失では順番を確定しない", () => {
  const apply = vi.fn(); render(<Timeline edit={exampleEdit()} selected="c1" positionUs={0} blocked={false} apply={apply} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  const handle = screen.getByRole("button", { name: "場面1をドラッグして並べ替え" });
  fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, button: 0, clientX: 20, clientY: 20 });
  fireEvent.pointerMove(handle, { pointerId: 2, clientX: 380, clientY: 20 });
  fireEvent.pointerUp(handle, { pointerId: 2, clientX: 380, clientY: 20 }); expect(apply).not.toHaveBeenCalled();
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 380, clientY: 20 });
  fireEvent.lostPointerCapture(handle, { pointerId: 1 });
  expect(handle.closest<HTMLElement>("[data-clip-index]")?.style.transform).toBe(""); expect(apply).not.toHaveBeenCalled();
});
it("ドラッグ途中で編集データが変更されたら古い並べ替えを確定しない", () => {
  const e = exampleEdit(); const apply = vi.fn();
  const props = { selected: "c1", positionUs: 0, blocked: false, apply, onSelect: vi.fn(), onSeek: vi.fn(), onOpenTool: vi.fn(), openTool: null };
  const ui = render(<Timeline edit={e} {...props} />);
  const handle = screen.getByRole("button", { name: "場面1をドラッグして並べ替え" });
  fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, button: 0, clientX: 20, clientY: 20 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 380, clientY: 20 });
  ui.rerender(<Timeline edit={{ ...e, clips: e.clips.map(c => ({ ...c })), revision: 2 }} {...props} />);
  fireEvent.pointerUp(handle, { pointerId: 1, clientX: 380, clientY: 20 }); expect(apply).not.toHaveBeenCalled();
});

it("移動開始のしきい値未満ならポインターを離しても並べ替えない", () => {
  const apply = vi.fn();
  render(<Timeline edit={exampleEdit()} selected="c1" positionUs={0} blocked={false} apply={apply} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  const handle = screen.getByRole("button", { name: "場面1をドラッグして並べ替え" });
  fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, button: 0, clientX: 20, clientY: 20 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 23, clientY: 22 });
  fireEvent.pointerUp(handle, { pointerId: 1, clientX: 23, clientY: 22 });
  expect(apply).not.toHaveBeenCalled();
  expect(handle.closest<HTMLElement>("[data-clip-index]")?.style.transform).toBe("");
});

it("ポインター捕捉を取得した並べ替えでは終了時に捕捉を解除する", () => {
  const apply = vi.fn();
  render(<Timeline edit={exampleEdit()} selected="c1" positionUs={0} blocked={false} apply={apply} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  const handle = screen.getByRole("button", { name: "場面1をドラッグして並べ替え" });
  const release = vi.fn();
  Object.defineProperties(handle, { hasPointerCapture: { value: () => true }, releasePointerCapture: { value: release } });
  fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, button: 0, clientX: 20, clientY: 20 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 380, clientY: 20 });
  fireEvent.pointerCancel(handle, { pointerId: 1 });
  expect(release).toHaveBeenCalledExactlyOnceWith(1); expect(apply).not.toHaveBeenCalled();
});

it("参照する素材が欠けている場面にはドラッグ操作を表示しない", () => {
  const e = exampleEdit(); e.clips[0].sourceId = "missing";
  const apply = vi.fn();
  render(<Timeline edit={e} selected="c2" positionUs={5_000_000} blocked={false} apply={apply} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  expect(screen.queryByRole("button", { name: "場面1をドラッグして並べ替え" })).toBeNull();
  expect(screen.getByRole("button", { name: "場面2をドラッグして並べ替え" })).toBeTruthy();
  expect(apply).not.toHaveBeenCalled();
});


it("24pxの横ドラッグで入れ替えを表示し、指を離したら一度だけ確定する", () => {
  const edit = exampleEdit();
  const apply = vi.fn<(fn: (state: EditState) => EditState) => void>();
  const onSelect = vi.fn();
  render(<Timeline edit={edit} selected="c1" positionUs={0} blocked={false} apply={apply} onSelect={onSelect} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  const handle = screen.getByRole("button", { name: "場面1をドラッグして並べ替え" });
  fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, button: 0, clientX: 200, clientY: 20 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 224, clientY: 20 });
  expect(handle.closest<HTMLElement>("[data-clip-index]")?.style.transform).toBe("translateX(240px)");
  expect(apply).not.toHaveBeenCalled();
  fireEvent.pointerUp(handle, { pointerId: 1, clientX: 224, clientY: 20 });
  expect(apply).toHaveBeenCalledOnce();
  expect(apply.mock.calls[0][0](edit).clips.map(clip => clip.id)).toEqual(["c2", "c1"]);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("c1", 5_000_000);
});

it("縦方向の移動だけではドラッグの入れ替えを開始しない", () => {
  const apply = vi.fn();
  render(<Timeline edit={exampleEdit()} selected="c1" positionUs={0} blocked={false} apply={apply} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  const handle = screen.getByRole("button", { name: "場面1をドラッグして並べ替え" });
  fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, button: 0, clientX: 200, clientY: 20 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 204, clientY: 100 });
  expect(handle.closest<HTMLElement>("[data-clip-index]")?.style.transform).toBe("");
  fireEvent.pointerUp(handle, { pointerId: 1, clientX: 204, clientY: 100 });
  expect(apply).not.toHaveBeenCalled();
});

it.each(["canvas", "dimensions"]) ("サムネイル生成に必要な%sが利用できなくても編集できる", async kind => {
  const load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) {
    if (this.hasAttribute("src")) queueMicrotask(() => this.dispatchEvent(new Event("loadeddata")));
  });
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(10);
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set").mockImplementation(function (this: HTMLMediaElement) {
    queueMicrotask(() => this.dispatchEvent(new Event("seeked")));
  });
  const drawImage = vi.fn();
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(kind === "canvas" ? null : { drawImage } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(0);
  const apply = vi.fn();
  const ui = render(<Timeline edit={exampleEdit()} selected="c1" positionUs={0} blocked={false} apply={apply} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  await waitFor(() => expect(load).toHaveBeenCalledTimes(4));
  expect(context).toHaveBeenCalledTimes(2);
  expect(drawImage).not.toHaveBeenCalled();
  expect(ui.container.querySelectorAll(".studio-clip-frame img")).toHaveLength(0);
  fireEvent.keyDown(screen.getByRole("button", { name: "場面1をドラッグして並べ替え" }), { key: "ArrowRight" });
  expect(apply).toHaveBeenCalledOnce();
});

it.each([[-20, 82], [470, 118]])("ドラッグで画面端に到達したらスクロールする: %s", (x, expected) => {
  const apply = vi.fn();
  const ui = render(<Timeline edit={exampleEdit()} selected="c1" positionUs={0} blocked={false} apply={apply} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  const view = ui.container.querySelector<HTMLElement>(".studio-timeline-scroll")!;
  view.scrollLeft = 100;
  const handle = screen.getByRole("button", { name: "場面1をドラッグして並べ替え" });
  fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, button: 0, clientX: 200, clientY: 20 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: x, clientY: 20 });
  expect(view.scrollLeft).toBe(expected);
  fireEvent.pointerCancel(handle, { pointerId: 1 });
  expect(apply).not.toHaveBeenCalled();
});

it.each([{ isPrimary: false, button: 0 }, { isPrimary: true, button: 2 }])("主ポインターの左ボタン以外では並べ替えない: %#", pointer => {
  const apply = vi.fn();
  render(<Timeline edit={exampleEdit()} selected="c1" positionUs={0} blocked={false} apply={apply} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  const handle = screen.getByRole("button", { name: "場面1をドラッグして並べ替え" });
  fireEvent.pointerDown(handle, { pointerId: 1, ...pointer, clientX: 200, clientY: 20 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 300, clientY: 20 });
  fireEvent.pointerUp(handle, { pointerId: 1, clientX: 300, clientY: 20 });
  expect(apply).not.toHaveBeenCalled();
  expect(handle.closest<HTMLElement>("[data-clip-index]")?.style.transform).toBe("");
});

it("素材が欠けている場合は不完全なタイムラインの並べ替えを拒否する", () => {
  const e = exampleEdit(); e.clips[0].sourceId = "missing";
  const apply = vi.fn();
  render(<Timeline edit={e} selected="c2" positionUs={0} blocked={false} apply={apply} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  const handle = screen.getByRole("button", { name: "場面2をドラッグして並べ替え" });
  fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, button: 0, clientX: 300, clientY: 20 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 100, clientY: 20 });
  fireEvent.pointerUp(handle, { pointerId: 1, clientX: 100, clientY: 20 });
  expect(apply).not.toHaveBeenCalled();
});

it("1フレーム未満の場面には映像が出ない可能性を通知する", () => {
  const e = exampleEdit(); e.clips[0].endUs = 10_000;
  render(<Timeline edit={e} selected="c1" positionUs={0} blocked={false} apply={vi.fn()} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  expect(screen.getByText("1フレームより短い場面は映像が出ない場合があります。")).toBeTruthy();
});

it("同じ編集ツールを再度押すと設定を閉じる", () => {
  render(<Editor edit={exampleEdit()} apply={vi.fn()} files={vi.fn()} blocked={false} isSaved={false} />);
  const tool = screen.getByRole("button", { name: "画面位置" });
  fireEvent.click(tool);
  expect(screen.getByRole("region", { name: "画面位置設定" })).toBeTruthy();
  fireEvent.click(tool);
  expect(screen.queryByRole("region", { name: "画面位置設定" })).toBeNull();
});

it("ファイル選択欄のFileListがnullなら動画を追加しない", () => {
  const files = vi.fn();
  render(<Editor edit={exampleEdit()} apply={vi.fn()} files={files} blocked={false} isSaved={false} />);
  const input = screen.getByLabelText("端末から動画を選択") as HTMLInputElement;
  fireEvent.change(input, { target: { files: null } });
  expect(files).not.toHaveBeenCalled();
  expect(input.value).toBe("");
});

it("再生位置が表示範囲内にある間はタイムラインをスクロールしない", () => {
  const edit = exampleEdit();
  const props = { edit, selected: "c1", blocked: false, apply: vi.fn(), onSelect: vi.fn(), onSeek: vi.fn(), onOpenTool: vi.fn(), openTool: null };
  const ui = render(<Timeline {...props} positionUs={0} />);
  const view = ui.container.querySelector<HTMLElement>(".studio-timeline-scroll")!;
  Object.defineProperty(view, "clientWidth", { configurable: true, value: 500 });
  view.scrollLeft = 20;
  ui.rerender(<Timeline {...props} positionUs={2_000_000} />);
  expect(view.scrollLeft).toBe(20);
});

it("並べ替え中に再生位置が進んでもカーソル追従スクロールを行わない", () => {
  const edit = exampleEdit();
  const props = { edit, selected: "c1", blocked: false, apply: vi.fn(), onSelect: vi.fn(), onSeek: vi.fn(), onOpenTool: vi.fn(), openTool: null };
  const ui = render(<Timeline {...props} positionUs={0} />);
  const view = ui.container.querySelector<HTMLElement>(".studio-timeline-scroll")!;
  Object.defineProperty(view, "clientWidth", { configurable: true, value: 100 });
  const handle = screen.getByRole("button", { name: "場面1をドラッグして並べ替え" });
  fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, button: 0, clientX: 200, clientY: 20 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 225, clientY: 20 });
  const left = view.scrollLeft;
  ui.rerender(<Timeline {...props} positionUs={8_000_000} />);
  expect(view.scrollLeft).toBe(left);
  fireEvent.pointerCancel(handle, { pointerId: 1 });
  expect(props.apply).not.toHaveBeenCalled();
});


it("取得位置が現在のフレームに近ければ不要なシークをせずサムネイルを表示する", async () => {
  const e = exampleEdit();
  e.clips = [{ ...e.clips[0], endUs: 33_334 }];
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) {
    if (this.hasAttribute("src")) queueMicrotask(() => this.dispatchEvent(new Event("loadeddata")));
  });
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockReturnValue(0);
  const seek = vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set");
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(10);
  vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(720);
  vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(1280);
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,AAAA");
  const ui = render(<Timeline edit={e} selected="c1" positionUs={0} blocked={false} apply={vi.fn()} onSelect={vi.fn()} onSeek={vi.fn()} onOpenTool={vi.fn()} openTool={null} />);
  await waitFor(() => expect(ui.container.querySelectorAll(".studio-clip-frame img")).toHaveLength(1));
  expect(seek).not.toHaveBeenCalled();
  expect(drawImage).toHaveBeenCalledOnce();
});


it("最後のシーク通知と素材切替が競合しても旧サムネイルを表示しない", async () => {
  const old = exampleEdit();
  old.clips = [{ ...old.clips[0], endUs: 1_000_000 }];
  const next = { ...old, sources: [{ ...old.sources[0], url: "blob:next" }], revision: 2 };
  const seeks: HTMLMediaElement[] = [];
  const positions = new WeakMap<HTMLMediaElement, number>();
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) {
    if (this.hasAttribute("src")) queueMicrotask(() => this.dispatchEvent(new Event("loadeddata")));
  });
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockImplementation(function (this: HTMLMediaElement) { return positions.get(this) ?? 0; });
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set").mockImplementation(function (this: HTMLMediaElement, value: number) {
    positions.set(this, value);
    seeks.push(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(10);
  vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(720);
  vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(1280);
  let frame = "";
  const drawImage = vi.fn((video: HTMLVideoElement) => {
    frame = video.getAttribute("src") === "blob:next" ? "data:image/jpeg;base64,QkJC" : "data:image/jpeg;base64,QUFB";
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(() => frame);
  const props = { selected: "c1", positionUs: 0, blocked: false, apply: vi.fn(), onSelect: vi.fn(), onSeek: vi.fn(), onOpenTool: vi.fn(), openTool: null };
  const ui = render(<Timeline {...props} edit={old} />);
  await waitFor(() => expect(seeks).toHaveLength(1));
  await act(async () => { seeks[0].dispatchEvent(new Event("seeked")); });
  await waitFor(() => expect(seeks).toHaveLength(2));
  // 旧動画の最後のシークが完了し、その非同期処理が再開する前に編集素材が切り替わる。
  seeks[1].dispatchEvent(new Event("seeked"));
  ui.rerender(<Timeline {...props} edit={next} />);
  await waitFor(() => expect(seeks).toHaveLength(3));
  expect(seeks[0].hasAttribute("src")).toBe(false);
  expect(ui.container.querySelectorAll(".studio-clip-frame img")).toHaveLength(0);
  await act(async () => { seeks[2].dispatchEvent(new Event("seeked")); });
  await waitFor(() => expect(seeks).toHaveLength(4));
  await act(async () => { seeks[3].dispatchEvent(new Event("seeked")); });
  await waitFor(() => expect(ui.container.querySelectorAll(".studio-clip-frame img")).toHaveLength(2));
  expect(Array.from(ui.container.querySelectorAll(".studio-clip-frame img"), img => img.getAttribute("src"))).toEqual([
    "data:image/jpeg;base64,QkJC", "data:image/jpeg;base64,QkJC",
  ]);
  expect(seeks[2].hasAttribute("src")).toBe(false);
});
