// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FFmpeg } from "@ffmpeg/ffmpeg";
import { withEngine } from "../src/media/engine";
import { probeLocalFile } from "../src/media/probe";

vi.mock("../src/media/engine", () => ({ withEngine: vi.fn() }));
const engine = vi.mocked(withEngine);
type Log = (entry: { type: string; message: string }) => void;
const payload = { format: { tags: { major_brand: "isom" }, format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "4.2" }, streams: [{ codec_type: "video", codec_name: "h264", width: 720, height: 1280, pix_fmt: "yuv420p", avg_frame_rate: "30/1", time_base: "1/90000", duration: "4.000000", start_time: "0.100000" }] };
const createURL = vi.fn(() => "blob:local-test");
const revokeURL = vi.fn();
function setup(rc = 0, frame = true) {
  const logs = new Set<Log>();
  const ff = {
    on: vi.fn((_event: string, log: Log) => { logs.add(log); }),
    off: vi.fn((_event: string, log: Log) => { logs.delete(log); }),
    writeFile: vi.fn(async () => true), ffprobe: vi.fn(async () => 0),
    readFile: vi.fn(async () => JSON.stringify(payload)), deleteFile: vi.fn(async () => true),
    exec: vi.fn(async () => {
      for (const log of logs) { log({ type: "stdout", message: "frame=0" }); if (frame) log({ type: "stdout", message: "frame=1" }); }
      return rc;
    }),
  };
  engine.mockImplementation(async (_signal, _max, task) => task(ff as unknown as FFmpeg));
  return ff;
}
function file(type = "video/mp4") {
  const f = new File(["test"], "sample.MP4", { type });
  Object.defineProperty(f, "arrayBuffer", { configurable: true, value: async () => new Uint8Array([116,101,115,116]).buffer });
  return f;
}
function video() {
  const v = document.createElement("video");
  Object.defineProperties(v, { duration: { value: 4 }, videoWidth: { value: 720 } });
  vi.spyOn(v, "load").mockImplementation(() => {});
  vi.spyOn(document, "createElement").mockReturnValue(v);
  return v;
}
beforeEach(() => {
  engine.mockReset(); createURL.mockClear(); revokeURL.mockClear();
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: createURL, revokeObjectURL: revokeURL }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(["video/mp4", "application/octet-stream", ""])("デコード成功と再生検査後に情報を返しURLを解放: %s", async type => {
  const ff = setup(); const v = video(); const f = file(type); const ac = new AbortController();
  const pending = probeLocalFile(f, ac.signal);
  // microtaskの連鎖を完了してからloadeddataを発行する。
  await vi.waitFor(() => expect(v.getAttribute("src")).toBe("blob:local-test"));
  v.dispatchEvent(new Event("loadeddata"));
  await expect(pending).resolves.toMatchObject({ width: 720, height: 1280, durationUs: 4_000_000, sizeBytes: 4, videoCodec: "h264" });
  expect(engine).toHaveBeenCalledWith(ac.signal, 90_000, expect.any(Function));
  expect(ff.writeFile).toHaveBeenCalledWith("input.mp4", new Uint8Array([116,101,115,116]));
  expect(ff.exec).toHaveBeenCalledWith(expect.arrayContaining(["-xerror", "-protocol_whitelist", "file", "-enable_drefs", "0", "-t", "1"]));
  expect(revokeURL).toHaveBeenCalledExactlyOnceWith("blob:local-test");
});
it.each([[1, true], [0, false]] as const)("デコード失敗またはフレームなしは拒否: %s / %s", async (rc, frame) => {
  setup(rc, frame);
  await expect(probeLocalFile(file(), new AbortController().signal)).rejects.toThrow("冒頭");
  expect(createURL).not.toHaveBeenCalled();
});
it("ブラウザ再生失敗でもURLを解放する", async () => {
  setup(); const v = video();
  const pending = probeLocalFile(file(), new AbortController().signal);
  const assertion = expect(pending).rejects.toThrow("読み込めません");
  await vi.waitFor(() => expect(v.getAttribute("src")).toBe("blob:local-test"));
  v.dispatchEvent(new Event("error")); await assertion;
  expect(revokeURL).toHaveBeenCalledExactlyOnceWith("blob:local-test");
});
it("ファイル読み込み中の中断後にFFmpegへ書き込まない", async () => {
  const ff = setup(); const ac = new AbortController(); const f = file();
  Object.defineProperty(f, "arrayBuffer", { configurable: true, value: async () => { ac.abort(); return new ArrayBuffer(4); } });
  await expect(probeLocalFile(f, ac.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(ff.writeFile).not.toHaveBeenCalled(); expect(createURL).not.toHaveBeenCalled();
});
