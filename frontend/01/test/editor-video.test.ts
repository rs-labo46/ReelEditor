// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { waitForVideo, withPreviewVideos } from "../src/editor/video";
import { measureDrag } from "../src/editor/drag";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it("中断済みの動画監視は即座に終了しイベントとタイマーを残さない", async () => {
  vi.useFakeTimers();
  const video = document.createElement("video");
  const abort = new AbortController();
  const remove = vi.spyOn(video, "removeEventListener");
  const removeAbort = vi.spyOn(abort.signal, "removeEventListener");
  abort.abort();
  await expect(waitForVideo(video, "seeked", abort.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(remove).toHaveBeenCalledWith("seeked", expect.any(Function));
  expect(remove).toHaveBeenCalledWith("error", expect.any(Function));
  expect(removeAbort).toHaveBeenCalledWith("abort", expect.any(Function));
  expect(vi.getTimerCount()).toBe(0);
});

it("動画要素不足・操作禁止・空編集では再生を開始しない", async () => {
  const first = document.createElement("video"), second = document.createElement("video");
  const play = vi.fn(async () => {});
  await withPreviewVideos(null, second, false, 1_000_000, play);
  await withPreviewVideos(first, null, false, 1_000_000, play);
  await withPreviewVideos(first, second, true, 1_000_000, play);
  await withPreviewVideos(first, second, false, 0, play);
  expect(play).not.toHaveBeenCalled();
  await withPreviewVideos(first, second, false, 1_000_000, play);
  expect(play).toHaveBeenCalledExactlyOnceWith(first, second);
});

it("ドラッグ開始に必要なDOMまたは場面が欠落していれば開始しない", () => {
  const view = document.createElement("div"), track = document.createElement("div");
  view.append(track);
  expect(measureDrag(null, view, 2)).toBeNull();
  expect(measureDrag(track, null, 2)).toBeNull();
  expect(measureDrag(track, view, 2)).toBeNull();
  const first = document.createElement("div"), second = document.createElement("div");
  first.dataset.clipIndex = "0"; second.dataset.clipIndex = "1";
  track.append(first, second);
  vi.spyOn(track, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 0, 201, 100));
  vi.spyOn(first, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 0, 100, 100));
  vi.spyOn(second, "getBoundingClientRect").mockReturnValue(new DOMRect(111, 0, 100, 100));
  expect(measureDrag(track, view, 2)).toEqual({ track, view, trackLeft: 10, bounds: [{ left: 0, right: 100 }, { left: 101, right: 201 }] });
});
