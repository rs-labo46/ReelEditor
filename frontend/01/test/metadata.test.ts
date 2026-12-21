import { describe, expect, it } from "vitest";
import { integer, readProbe, record } from "../src/media/metadata";

const video = {
  codec_type: "video",
  codec_name: "h264",
  width: 720,
  height: 1280,
  pix_fmt: "yuv420p",
  avg_frame_rate: "30/1",
  time_base: "1/90000",
  duration: "4.000000",
  start_time: "0.100000",
};
const audio = {
  codec_type: "audio",
  codec_name: "aac",
  channels: 2,
  channel_layout: "stereo",
  time_base: "1/48000",
  start_time: "0.125000",
};
const format = {
  tags: { major_brand: "isom" },
  format_name: "mov,mp4,m4a,3gp,3g2,mj2",
  duration: "4.2",
};
function probe(v: Record<string, unknown> = {}, a?: Record<string, unknown>) {
  return {
    format,
    streams: [{ ...video, ...v }, ...(a ? [{ ...audio, ...a }] : [])],
  };
}

describe("FFprobe メタデータの境界値", () => {
  it("音声なしとAACを正しい時刻・画素比・回転に変換する", () => {
    expect(readProbe(probe(), 123)).toEqual({
      durationUs: 4_000_000,
      width: 720,
      height: 1280,
      rotation: 0,
      hasAudio: false,
      sizeBytes: 123,
      fpsNum: 30,
      fpsDen: 1,
      videoOriginUs: 100_000,
      audioOffsetUs: null,
      audioLayout: "",
      videoCodec: "h264",
      audioCodec: null,
      sampleAspectRatio: { num: 1, den: 1 },
    });
    expect(
      readProbe(
        probe(
          {
            sample_aspect_ratio: "4:3",
            pix_fmt: "yuvj420p",
            avg_frame_rate: "30000/1001",
            side_data_list: [
              { side_data_type: "Other" },
              { side_data_type: "Display Matrix", rotation: -90 },
            ],
            tags: { rotate: "270" },
          },
          {},
        ),
        123,
      ),
    ).toMatchObject({
      rotation: 270,
      hasAudio: true,
      audioCodec: "aac",
      audioLayout: "stereo",
      audioOffsetUs: 25_000,
      fpsNum: 30000,
      fpsDen: 1001,
      sampleAspectRatio: { num: 4, den: 3 },
    });
    expect(
      readProbe(
        probe(
          { tags: { rotate: "90" }, start_time: "-0.1" },
          { channels: 1, channel_layout: "mono" },
        ),
        1,
      ),
    ).toMatchObject({
      rotation: 90,
      videoOriginUs: -100_000,
      audioLayout: "mono",
      audioOffsetUs: 225_000,
    });
    for (const sar of ["", "N/A"])
      expect(
        readProbe(probe({ sample_aspect_ratio: sar }), 1).sampleAspectRatio,
      ).toEqual({ num: 1, den: 1 });
    expect(
      readProbe(
        probe({
          width: 1920,
          height: 1080,
          coded_width: 1920,
          coded_height: 1080,
          duration: "60",
        }),
        1,
      ).durationUs,
    ).toBe(60_000_000);
  });
  it.each([null, [], "x", 0, false, undefined])(
    "不正なオブジェクト %s を拒否",
    (v) => expect(() => record(v)).toThrow(),
  );
  it.each(["1", NaN, Infinity, 1.5, -1, 11])("不正な整数 %s を拒否", (v) =>
    expect(() => integer(v, 0, 10)).toThrow(),
  );
  it("整数の両端を許容する", () => {
    expect(integer(0, 0, 10)).toBe(0);
    expect(integer(10, 0, 10)).toBe(10);
  });
  it.each([
    { ...probe(), format: null },
    { ...probe(), format: { ...format, tags: null } },
    { ...probe(), format: { ...format, tags: { major_brand: 1 } } },
    { ...probe(), format: { ...format, tags: { major_brand: "webm" } } },
    { ...probe(), format: { ...format, format_name: 1 } },
    { ...probe(), format: { ...format, format_name: "webm" } },
    ...[0, "NaN", "0", "60.000001", "301"].map((duration) => ({
      ...probe(),
      format: { ...format, duration },
    })),
    { ...probe(), streams: null },
    { ...probe(), streams: [] },
    { ...probe(), streams: [video, audio, audio] },
    { ...probe(), streams: [null] },
    { ...probe(), streams: [audio] },
    { ...probe(), streams: [video, video] },
  ])("不正なコンテナやトラックを拒否する %#", (v) =>
    expect(() => readProbe(v, 1)).toThrow(),
  );
  it.each([
    { codec_name: "hevc" },
    { disposition: { attached_pic: 1 } },
    { width: 0 },
    { height: 1921 },
    { width: 1081, height: 1081 },
    { coded_width: 1081, coded_height: 1081 },
    { coded_width: -1 },
    { pix_fmt: "yuv422p" },
    { color_transfer: "smpte2084" },
    { color_transfer: "arib-std-b67" },
    { color_primaries: "bt2020" },
    { avg_frame_rate: "31/1" },
    { avg_frame_rate: 30 },
    { avg_frame_rate: "30" },
    { avg_frame_rate: "a/1" },
    { avg_frame_rate: "30/0" },
    { time_base: "0/1" },
    { sample_aspect_ratio: "9:1" },
    { sample_aspect_ratio: "1:9" },
    {
      side_data_list: [
        { side_data_type: "Display Matrix", rotation: 90 },
        { side_data_type: "Display Matrix", rotation: 90 },
      ],
    },
    {
      side_data_list: [{ side_data_type: "Display Matrix", rotation: 90 }],
      tags: { rotate: "180" },
    },
    { tags: { rotate: 90 } },
    { tags: { rotate: "bad" } },
    { tags: { rotate: "45" } },
    { tags: { rotate: "361" } },
    { duration: "0" },
    { duration: "61" },
    { start_time: 0 },
    { start_time: "1e2" },
  ])("不正な映像情報を拒否する %#", (v) =>
    expect(() => readProbe(probe(v), 1)).toThrow(),
  );
  it.each([
    { codec_name: "mp3" },
    { channels: 3 },
    { channel_layout: "mono" },
    { time_base: "1/0" },
    { start_time: "bad" },
  ])("不正な音声情報を拒否する %#", (a) =>
    expect(() => readProbe(probe({}, a), 1)).toThrow(),
  );
});
