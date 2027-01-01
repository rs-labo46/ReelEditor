// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import axiosApi from "../src/api/axios";
import {
  addClip,
  MAX_BYTES,
  moveClip,
  removeClip,
  removeLocalSource,
  setCrop,
  splitClip,
  trimClip,
} from "../src/editor/edit";
import type { MediaInfo } from "../src/editor/types";
import useLocalEdit from "../src/hooks/useLocalEdit";
import { probeLocalFile } from "../src/media/probe";
import useStore from "../src/store";
import { useEditStore } from "../src/store/edit";

vi.mock("../src/media/probe", () => ({ probeLocalFile: vi.fn() }));

const info: MediaInfo = {
  durationUs: 4_000_000,
  width: 720,
  height: 1280,
  rotation: 0,
  hasAudio: true,
  sizeBytes: 5,
  fpsNum: 30,
  fpsDen: 1,
  videoOriginUs: 0,
  audioOffsetUs: 0,
  audioLayout: "stereo",
  videoCodec: "h264",
  audioCodec: "aac",
  sampleAspectRatio: { num: 1, den: 1 },
};

const fetchMock = vi.fn();
const createURL = vi.fn();
const revokeURL = vi.fn();
const probe = vi.mocked(probeLocalFile);

function video(name = "a.mp4"): File {
  return new File(["video"], name, { type: "video/mp4" });
}

beforeEach(() => {
  useStore.getState().setUser(null);
  useEditStore.getState().resetEdit();
  fetchMock.mockReset().mockRejectedValue(new Error("unexpected fetch"));
  createURL
    .mockReset()
    .mockImplementation(() => `blob:${createURL.mock.calls.length}`);
  revokeURL.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: createURL,
      revokeObjectURL: revokeURL,
    }),
  );
  vi.spyOn(axiosApi, "request").mockRejectedValue(new Error("unexpected API"));
  vi.spyOn(XMLHttpRequest.prototype, "open").mockImplementation(() => {
    throw new Error("unexpected XMLHttpRequest");
  });
  probe
    .mockReset()
    .mockImplementation(async (file) => ({ ...info, sizeBytes: file.size }));
});

afterEach(() => {
  cleanup();
  useStore.getState().setUser(null);
  useEditStore.getState().resetEdit();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function expectNoNetwork(): void {
  expect(fetchMock).not.toHaveBeenCalled();
  expect(axiosApi.request).not.toHaveBeenCalled();
  expect(XMLHttpRequest.prototype.open).not.toHaveBeenCalled();
}

it("ゲストは動画の追加・切り出し・分割・位置調整・並べ替え・削除を端末内で行う", async () => {
  const { result } = renderHook(useLocalEdit);
  const file = video();
  act(() => result.current.addFiles([file]));
  // addFilesの公開関数はvoidを返すため、状態の反映を待つ。
  await waitFor(() => {
    expect(result.current.busy).toBe(false);
    expect(result.current.edit.sources).toHaveLength(1);
  });
  expect(result.current.edit.sources[0].file).toBe(file);
  expect(result.current.error).toBe("");
  const source = result.current.edit.sources[0];
  act(() => result.current.apply((s) => addClip(s, source.localId, "c1")));
  act(() => result.current.apply((s) => trimClip(s, "c1", 500_000, 3_500_000)));
  expect(result.current.edit.clips[0]).toMatchObject({
    startUs: 500_000,
    endUs: 3_500_000,
  });
  act(() => result.current.apply((s) => splitClip(s, "c1", 2_000_000, "c2")));
  expect(
    result.current.edit.clips.map(({ startUs, endUs }) => [startUs, endUs]),
  ).toEqual([
    [500_000, 2_000_000],
    [2_000_000, 3_500_000],
  ]);
  act(() => result.current.apply((s) => setCrop(s, "c2", 2500, 7500)));
  expect(result.current.edit.clips[1]).toMatchObject({
    cropX: 2500,
    cropY: 7500,
  });
  act(() => result.current.apply((s) => moveClip(s, "c2", 0)));
  expect(result.current.edit.clips.map((c) => c.id)).toEqual(["c2", "c1"]);
  act(() => result.current.apply((s) => removeClip(s, "c1")));
  expect(result.current.edit.clips.map((c) => c.id)).toEqual(["c2"]);
  expect(result.current.edit.savedRevision).toBeNull();
  expect(useStore.getState().user).toBeNull();
  act(() => result.current.apply((s) => removeLocalSource(s, source.localId)));
  expect(result.current.edit.sources).toHaveLength(0);
  expect(result.current.edit.clips).toHaveLength(0);
  expect(revokeURL).toHaveBeenCalledWith(source.url);
  expectNoNetwork();
});

it("空ファイル・容量超過・4本目を検査前に拒否する", async () => {
  const { result } = renderHook(useLocalEdit);
  const tooLarge = new File([new Uint8Array(MAX_BYTES + 1)], "large.mp4");
  act(() =>
    result.current.addFiles([
      new File([], "empty.mp4"),
      tooLarge,
      video("1.mp4"),
      video("2.mp4"),
      video("3.mp4"),
      video("4.mp4"),
    ]),
  );
  await waitFor(() => {
    expect(result.current.busy).toBe(false);
    expect(result.current.edit.sources).toHaveLength(3);
    expect(result.current.error).toContain("4.mp4：最大3本です");
  });
  expect(result.current.error).toContain("empty.mp4");
  expect(result.current.error).toContain("large.mp4");
  expect(probe).toHaveBeenCalledTimes(3);
  expect(createURL).toHaveBeenCalledTimes(3);
  expectNoNetwork();
});

it("動画検査の失敗時に素材やURLを作成しない", async () => {
  probe.mockRejectedValueOnce(new Error("動画形式が不正です"));
  const { result } = renderHook(useLocalEdit);
  act(() => result.current.addFiles([video()]));
  await waitFor(() =>
    expect(result.current.error).toContain("動画形式が不正です"),
  );
  expect(result.current.busy).toBe(false);
  expect(result.current.edit.sources).toHaveLength(0);
  expect(createURL).not.toHaveBeenCalled();
  expectNoNetwork();
});

it("動画検査を中断すると遅れて検査が成功しても素材を追加しない", async () => {
  let finish: (value: MediaInfo) => void = () => {};
  probe.mockImplementationOnce(
    () =>
      new Promise<MediaInfo>((resolve) => {
        finish = resolve;
      }),
  );
  const { result } = renderHook(useLocalEdit);
  act(() => result.current.addFiles([video()]));
  expect(result.current.busy).toBe(true);
  act(() => result.current.cancel());
  expect(probe.mock.calls[0][1].aborted).toBe(true);
  await act(async () => {
    finish(info);
  });
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.edit.sources).toHaveLength(0);
  expect(createURL).not.toHaveBeenCalled();
  expectNoNetwork();
});

it("ゲストからログインすると編集を保持し、ログアウトでは解放する", async () => {
  const { result } = renderHook(useLocalEdit);
  act(() => result.current.addFiles([video()]));
  await waitFor(() => expect(result.current.edit.sources).toHaveLength(1));
  const source = result.current.edit.sources[0];
  act(() => result.current.apply((s) => addClip(s, source.localId, "c1")));
  const edit = result.current.edit;
  // 認証APIそのものではなく、認証成功後のStore更新を検証する。
  act(() =>
    useStore
      .getState()
      .setUser({ id: "1", name: "test", email: "test@example.com" }),
  );
  expect(result.current.edit).toBe(edit);
  expect(revokeURL).not.toHaveBeenCalled();
  act(() => useStore.getState().setUser(null));
  expect(result.current.edit.sources).toHaveLength(0);
  expect(result.current.edit.clips).toHaveLength(0);
  expect(revokeURL).toHaveBeenCalledWith(source.url);
  expectNoNetwork();
});

it("編集処理の例外では編集状態を変更しない", () => {
  const { result } = renderHook(useLocalEdit);
  const original = result.current.edit;
  act(() => result.current.apply(() => { throw new Error("編集拒否"); }));
  expect(result.current.error).toBe("編集拒否");
  expect(result.current.edit).toBe(original);
  act(() => result.current.apply(() => { throw "unexpected"; }));
  expect(result.current.error).toBe("編集に失敗しました");
  expect(result.current.edit).toBe(original);
  expectNoNetwork();
});
it("1本の検査失敗で他の正常な動画まで破棄しない", async () => {
  const { result } = renderHook(useLocalEdit);
  probe.mockRejectedValueOnce(new Error("形式不正"));
  act(() => result.current.addFiles([video("bad.mp4"), video("good.mp4")]));
  await waitFor(() => {
    expect(result.current.busy).toBe(false);
    expect(result.current.edit.sources).toHaveLength(1);
    expect(result.current.error).toContain("bad.mp4：形式不正");
  });
  expect(result.current.edit.sources[0].file.name).toBe("good.mp4");
  expect(createURL).toHaveBeenCalledOnce();
  expectNoNetwork();
});

it("動画検査中の追加と編集を拒否し、検査完了後にだけ反映する", async () => {
  let finish: (value: MediaInfo) => void = () => {};
  probe.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const { result } = renderHook(useLocalEdit);
  const first = video("first.mp4");
  act(() => result.current.addFiles([first]));
  expect(result.current.busy).toBe(true);
  const edit = vi.fn((state: ReturnType<typeof useEditStore.getState>["edit"]) => state);
  act(() => { result.current.addFiles([video("second.mp4")]); result.current.apply(edit); });
  expect(probe).toHaveBeenCalledOnce();
  expect(edit).not.toHaveBeenCalled();
  await act(async () => { finish({ ...info, sizeBytes: first.size }); });
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.edit.sources.map(s => s.file.name)).toEqual(["first.mp4"]);
  expectNoNetwork();
});

it("検査がError以外で失敗しても安全なメッセージで表示する", async () => {
  probe.mockRejectedValueOnce(null);
  const { result } = renderHook(useLocalEdit);
  act(() => result.current.addFiles([video("bad.mp4")]));
  await waitFor(() => expect(result.current.error).toBe("bad.mp4：検査失敗"));
  expect(result.current.edit.sources).toHaveLength(0);
  expect(result.current.busy).toBe(false);
  expectNoNetwork();
});

it("素材追加時にIDが衝突した場合は新しいURLだけ解放する", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  vi.spyOn(crypto, "randomUUID").mockReturnValue(id);
  const { result } = renderHook(useLocalEdit);
  act(() => result.current.addFiles([video("first.mp4"), video("duplicate.mp4")]));
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.edit.sources.map(s => s.file.name)).toEqual(["first.mp4"]);
  expect(result.current.error).toContain("duplicate.mp4");
  expect(revokeURL).toHaveBeenCalledWith("blob:2");
  expect(revokeURL).not.toHaveBeenCalledWith("blob:1");
  expectNoNetwork();
});

it("動画検査がError以外で拒否された場合も理由を表示して通信しない", async () => {
  probe.mockRejectedValueOnce("decoder rejected");
  const { result } = renderHook(useLocalEdit);
  act(() => result.current.addFiles([video("broken.mp4")]));
  await waitFor(() => expect(result.current.error).toContain("broken.mp4：検査失敗"));
  expect(result.current.busy).toBe(false); expect(result.current.edit.sources).toHaveLength(0);
  expect(createURL).not.toHaveBeenCalled(); expectNoNetwork();
});

it("動画検査中に編集画面を離れたら遅れて届いた検査結果を追加しない", async () => {
  let finish: (value: MediaInfo) => void = () => {};
  probe.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const { result, unmount } = renderHook(useLocalEdit);
  act(() => result.current.addFiles([video()]));
  await waitFor(() => expect(probe).toHaveBeenCalledOnce());
  const signal = probe.mock.calls[0][1];
  unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => { finish(info); });
  expect(createURL).not.toHaveBeenCalled();
  expect(useEditStore.getState().edit.sources).toHaveLength(0);
  expectNoNetwork();
});


it.each([new Error("編集状態を取得できません"), "unexpected"])("動画検査の外側で予期しない状態取得エラーが起きても読み込み中のままにしない: %#", async cause => {
  const { result } = renderHook(useLocalEdit);
  vi.spyOn(useEditStore, "getState").mockImplementationOnce(() => { throw cause; });
  act(() => result.current.addFiles([video()]));
  await waitFor(() => expect(result.current.error).toBe(cause instanceof Error ? cause.message : "処理に失敗しました"));
  expect(result.current.busy).toBe(false);
  expect(probe).not.toHaveBeenCalled();
  expect(result.current.edit.sources).toHaveLength(0);
  expectNoNetwork();
  // エラー後もロックが残らず、再選択できる。
  act(() => result.current.addFiles([video()]));
  await waitFor(() => expect(result.current.edit.sources).toHaveLength(1));
  expect(result.current.busy).toBe(false);
  expect(result.current.error).toBe("");
  expectNoNetwork();
});
