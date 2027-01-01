// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Preview } from "../src/editor/Preview";
import { EMPTY } from "../src/editor/edit";
import type { EditState } from "../src/editor/types";

function edit(): EditState {
  return {
    sources: [{ localId: "s1", file: new File(["test"], "sample.mp4"), url: "blob:preview-test", info: { durationUs: 4_000_000, width: 720, height: 1280, rotation: 0, hasAudio: false, sizeBytes: 4, fpsNum: 30, fpsDen: 1, videoOriginUs: 0, audioOffsetUs: null, audioLayout: "", videoCodec: "h264", audioCodec: null, sampleAspectRatio: { num: 1, den: 1 } } }],
    clips: [{ id: "c1", sourceId: "s1", startUs: 0, endUs: 4_000_000, cropX: 2500, cropY: 7500 }],
    revision: 1, savedRevision: null,
  };
}
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(2);
  vi.spyOn(HTMLMediaElement.prototype, "seeking", "get").mockReturnValue(false);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });
const primary = () => screen.getByLabelText("プレビュー映像") as HTMLVideoElement;
const playButton = () => screen.getByRole("button", { name: "再生" });
it("クリップがないときは再生不可", () => {
  render(<Preview edit={EMPTY} selected={null} blocked={false} />);
  expect(screen.getByText("9:16のプレビューがここに表示されます")).toBeTruthy();
  expect((playButton() as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "最初から再生" }) as HTMLButtonElement).disabled).toBe(true);
  expect(primary().hasAttribute("src")).toBe(false);
});
it("検査中は素材が存在しても再生不可", async () => {
  render(<Preview edit={edit()} selected="c1" blocked={true} />);
  await waitFor(() => expect(primary().style.visibility).toBe("visible"));
  expect((playButton() as HTMLButtonElement).disabled).toBe(true);
  expect(primary().getAttribute("src")).toBe("blob:preview-test");
  expect(primary().style.objectPosition).toBe("25% 75%");
});
it("再生が場面終端に到達すると進捗を報告し停止する", async () => {
  const progress = vi.fn();
  vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(async function (this: HTMLMediaElement) { this.currentTime = 4; });
  render(<Preview edit={edit()} selected="c1" blocked={false} onProgress={progress} />);
  await waitFor(() => expect(primary().style.visibility).toBe("visible"));
  fireEvent.click(playButton());
  await screen.findByText("再生が終わりました");
  expect(progress).toHaveBeenLastCalledWith(4_000_000);
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  expect((playButton() as HTMLButtonElement).disabled).toBe(false);
});
it("再生APIが拒否されたらエラーを表示し再操作できる", async () => {
  vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new Error("再生拒否"));
  render(<Preview edit={edit()} selected="c1" blocked={false} />);
  await waitFor(() => expect(primary().style.visibility).toBe("visible"));
  fireEvent.click(playButton());
  await screen.findByText("再生拒否");
  expect((playButton() as HTMLButtonElement).disabled).toBe(false);
});
it("途中停止は再生を中断し、停止後に進捗が進まない", async () => {
  const progress = vi.fn();
  render(<Preview edit={edit()} selected="c1" blocked={false} onProgress={progress} />);
  await waitFor(() => expect(primary().style.visibility).toBe("visible"));
  fireEvent.click(playButton());
  await screen.findByText("再生中");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "一時停止" })); });
  expect(screen.getByText("一時停止")).toBeTruthy();
  const calls = progress.mock.calls.length;
  await act(async () => { primary().currentTime = 4; });
  expect(progress).toHaveBeenCalledTimes(calls);
  expect((playButton() as HTMLButtonElement).disabled).toBe(false);
});
it("シークの指定位置に合わせて映像の表示を準備する", async () => {
  render(<Preview edit={edit()} selected="c1" blocked={false} seekTo={{ positionUs: 2_000_000, requestId: 1 }} />);
  expect(primary().currentTime).toBe(2);
  fireEvent(primary(), new Event("seeked"));
  await waitFor(() => expect(primary().style.visibility).toBe("visible"));
});

it("映像の読み込みが完了するまでプレビューを表示しない", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(0);
  render(<Preview edit={edit()} selected="c1" blocked={false} />);
  expect(primary().style.visibility).toBe("hidden");
  fireEvent(primary(), new Event("loadeddata"));
  await waitFor(() => expect(primary().style.visibility).toBe("visible"));
});
it("再生中にタブが非表示になった場合は自動停止する", async () => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  render(<Preview edit={edit()} selected="c1" blocked={false} />);
  await waitFor(() => expect(primary().style.visibility).toBe("visible"));
  fireEvent.click(playButton()); await screen.findByText("再生中");
  await act(async () => { fireEvent(document, new Event("visibilitychange")); });
  expect(screen.getByText("一時停止")).toBeTruthy(); expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  expect(playButton()).toBeTruthy();
});
it("再生中の動画エラーは停止して再操作を許可する", async () => {
  render(<Preview edit={edit()} selected="c1" blocked={false} />);
  await waitFor(() => expect(primary().style.visibility).toBe("visible"));
  fireEvent.click(playButton()); await screen.findByText("再生中");
  fireEvent(primary(), new Event("error")); await screen.findByText("試し再生を続けられませんでした");
  expect((playButton() as HTMLButtonElement).disabled).toBe(false);
});
it("タイムラインの境界では次の場面の元動画と切り抜き位置を使う", async () => {
  const e = edit(); const second = { ...e.sources[0], localId: "s2", url: "blob:second" }; e.sources.push(second);
  e.clips[0].endUs = 2_000_000;
  e.clips.push({ ...e.clips[0], id: "c2", sourceId: "s2", cropX: 8000, cropY: 2000 });
  render(<Preview edit={e} selected="c1" blocked={false} seekTo={{ positionUs: 2_000_000, requestId: 1 }} />);
  await waitFor(() => expect(primary().style.visibility).toBe("visible"));
  expect(primary().getAttribute("src")).toBe("blob:second"); expect(primary().style.objectPosition).toBe("80% 20%"); expect(primary().currentTime).toBe(0);
});
it("連続区間は動画を切り替えず最後まで再生する", async () => {
  const e = edit(); e.clips[0].endUs = 2_000_000; e.clips.push({ ...e.clips[0], id: "c2", startUs: 2_000_000, endUs: 4_000_000 });
  const progress = vi.fn();
  vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(async function (this: HTMLMediaElement) { this.currentTime = 4; });
  render(<Preview edit={e} selected="c1" blocked={false} onProgress={progress} />);
  await waitFor(() => expect(primary().style.visibility).toBe("visible")); fireEvent.click(playButton()); await screen.findByText("再生が終わりました");
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce(); expect(progress).toHaveBeenCalledWith(2_000_000); expect(progress).toHaveBeenLastCalledWith(4_000_000);
});

it("先頭フレームの準備に失敗した場合は映像を表示せず、再生時に再試行できる", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(0);
  render(<Preview edit={edit()} selected="c1" blocked={false} />);
  await act(async () => { fireEvent(primary(), new Event("error")); });
  expect(primary().style.visibility).toBe("hidden");
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(2);
  fireEvent.click(playButton()); await screen.findByText("再生中");
  expect(primary().style.visibility).toBe("visible");
});
it("別動画の場面を先読みして切り替え、両方の場面を最後まで再生する", async () => {
  const e = edit(); e.clips[0].endUs = 2_000_000;
  e.sources.push({ ...e.sources[0], localId: "s2", url: "blob:second" });
  e.clips.push({ ...e.clips[0], id: "c2", sourceId: "s2" });
  const progress = vi.fn();
  vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(async function (this: HTMLMediaElement) { this.currentTime = 2; });
  render(<Preview edit={e} selected="c1" blocked={false} onProgress={progress} />);
  await waitFor(() => expect(primary().style.visibility).toBe("visible"));
  fireEvent.click(playButton()); await screen.findByText("再生が終わりました");
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2);
  expect(progress).toHaveBeenCalledWith(2_000_000); expect(progress).toHaveBeenLastCalledWith(4_000_000);
});
it("選択位置に関係なく最初から再生ボタンは先頭の場面から再生する", async () => {
  const e = edit(); e.clips[0].endUs = 2_000_000;
  e.sources.push({ ...e.sources[0], localId: "s2", url: "blob:second" });
  e.clips.push({ ...e.clips[0], id: "c2", sourceId: "s2" });
  const played: string[] = [];
  vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(async function (this: HTMLMediaElement) { played.push(this.getAttribute("src") ?? ""); this.currentTime = 2; });
  render(<Preview edit={e} selected="c2" blocked={false} />);
  await waitFor(() => expect(primary().getAttribute("src")).toBe("blob:second"));
  fireEvent.click(screen.getByRole("button", { name: "最初から再生" }));
  await screen.findByText("再生が終わりました"); expect(played).toEqual(["blob:preview-test", "blob:second"]);
});
it("読み込み中に編集内容が変わったら古い映像を破棄して新しい映像だけを表示する", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(0);
  const e = edit(); const ui = render(<Preview edit={e} selected="c1" blocked={false} />); const old = primary();
  const next = { ...e, revision: 2, sources: [{ ...e.sources[0], url: "blob:new" }] };
  ui.rerender(<Preview edit={next} selected="c1" blocked={false} />);
  expect(primary()).not.toBe(old); expect(primary().style.visibility).toBe("hidden");
  await act(async () => { fireEvent(old, new Event("loadeddata")); });
  expect(primary().style.visibility).toBe("hidden");
  fireEvent(primary(), new Event("loadeddata")); await waitFor(() => expect(primary().style.visibility).toBe("visible"));
  expect(primary().getAttribute("src")).toBe("blob:new");
});
it("再生開始位置が後半の場面なら前の場面を再生しない", async () => {
  const e = edit(); e.clips[0].endUs = 2_000_000;
  e.sources.push({ ...e.sources[0], localId: "s2", url: "blob:second" });
  e.clips.push({ ...e.clips[0], id: "c2", sourceId: "s2" });
  const played: string[] = [];
  vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(async function (this: HTMLMediaElement) { played.push(this.getAttribute("src") ?? ""); this.currentTime = 2; });
  render(<Preview edit={e} selected="c2" blocked={false} />);
  await waitFor(() => expect(primary().style.visibility).toBe("visible")); fireEvent.click(playButton()); await screen.findByText("再生が終わりました");
  expect(played).toEqual(["blob:second"]);
});

it("再生APIがError以外で拒否された場合も再操作できる", async () => {
  vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce("rejected");
  render(<Preview edit={edit()} selected="c1" blocked={false} />);
  await waitFor(() => expect(primary().style.visibility).toBe("visible"));
  fireEvent.click(playButton());
  await screen.findByText("試し再生に失敗しました");
  expect(playButton()).toHaveProperty("disabled", false);
});

it("元動画が見つからない場面を再生しない", async () => {
  const e = edit();
  e.clips[0].sourceId = "missing";
  render(<Preview edit={e} selected="c1" blocked={false} />);
  fireEvent.click(playButton());
  await screen.findByText("場面の元動画を取得できません");
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
});

it("フレーム表示時刻を進捗へ反映し、終端で監視を解除する", async () => {
  const progress = vi.fn();
  render(<Preview edit={edit()} selected="c1" blocked={false} onProgress={progress} />);
  await waitFor(() => expect(primary().style.visibility).toBe("visible"));
  let callback: VideoFrameRequestCallback | undefined;
  const request = vi.fn((fn: VideoFrameRequestCallback) => { callback = fn; return 7; });
  const cancel = vi.fn();
  Object.defineProperties(primary(), {
    requestVideoFrameCallback: { configurable: true, value: request },
    cancelVideoFrameCallback: { configurable: true, value: cancel },
  });
  fireEvent.click(playButton());
  await screen.findByText("再生中");
  const frame = (mediaTime: number): VideoFrameCallbackMetadata => ({ mediaTime, width: 720, height: 1280, presentationTime: 0, expectedDisplayTime: 0, presentedFrames: 1, processingDuration: 0 });
  await act(async () => { callback?.(0, frame(2)); });
  expect(progress).toHaveBeenCalledWith(2_000_000);
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => { callback?.(0, frame(4)); });
  await screen.findByText("再生が終わりました");
  expect(progress).toHaveBeenLastCalledWith(4_000_000);
  expect(cancel).toHaveBeenCalledWith(7);
  expect(request).toHaveBeenCalledTimes(2);
  // キャンセル直前に配送されていた古いフレーム通知でも、完了済みの進捗を変更しない。
  const count = progress.mock.calls.length;
  await act(async () => { callback?.(0, frame(3)); });
  expect(progress).toHaveBeenCalledTimes(count);
  expect(request).toHaveBeenCalledTimes(2);
  expect(screen.getByText("再生が終わりました")).toBeTruthy();
});

it("タブが表示されたままなら再生を停止しない", async () => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  render(<Preview edit={edit()} selected="c1" blocked={false} />);
  await waitFor(() => expect(primary().style.visibility).toBe("visible"));
  fireEvent.click(playButton());
  await screen.findByText("再生中");
  const pauses = vi.mocked(HTMLMediaElement.prototype.pause).mock.calls.length;
  fireEvent(document, new Event("visibilitychange"));
  expect(screen.getByText("再生中")).toBeTruthy();
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(pauses);
});

it("再生時刻の設定がブラウザに拒否されたらプレビューを表示しない", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set").mockImplementation(() => { throw new DOMException("seek failed", "InvalidStateError"); });
  render(<Preview edit={edit()} selected="c1" blocked={false} seekTo={{ positionUs: 2_000_000, requestId: 1 }} />);
  await act(async () => {});
  expect(primary().style.visibility).toBe("hidden");
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
});

it("次の場面の先読みが一度失敗しても切替時にシークをやり直す", async () => {
  const e = edit();
  e.clips[0].endUs = 2_000_000;
  e.sources.push({ ...e.sources[0], localId: "s2", url: "blob:second" });
  e.clips.push({ ...e.clips[0], id: "c2", sourceId: "s2", startUs: 1_000_000, endUs: 3_000_000 });
  const setter = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime")?.set;
  if (!setter) throw new Error("currentTime setter unavailable");
  let secondSeek = 0;
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set").mockImplementation(function (this: HTMLMediaElement, value: number) {
    if (this.getAttribute("src") === "blob:second" && value === 1) {
      secondSeek++;
      if (secondSeek === 1) throw new Error("一時的な先読み失敗");
    }
    setter.call(this, value);
    queueMicrotask(() => this.dispatchEvent(new Event("seeked")));
  });
  vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(async function (this: HTMLMediaElement) {
    this.currentTime = this.getAttribute("src") === "blob:second" ? 3 : 2;
  });
  const progress = vi.fn();
  render(<Preview edit={e} selected="c1" blocked={false} onProgress={progress} />);
  await waitFor(() => expect(primary().style.visibility).toBe("visible"));
  fireEvent.click(playButton());
  await screen.findByText("再生が終わりました");
  expect(secondSeek).toBe(2);
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2);
  expect(progress).toHaveBeenLastCalledWith(4_000_000);
});


it("初期フレームの準備中に再生を始めても初期表示が再生状態を上書きしない", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(0);
  const progress = vi.fn();
  render(<Preview edit={edit()} selected="c1" blocked={false} onProgress={progress} />);
  expect(primary().style.visibility).toBe("hidden");
  fireEvent.click(playButton());
  fireEvent(primary(), new Event("loadeddata"));
  await screen.findByText("再生中");
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce();
  expect(primary().style.visibility).toBe("visible");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "一時停止" })); });
  expect(screen.getByText("一時停止")).toBeTruthy();
});
