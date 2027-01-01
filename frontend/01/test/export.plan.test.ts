import { describe, expect, it } from "vitest";
import { createPlan, planScenes, renderArgs } from "../src/export/plan";
import type { EditState, MediaInfo } from "../src/editor/types";

//実際の動画デコードを行わず、書き出し計画だけを検証する
const info: MediaInfo = {
  durationUs: 10_000_000,
  width: 720,
  height: 1280,
  rotation: 0,
  hasAudio: false,
  sizeBytes: 4,
  fpsNum: 30,
  fpsDen: 1,
  videoOriginUs: 0,
  audioOffsetUs: null,
  audioLayout: "",
  videoCodec: "h264",
  audioCodec: null,
  sampleAspectRatio: { num: 1, den: 1 },
};

//10秒の元動画から5秒を使用する編集状態を作る
function edit(): EditState {
  return {
    sources: [
      {
        localId: "source-1",
        file: new File(["1234"], "a.mp4", { type: "video/mp4" }),
        url: "blob:test",
        info: { ...info, sampleAspectRatio: { ...info.sampleAspectRatio } },
      },
    ],
    clips: [
      {
        id: "clip-1",
        sourceId: "source-1",
        startUs: 0,
        endUs: 5_000_000,
        cropX: 5000,
        cropY: 5000,
      },
    ],
    revision: 1,
    savedRevision: 1,
  };
}

//FFmpegの指定値を、オプション名の直後から取得する
function option(args: string[], key: string): string | undefined {
  const i = args.indexOf(key);
  return i < 0 ? undefined : args[i + 1];
}

describe("MP4生成計画", () => {
  it("5秒の場面を150フレームの計画に変換する", () => {
    const p = createPlan(edit());
    expect(p.frameCount).toBe(150);
    expect(p.totalUs).toBe(5_000_000);
    expect(p.sources).toHaveLength(1);
    expect(p.audioPlan.enabled).toBe(false);
    expect(p.audioPlan.sampleCount).toBe(240_000);
  });

  it("最大15秒を超える場面を拒否する", () => {
    const state = edit();
    state.clips[0].endUs = 10_000_000;
    state.clips.push({ ...state.clips[0], id: "clip-2" });
    expect(() => createPlan(state)).toThrow();
    expect(() => planScenes(state.clips)).toThrow();
  });

  it("FFmpegの出力は720x1280・H264・30fps・faststartになる", () => {
    const args = renderArgs(createPlan(edit()));
    expect(option(args, "-c:v")).toBe("libx264");
    expect(option(args, "-preset")).toBe("veryfast");
    expect(option(args, "-crf")).toBe("23");
    expect(option(args, "-pix_fmt")).toBe("yuv420p");
    expect(option(args, "-r")).toBe("30");
    expect(option(args, "-movflags")).toBe("+faststart");
    expect(option(args, "-map_metadata")).toBe("-1");
    expect(option(args, "-map_chapters")).toBe("-1");
    expect(option(args, "-protocol_whitelist")).toBe("file");
    expect(option(args, "-enable_drefs")).toBe("0");
    expect(option(args, "-filter_complex")).toContain("crop=720:1280");
    expect(args.at(-1)).toBe("output.mp4");
    //音声なしの元動画では音声出力を追加しない
    expect(args).not.toContain("[aout]");
    expect(args).not.toContain("-c:a");
  });

  it("場面が0件または4件なら計画を作成しない", () => {
    expect(() => planScenes([])).toThrow("場面数が範囲外である");
    const clip = { ...edit().clips[0], endUs: 1_000_000 };
    const clips = Array.from({ length: 4 }, (_, i) => ({
      ...clip,
      id: `clip-${i}`,
    }));
    expect(() => planScenes(clips)).toThrow("場面数が範囲外である");
  });

  it("完成動画の1秒と15秒を許可し、1秒未満を拒否する", () => {
    const state = edit();
    state.clips[0].endUs = 1_000_000;
    expect(createPlan(state).frameCount).toBe(30);
    state.clips[0].endUs = 999_999;
    expect(() => createPlan(state)).toThrow();
    expect(() => planScenes(state.clips)).toThrow();
    const clip = { ...state.clips[0], endUs: 5_000_000 };
    state.clips = [clip, { ...clip, id: "clip-2" }, { ...clip, id: "clip-3" }];
    const p = createPlan(state);
    expect(p.totalUs).toBe(15_000_000);
    expect(p.frameCount).toBe(450);
    expect(p.audioPlan.sampleCount).toBe(720_000);
  });

  it("端数を含む場面でも映像と音声の境界を連続させる", () => {
    const state = edit();
    state.clips[0].endUs = 1_010_001;
    state.clips.push({
      ...state.clips[0],
      id: "clip-2",
      startUs: 2_000_000,
      endUs: 4_000_000,
    });
    const p = createPlan(state);
    const [first, second] = p.scenes;
    expect(first.firstFrame).toBe(0);
    expect(first.endFrame).toBe(31);
    expect(first.endSample).toBe(48_480);
    expect(second.offsetUs).toBe(1_010_001);
    expect(second.firstFrame).toBe(first.endFrame);
    expect(second.firstSample).toBe(first.endSample);
    expect(second.endSample).toBe(144_480);
    expect(p.frameCount).toBe(91);
    //最終音声の長さは映像のフレーム数に合わせる
    expect(p.audioPlan.sampleCount).toBe(145_600);
  });

  it("負数・小数・逆転した時刻・範囲外の時刻を拒否する", () => {
    const clip = edit().clips[0];
    const invalid = [
      { ...clip, startUs: -1 },
      { ...clip, startUs: 0.5 },
      { ...clip, startUs: Number.NaN },
      { ...clip, endUs: clip.startUs },
      { ...clip, startUs: 6_000_000 },
      { ...clip, endUs: 60_000_001 },
    ];
    for (const c of invalid)
      expect(() => planScenes([c])).toThrow("場面の時刻が不正である");
  });

  it("元動画が存在しない場面や元動画の範囲を超える場面を拒否する", () => {
    const state = edit();
    state.clips[0].sourceId = "missing";
    expect(() => createPlan(state)).toThrow();
    state.clips[0].sourceId = "source-1";
    state.clips[0].endUs = 10_000_001;
    expect(() => createPlan(state)).toThrow();
  });

  it("未使用素材を除外し、書き出し開始時の編集情報をコピーする", () => {
    const state = edit();
    state.sources.push({ ...state.sources[0], localId: "unused" });
    const p = createPlan(state);
    expect(p.sources.map((s) => s.id)).toEqual(["source-1"]);
    state.clips[0].cropX = 0;
    state.sources[0].info.sampleAspectRatio.num = 2;
    state.revision = 2;
    expect(p.scenes[0].clip.cropX).toBe(5000);
    expect(p.sources[0].info.sampleAspectRatio.num).toBe(1);
    expect(p.revision).toBe(1);
  });

  it("音声付きと音声なしの場面を連結し、無音区間を補う引数を生成する", () => {
    const state = edit();
    state.sources.push({
      ...state.sources[0],
      localId: "source-2",
      info: {
        ...info,
        hasAudio: true,
        audioCodec: "aac",
        audioLayout: "stereo",
        audioOffsetUs: 0,
      },
    });
    state.clips.push({ ...state.clips[0], id: "clip-2", sourceId: "source-2" });
    const p = createPlan(state);
    expect(p.audioPlan).toEqual({
      enabled: true,
      sampleRate: 48000,
      sampleCount: 480_000,
    });
    const args = renderArgs(p);
    const graph = option(args, "-filter_complex");
    expect(graph).toContain("anullsrc=r=48000:cl=stereo");
    expect(graph).toContain("[1:a:0]");
    expect(graph).toContain("[v0][v1]concat=n=2:v=1:a=0");
    expect(graph).toContain("[a0][a1]concat=n=2:v=0:a=1");
    expect(graph).toContain("apad=whole_len=480000");
    expect(option(args, "-c:a")).toBe("aac");
    expect(option(args, "-ar")).toBe("48000");
    expect(args).toContain("[aout]");
  });
});

it("参照する素材が失われた計画ではFFmpeg引数を作らない", () => {
  const p = createPlan(edit());
  expect(() => renderArgs({ ...p, sources: [] })).toThrow("場面の元動画が見つかりません");
});
it("極端な画素比で必要な拡大が8192を超える場合は拒否する", () => {
  const state = edit();
  state.sources[0].info = { ...info, width: 1920, height: 1080, sampleAspectRatio: { num: 8, den: 1 } };
  expect(() => renderArgs(createPlan(state))).toThrow("この画素比では書き出せません");
});
it("未対応音声配置の書き出しを拒否する", () => {
  const state = edit();
  state.sources[0].info = { ...info, hasAudio: true, audioCodec: "aac", audioLayout: "5.1", audioOffsetUs: 0 };
  expect(() => renderArgs(createPlan(state))).toThrow("この音声配置には対応していません");
});
it("モノラルをステレオに統一し、場面の範囲外の音声は無音にする", () => {
  const state = edit();
  state.sources[0].info = { ...info, hasAudio: true, audioCodec: "aac", audioLayout: "mono", audioOffsetUs: 100_000 };
  state.sources.push({ ...state.sources[0], localId: "second", info: { ...info, hasAudio: true, audioCodec: "aac", audioLayout: "stereo", audioOffsetUs: 8_000_000 } });
  state.clips.push({ ...state.clips[0], id: "second-clip", sourceId: "second" });
  const graph = option(renderArgs(createPlan(state)), "-filter_complex");
  expect(graph).toContain("pan=stereo|c0=c0|c1=c0"); expect(graph).toContain("adelay=4800S:all=1");
  expect(graph).not.toContain("[1:a:0]"); expect(graph).toContain("anullsrc=r=48000:cl=stereo");
});

it("1フレーム未満の場面に映像フレームが割り当たらない場合は後続映像を保持する", () => {
  const state = edit();
  state.clips[0].startUs = 0; state.clips[0].endUs = 1_000_001;
  state.clips.push({ ...state.clips[0], id: "tiny", startUs: 2_000_000, endUs: 2_000_001 });
  const p = createPlan(state);
  expect(p.scenes[1].firstFrame).toBe(p.scenes[1].endFrame);
  const graph = option(renderArgs(p), "-filter_complex");
  expect(graph).toContain("[v0]"); expect(graph).not.toContain("[v1]");
  expect(p.frameCount).toBe(31);
});


it("末尾の場面が欠損した編集データをFFmpegへ渡さない", () => {
  const state = edit();
  // 疎配列はmap/some/reduceで欠損要素が無視されるため、最終場面の存在も確認する。
  state.clips.length = 2;
  expect(() => createPlan(state)).toThrow("場面を追加してください");
});
