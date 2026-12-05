import { expect, it, vi } from "vitest";
import { getSource } from "../src/api/saveClient";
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
