// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withEngine } from "../src/media/engine";
import { FFmpeg } from "@ffmpeg/ffmpeg";

const { load, terminate } = vi.hoisted(() => ({ load: vi.fn(), terminate: vi.fn() }));
vi.mock("@ffmpeg/ffmpeg", () => ({ FFmpeg: class { load = load; terminate = terminate; } }));
vi.mock("@ffmpeg/core?url", () => ({ default: "/test-core.js" }));
vi.mock("@ffmpeg/core/wasm?url", () => ({ default: "/test-core.wasm" }));
beforeEach(() => { load.mockReset().mockResolvedValue(true); terminate.mockReset(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("起動、処理、解放を順に実行し、結果を返す", async () => {
  vi.useFakeTimers();
  const signal = new AbortController().signal;
  const remove = vi.spyOn(signal, "removeEventListener");
  const task = vi.fn(async (ff: FFmpeg) => { expect(ff).toBeInstanceOf(FFmpeg); expect(load).toHaveBeenCalledOnce(); return "result"; });
  await expect(withEngine(signal, 1000, task)).resolves.toBe("result");
  expect(load).toHaveBeenCalledWith({ coreURL: "/test-core.js", wasmURL: "/test-core.wasm" });
  expect(task).toHaveBeenCalledOnce();
  expect(terminate).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  expect(vi.getTimerCount()).toBe(0);
});
it("事前中断は起動しない", async () => {
  const ac = new AbortController(); ac.abort();
  const task = vi.fn();
  await expect(withEngine(ac.signal, 100, task)).rejects.toMatchObject({ name: "AbortError" });
  expect(load).not.toHaveBeenCalled(); expect(task).not.toHaveBeenCalled(); expect(terminate).not.toHaveBeenCalled();
});
it.each(["load", "task"])("%sの失敗時もリソースを解放", async where => {
  const error = new Error("engine failure");
  if (where === "load") load.mockRejectedValueOnce(error);
  const task = vi.fn().mockRejectedValueOnce(error);
  await expect(withEngine(new AbortController().signal, 1000, task)).rejects.toBe(error);
  expect(terminate).toHaveBeenCalledOnce();
  expect(task).toHaveBeenCalledTimes(where === "load" ? 0 : 1);
});
it("読み込み中に中断した場合は処理を開始せず終了", async () => {
  vi.useFakeTimers();
  const ac = new AbortController();
  let finish: (value: boolean) => void = () => {};
  load.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; }));
  const task = vi.fn();
  const result = withEngine(ac.signal, 1000, task);
  const assertion = expect(result).rejects.toMatchObject({ name: "AbortError" });
  ac.abort(); finish(true);
  await assertion;
  expect(task).not.toHaveBeenCalled(); expect(terminate).toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
it("処理の制限時間を超えたら失敗し監視を解除", async () => {
  vi.useFakeTimers();
  const task = vi.fn(() => new Promise<string>(() => {}));
  const result = withEngine(new AbortController().signal, 100, task);
  const assertion = expect(result).rejects.toThrow("制限時間");
  await vi.advanceTimersByTimeAsync(100);
  await assertion;
  expect(task).toHaveBeenCalledOnce(); expect(terminate).toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
});

it("処理中の中断は遅れて成功が返っても結果を採用しない", async () => {
  vi.useFakeTimers();
  const ac = new AbortController();
  let finish: (value: string) => void = () => {};
  const task = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  const result = withEngine(ac.signal, 1000, task);
  const assertion = expect(result).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(0);
  expect(task).toHaveBeenCalledOnce(); ac.abort(); finish("late result");
  await assertion;
  expect(terminate).toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
});
