import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FFmpeg } from "@ffmpeg/ffmpeg";
import { createPlan } from "../src/export/plan";
import type { EditState } from "../src/editor/types";
import { render } from "../src/media/render";
import { withEngine } from "../src/media/engine";
import { checkPlayback, probe } from "../src/media/probe";
vi.mock("../src/media/engine", () => ({ withEngine: vi.fn() }));
vi.mock("../src/media/probe", () => ({ checkPlayback: vi.fn(), probe: vi.fn() }));
const data = new Uint8Array([1, 2, 3, 4]);
const video = { codec_type: "video", codec_name: "h264", width: 720, height: 1280, pix_fmt: "yuv420p", avg_frame_rate: "30/1", time_base: "1/90000", duration: "2.000000", start_time: "0.000000", nb_frames: "60", sample_aspect_ratio: "1:1" };
const audio = { codec_type: "audio", codec_name: "aac", channels: 2, channel_layout: "stereo", time_base: "1/48000", start_time: "0.000000", sample_rate: "48000", duration: "2.000000" };
function payload(v: Record<string, unknown> = {}, a?: Record<string, unknown>) {
  return { format: { tags: { major_brand: "isom" }, format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "2.0" }, streams: [{ ...video, ...v }, ...(a ? [{ ...audio, ...a }] : [])] };
}
function plan(hasAudio = false) {
  const state: EditState = { sources: [{ localId: "1", file: new File([data], "input.mp4", { type: "video/mp4" }), url: "blob:input", info: { durationUs: 2_000_000, width: 720, height: 1280, rotation: 0, hasAudio, sizeBytes: 4, fpsNum: 30, fpsDen: 1, videoOriginUs: 0, audioOffsetUs: hasAudio ? 0 : null, audioLayout: hasAudio ? "stereo" : "", videoCodec: "h264", audioCodec: hasAudio ? "aac" : null, sampleAspectRatio: { num: 1, den: 1 } } }], clips: [{ id: "1", sourceId: "1", startUs: 0, endUs: 2_000_000, cropX: 5000, cropY: 5000 }], revision: 1, savedRevision: null };
  return createPlan(state);
}
function setup() {
  type Progress = (value: { time: number }) => void;
  let listener: Progress | undefined;
  const ff = { writeFile: vi.fn(async () => true), readFile: vi.fn<() => Promise<Uint8Array | string>>().mockResolvedValue(data), on: vi.fn((_event: string, callback: Progress) => { listener = callback; }), off: vi.fn((_event: string, callback: Progress) => { if (listener === callback) listener = undefined; }), exec: vi.fn(async (_args: string[]) => { void _args; listener?.({ time: 1_000_000 }); return 0; }) };
  vi.mocked(withEngine).mockImplementation(async (_signal, _max, task) => task(ff as unknown as FFmpeg));
  return ff;
}
beforeEach(() => { vi.resetAllMocks(); vi.mocked(probe).mockResolvedValue(payload()); vi.mocked(checkPlayback).mockResolvedValue(undefined); });
afterEach(() => vi.restoreAllMocks());
const signal = () => new AbortController().signal;
it.each([["編集/動画.MP4", "編集_動画.mp4"], ["CON", "reel.mp4"], ["...", "reel.mp4"], ["ＡＢＣ", "ABC.mp4"], ["x".repeat(80), "x".repeat(70) + ".mp4"]])("検査済みMP4と安全なファイル名を返す: %s", async (name, filename) => {
  const ff = setup(); const progress = vi.fn(); const note = vi.fn();
  const result = await render(plan(), name, signal(), note, progress);
  try {
    expect(result).toMatchObject({ filename, width: 720, height: 1280, fps: 30, durationUs: 2_000_000, hasAudio: false, sizeBytes: 4 });
    expect(result.blob.type).toBe("video/mp4"); expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(data);
    expect(ff.writeFile).toHaveBeenCalledWith("input-0.mp4", data);
    expect(ff.exec).toHaveBeenCalledTimes(2); expect(ff.exec.mock.calls[0][0]).toContain("output.mp4"); expect(ff.exec.mock.calls[1][0]).toContain("null");
    expect(ff.off).toHaveBeenCalledWith("progress", ff.on.mock.calls[0][1]);
    expect(progress.mock.calls.map(x => x[0])).toEqual(expect.arrayContaining([5, 15, 90, 95, 98]));
    expect(checkPlayback).toHaveBeenCalledWith(result.url, expect.any(AbortSignal));
  } finally { URL.revokeObjectURL(result.url); }
});
it("AAC音声付きの出力を検査する", async () => {
  setup(); vi.mocked(probe).mockResolvedValue(payload({}, {}));
  const result = await render(plan(true), "audio", signal(), vi.fn());
  try { expect(result.hasAudio).toBe(true); } finally { URL.revokeObjectURL(result.url); }
});
it("FFmpeg変換失敗時に進捗リスナーを解除する", async () => {
  const ff = setup(); ff.exec.mockResolvedValueOnce(1);
  await expect(render(plan(), "test", signal(), vi.fn())).rejects.toThrow("MP4を作れません");
  expect(ff.off).toHaveBeenCalledOnce(); expect(ff.readFile).not.toHaveBeenCalled(); expect(checkPlayback).not.toHaveBeenCalled();
});
it.each([{ raw: "text" }, { raw: new Uint8Array(0) }])("不正な出力ファイルを拒否 %#", async ({ raw }) => {
  const ff = setup(); ff.readFile.mockResolvedValue(raw);
  await expect(render(plan(), "test", signal(), vi.fn())).rejects.toThrow("容量"); expect(probe).not.toHaveBeenCalled();
});
it.each([{ width: 640 }, { height: 720 }, { avg_frame_rate: "25/1" }, { nb_frames: "59" }, { duration: "1.900000" }, { sample_aspect_ratio: "2:1" }])("出力が計画と一致しない場合は拒否 %#", async patch => {
  setup(); vi.mocked(probe).mockResolvedValue(payload(patch));
  await expect(render(plan(), "test", signal(), vi.fn())).rejects.toThrow("計画と一致しません"); expect(checkPlayback).not.toHaveBeenCalled();
});
it.each([{ sample_rate: "44100" }, { duration: "invalid" }, { duration: "1.5" }])("不正な音声の出力を拒否 %#", async patch => {
  setup(); vi.mocked(probe).mockResolvedValue(payload({}, patch));
  await expect(render(plan(true), "test", signal(), vi.fn())).rejects.toThrow("計画と一致しません");
});
it("音声付きの予定なのに音声がない場合は拒否する", async () => {
  setup(); await expect(render(plan(true), "test", signal(), vi.fn())).rejects.toThrow("計画と一致しません");
});
it("最終デコード失敗の場合はダウンロード用URLを発行しない", async () => {
  const ff = setup(); ff.exec.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
  const create = vi.spyOn(URL, "createObjectURL");
  await expect(render(plan(), "test", signal(), vi.fn())).rejects.toThrow("最後まで読み出せません"); expect(create).not.toHaveBeenCalled();
});
it("ブラウザ再生検査が失敗したら完成動画URLを解放する", async () => {
  setup(); const create = vi.spyOn(URL, "createObjectURL"); const revoke = vi.spyOn(URL, "revokeObjectURL"); const error = new Error("再生失敗"); vi.mocked(checkPlayback).mockRejectedValue(error);
  await expect(render(plan(), "test", signal(), vi.fn())).rejects.toBe(error); expect(revoke).toHaveBeenCalledExactlyOnceWith(create.mock.results[0].value);
});
it("取得前のサーバー素材を直接書き出さない", async () => {
  const ff = setup(); const p = plan();
  await expect(render({ ...p, sources: [{ kind: "saved", id: "1", sha256: "0".repeat(64), info: p.sources[0].info }] }, "test", signal(), vi.fn())).rejects.toThrow("元動画を取得");
  expect(ff.writeFile).not.toHaveBeenCalled();
});

it("動画情報にstreams配列が存在しない場合は完成MP4を公開しない", async () => {
  const ff = setup();
  vi.mocked(probe).mockResolvedValueOnce({ format: { duration: "2.0" } });
  const create = vi.spyOn(URL, "createObjectURL");
  await expect(render(plan(), "test", signal(), vi.fn())).rejects.toThrow("完成した動画の情報を取得できません");
  expect(ff.exec).toHaveBeenCalledTimes(1);
  expect(create).not.toHaveBeenCalled();
  expect(checkPlayback).not.toHaveBeenCalled();
});

it("75MBを超える完成動画は再生検査や公開に進まない", async () => {
  const ff = setup();
  ff.readFile.mockResolvedValueOnce(new Uint8Array(75_000_001));
  const create = vi.spyOn(URL, "createObjectURL");
  await expect(render(plan(), "test", signal(), vi.fn())).rejects.toThrow("完成したファイルの容量が正しくありません");
  expect(probe).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it("中断後のFFmpeg進捗イベントを画面へ通知しない", async () => {
  const ff = setup();
  const ac = new AbortController();
  const progress = vi.fn();
  ff.exec.mockImplementationOnce(async () => {
    ac.abort();
    ff.on.mock.calls[0][1]({ time: 1_000_000 });
    return 1;
  });
  await expect(render(plan(), "test", ac.signal, vi.fn(), progress)).rejects.toThrow("MP4を作れません");
  expect(progress.mock.calls.map(call => call[0])).toEqual([5, 15]);
  expect(ff.off).toHaveBeenCalledOnce();
  expect(ff.readFile).not.toHaveBeenCalled();
});
