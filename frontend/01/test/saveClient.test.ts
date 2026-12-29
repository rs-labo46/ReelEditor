import { expect, it, vi } from "vitest";
import { complete, deleteSource, detail, getSource, readURL, reserve, save } from "../src/api/saveClient";
import { sessionHttp } from "../src/auth/session";

vi.mock("../src/auth/session", () => ({ sessionHttp: vi.fn() }));

it("元動画の開始時刻と音声のずれを符号付き整数として読み取る", async () => {
  vi.mocked(sessionHttp).mockResolvedValueOnce({
    source: {
      id: "1",
      original_name: "sample.mp4",
      state: "ready",
      size_bytes: 2419,
      duration_us: 1_000_000,
      width: 360,
      height: 640,
      rotation: 0,
      fps_num: 24,
      fps_den: 1,
      sar_num: 1,
      sar_den: 1,
      video_origin_us: -50_000,
      audio_offset_us: -20_000,
      audio_layout: "mono",
      has_audio: true,
      sha256: "1".repeat(64),
      failure_code: null,
      delete_pending: false,
      upload_expires_at: null,
    },
  });

  await expect(
    getSource("1", "1", new AbortController().signal),
  ).resolves.toMatchObject({
    video_origin_us: -50_000,
    audio_offset_us: -20_000,
  });
});

const project = { id: "1", name: "動画", version: "2", source_count: 1, clip_count: 1 };
const item = { source_id: "2", start_us: 0, end_us: 1_000_000, crop_x: 5000, crop_y: 5000 };
const source = {
  id: "2", original_name: "sample.mp4", state: "reserved", size_bytes: null,
  duration_us: null, width: null, height: null, rotation: null, fps_num: null,
  fps_den: null, sar_num: null, sar_den: null, video_origin_us: null,
  audio_offset_us: null, audio_layout: null, has_audio: null, sha256: null,
  failure_code: null, delete_pending: false, upload_expires_at: null,
};
const link = { url: "https://storage.example.com/test", expires_at: "2026-12-22T12:00:00Z" };

it("プロジェクトの編集情報を元動画と場面の両方から復元する", async () => {
  vi.mocked(sessionHttp).mockResolvedValueOnce({ project, sources: [source], clips: [item] });
  await expect(detail("1")).resolves.toEqual({ project, sources: [source], clips: [item] });
  expect(sessionHttp).toHaveBeenLastCalledWith("/projects/1", "GET");
});

it.each([{ sources: null, clips: [] }, { sources: [source, source, source, source], clips: [] }, { sources: [], clips: null }, { sources: [], clips: [item, item, item, item] }])("不正な素材・場面一覧を受け入れない: %j", async data => {
  vi.mocked(sessionHttp).mockResolvedValueOnce({ project, ...data });
  await expect(detail("1")).rejects.toMatchObject({ kind: "INVALID_RESPONSE" });
});

it.each([{ state: "unknown" }, { delete_pending: "false" }, { has_audio: "true" }])("不正な元動画の属性を受け入れない: %j", async patch => {
  vi.mocked(sessionHttp).mockResolvedValueOnce({ source: { ...source, ...patch } });
  await expect(getSource("1", "2", new AbortController().signal)).rejects.toMatchObject({ kind: "INVALID_RESPONSE" });
});

it("保存枠の発行では一時URLと指定ヘッダーを取得する", async () => {
  const signal = new AbortController().signal;
  const upload = { ...link, method: "PUT", headers: [{ name: "Content-Type", value: "video/mp4" }] };
  vi.mocked(sessionHttp).mockResolvedValueOnce({ source, upload });
  await expect(reserve("1", "request-key", "sample.mp4", signal)).resolves.toEqual({ source, upload });
  expect(sessionHttp).toHaveBeenLastCalledWith("/projects/1/sources", "POST", { request_key: "request-key", original_name: "sample.mp4" }, signal);
  vi.mocked(sessionHttp).mockResolvedValueOnce({ source, upload: null });
  await expect(reserve("1", "request-key", "sample.mp4", signal)).resolves.toEqual({ source, upload: null });
});

it.each([{ headers: null }, { headers: Array.from({length: 5}, () => ({ name: "Content-Type", value: "video/mp4" })) }])("不正なアップロード設定ではURLを利用できない", async ({ headers }) => {
  vi.mocked(sessionHttp).mockResolvedValueOnce({ source, upload: { ...link, method: "PUT", headers } });
  await expect(reserve("1", "key", "sample.mp4", new AbortController().signal)).rejects.toMatchObject({ kind: "INVALID_RESPONSE" });
});

it("検査開始・一時読み取りURL・編集保存はそれぞれのAPIを呼ぶ", async () => {
  const signal = new AbortController().signal;
  vi.mocked(sessionHttp).mockResolvedValueOnce({ source: { ...source, state: "validating" } });
  await expect(complete("1", "2", signal)).resolves.toMatchObject({ state: "validating" });
  expect(sessionHttp).toHaveBeenLastCalledWith("/projects/1/sources/2/complete", "POST", undefined, signal);
  vi.mocked(sessionHttp).mockResolvedValueOnce(link);
  await expect(readURL("1", "2", signal)).resolves.toEqual(link);
  expect(sessionHttp).toHaveBeenLastCalledWith("/projects/1/sources/2/read-url", "POST", undefined, signal);
  vi.mocked(sessionHttp).mockResolvedValueOnce({ project, clips: [item] });
  await expect(save("1", "1", [item], signal)).resolves.toEqual({ project, clips: [item] });
  expect(sessionHttp).toHaveBeenLastCalledWith("/projects/1/edit", "PUT", { version: "1", clips: [item] }, signal);
});

it("削除は受付状態と新しい版番号を確認する", async () => {
  const signal = new AbortController().signal;
  vi.mocked(sessionHttp).mockResolvedValueOnce({ status: "deleting", version: "3" });
  await expect(deleteSource("1", "2", "2", signal)).resolves.toBe("3");
  expect(sessionHttp).toHaveBeenLastCalledWith("/projects/1/sources/2", "DELETE", { version: "2" }, signal);
  vi.mocked(sessionHttp).mockResolvedValueOnce({ status: "unknown", version: "3" });
  await expect(deleteSource("1", "2", "2", signal)).rejects.toMatchObject({ kind: "INVALID_RESPONSE" });
});

it("不正IDはAPI送信前に拒否する", async () => {
  const calls = vi.mocked(sessionHttp).mock.calls.length;
  await expect(detail("../1")).rejects.toMatchObject({ kind: "INVALID_INPUT" });
  await expect(getSource("1", "0", new AbortController().signal)).rejects.toMatchObject({ kind: "INVALID_INPUT" });
  expect(sessionHttp).toHaveBeenCalledTimes(calls);
});

it("書き出し時だけ保存版を指定し、不正な版番号は送らない", async () => {
  vi.mocked(sessionHttp).mockClear().mockResolvedValueOnce({ project, sources: [], clips: [] });
  await detail("1", "2");
  expect(sessionHttp).toHaveBeenCalledExactlyOnceWith("/projects/1?export_version=2", "GET");
  for (const version of ["2&extra=1", "0", "01", "", "-1", "9223372036854775808"]) {
    await expect(detail("1", version)).rejects.toMatchObject({ kind: "INVALID_INPUT" });
  }
  expect(sessionHttp).toHaveBeenCalledOnce();
});
