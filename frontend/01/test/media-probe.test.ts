// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FFmpeg } from "@ffmpeg/ffmpeg";
import { checkPlayback, probe, probeLocalFile } from "../src/media/probe";
import { MAX_BYTES } from "../src/editor/edit";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
type Log = (entry: { type: string; message: string }) => void;
function fakeProbe(
  rc: number,
  raw: string | Uint8Array,
  messages: { type: string; message: string }[] = [],
) {
  let listener: Log | undefined;
  const fake = {
    on: vi.fn((_event: string, cb: Log) => {
      listener = cb;
    }),
    off: vi.fn((_event: string, cb: Log) => {
      if (listener === cb) listener = undefined;
    }),
    ffprobe: vi.fn(async () => {
      for (const m of messages) listener?.(m);
      return rc;
    }),
    readFile: vi.fn(async () => raw),
    deleteFile: vi.fn(async () => true),
  };
  return { fake, ff: fake as unknown as FFmpeg };
}
describe("FFprobeの終了・ログ・応答検証", () => {
  it.each([0, -1])(
    "終了コード %i の有効な応答を返しログ監視を解除",
    async (rc) => {
      const { fake, ff } = fakeProbe(rc, '{"format":{}}', [
        { type: "stdout", message: "ok" },
        { type: "stderr", message: " " },
      ]);
      expect(await probe(ff, "input.mp4")).toEqual({ format: {} });
      expect(fake.deleteFile).toHaveBeenCalledWith("probe.json");
      expect(fake.off).toHaveBeenCalledWith("log", fake.on.mock.calls[0][1]);
      expect(fake.ffprobe).toHaveBeenCalledWith(
        expect.arrayContaining([
          "-protocol_whitelist",
          "file",
          "-enable_drefs",
          "0",
        ]),
      );
    },
  );
  it.each([
    { rc: 1, raw: "{}", messages: [] },
    {
      rc: 0,
      raw: "{}",
      messages: [{ type: "stderr", message: "invalid video" }],
    },
    { rc: 0, raw: new Uint8Array([1]), messages: [] },
    { rc: 0, raw: "x".repeat(1_048_577), messages: [] },
    { rc: 0, raw: "{", messages: [] },
    { rc: 0, raw: '{"error":{}}', messages: [] },
    { rc: 0, raw: "null", messages: [] },
  ])(
    "不正なFFprobe応答を拒否しログ監視を解除 %#",
    async ({ rc, raw, messages }) => {
      const { fake, ff } = fakeProbe(rc, raw, messages);
      await expect(probe(ff, "input.mp4")).rejects.toThrow();
      expect(fake.off).toHaveBeenCalledWith("log", fake.on.mock.calls[0][1]);
    },
  );
});
function playbackVideo(duration = 4, width = 720) {
  const v = document.createElement("video");
  Object.defineProperties(v, {
    duration: { value: duration },
    videoWidth: { value: width },
  });
  vi.spyOn(v, "load").mockImplementation(() => {});
  vi.spyOn(document, "createElement").mockReturnValue(v);
  return v;
}
describe("ブラウザーでの読み込み検査", () => {
  it("正常読み込み後にURLを取り除く", async () => {
    const v = playbackVideo();
    const pending = checkPlayback("blob:test", new AbortController().signal);
    v.dispatchEvent(new Event("loadeddata"));
    await pending;
    expect(v.hasAttribute("src")).toBe(false);
    expect(v.load).toHaveBeenCalledOnce();
  });
  it.each([
    { duration: NaN, width: 720 },
    { duration: 0, width: 720 },
    { duration: 4, width: 0 },
  ])("不正な再生情報を拒否 %#", async ({ duration, width }) => {
    const v = playbackVideo(duration, width);
    const pending = checkPlayback("blob:test", new AbortController().signal);
    const assertion = expect(pending).rejects.toThrow("動画の表示時間");
    v.dispatchEvent(new Event("loadeddata"));
    await assertion;
    expect(v.hasAttribute("src")).toBe(false);
    expect(v.load).toHaveBeenCalledOnce();
  });
  it("読み込み失敗・中断を拒否する", async () => {
    const v = playbackVideo();
    const ac = new AbortController();
    const pending = checkPlayback("blob:test", ac.signal);
    const assertion = expect(pending).rejects.toThrow();
    ac.abort();
    await assertion;
    expect(v.load).toHaveBeenCalledOnce();
  });
  it("エラーイベントで拒否する", async () => {
    const v = playbackVideo();
    const pending = checkPlayback("blob:test", new AbortController().signal);
    const assertion = expect(pending).rejects.toThrow("読み込めません");
    v.dispatchEvent(new Event("error"));
    await assertion;
    expect(v.hasAttribute("src")).toBe(false);
  });
  it("10秒の読み込み制限を超えると拒否する", async () => {
    vi.useFakeTimers();
    const v = playbackVideo();
    const pending = checkPlayback("blob:test", new AbortController().signal);
    const assertion = expect(pending).rejects.toThrow("読み込めません");
    await vi.advanceTimersByTimeAsync(10000);
    await assertion;
    expect(v.load).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("事前に中断済みなら動画要素を作らない", async () => {
    const spy = vi.spyOn(document, "createElement");
    const ac = new AbortController();
    ac.abort();
    await expect(checkPlayback("blob:test", ac.signal)).rejects.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });
});
it("空・容量超過・MP4以外・不許可MIMEをエンジン起動前に拒否する", async () => {
  const big = new File(["x"], "a.mp4", { type: "video/mp4" });
  Object.defineProperty(big, "size", { value: MAX_BYTES + 1 });
  for (const file of [
    new File([], "a.mp4"),
    big,
    new File(["x"], "a.webm"),
    new File(["x"], "a.mp4", { type: "text/html" }),
  ]) {
    await expect(
      probeLocalFile(file, new AbortController().signal),
    ).rejects.toThrow();
  }
});
