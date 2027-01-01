// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkSaveSession, updateProjectVersion, useSaveEdit } from "../src/hooks/useSaveEdit";
import { sessionEpoch } from "../src/auth/session";
import { getConfig } from "../src/api/authClient";
import { create } from "../src/api/projectClient";
import { detail, deleteSource, saveAPI } from "../src/api/saveClient";
import { loadEdit, saveEdit, sourceID } from "../src/media/save";
import { ApiError } from "../src/api/errors";
import * as errors from "../src/hooks/useErrors";
import { lastProject, rememberProject } from "../src/hooks/lastProject";
import useStore from "../src/store";
import { useEditStore } from "../src/store/edit";
import type { EditState, MediaInfo } from "../src/editor/types";
import type { Detail, Source } from "../src/types/save";
vi.mock("../src/api/authClient", () => ({ getConfig: vi.fn() }));
vi.mock("../src/api/projectClient", () => ({ create: vi.fn() }));
vi.mock("../src/api/saveClient", () => ({ detail: vi.fn(), deleteSource: vi.fn(), saveAPI: {} }));
vi.mock("../src/media/save", () => ({ loadEdit: vi.fn(), saveEdit: vi.fn(), sourceID: vi.fn() }));
const project = { id: "1", name: "demo", version: "3", source_count: 0, clip_count: 0 };
const d: Detail = { project, clips: [], sources: [] };
const config = { stage: 4, min_password: 8, storage_origin: "https://storage.example.test", saves: true, reads: true };
const empty: EditState = { sources: [], clips: [], revision: 0, savedRevision: 0 };
const user = { id: "1", name: "demo", email: "demo@example.com" };
const info: MediaInfo = { durationUs: 2_000_000, width: 720, height: 1280, rotation: 0, hasAudio: false, sizeBytes: 4, fpsNum: 30, fpsDen: 1, videoOriginUs: 0, audioOffsetUs: null, audioLayout: "", videoCodec: "h264", audioCodec: null, sampleAspectRatio: { num: 1, den: 1 } };
const source: Source = { id: "2", original_name: "a.mp4", state: "ready", size_bytes: 4, duration_us: 2_000_000, width: 720, height: 1280, rotation: 0, fps_num: 30, fps_den: 1, sar_num: 1, sar_den: 1, video_origin_us: 0, audio_offset_us: null, audio_layout: "", has_audio: false, sha256: "0".repeat(64), failure_code: null, delete_pending: false, upload_expires_at: null };
const clients: QueryClient[] = [];
const revoke = vi.fn();
function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter><QueryClientProvider client={client}>{children}</QueryClientProvider></MemoryRouter>;
  return { client, ...renderHook(useSaveEdit, { wrapper }) };
}
beforeEach(() => {
  vi.resetAllMocks(); sessionStorage.clear();
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { revokeObjectURL: revoke }));
  useStore.getState().setUser(user); useEditStore.getState().replaceEdit(empty);
  vi.mocked(getConfig).mockResolvedValue(config); vi.mocked(detail).mockResolvedValue(d); vi.mocked(loadEdit).mockResolvedValue(empty);
  vi.mocked(saveEdit).mockResolvedValue({ project: { ...project, version: "4" }, clips: [] }); vi.mocked(deleteSource).mockResolvedValue("5");
});
afterEach(() => { cleanup(); useStore.getState().setUser(null); useEditStore.getState().resetEdit(); for (const c of clients) c.clear(); clients.length = 0; sessionStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it("未認証またはプロジェクト未選択では保存APIを呼び出さない", async () => {
  useStore.getState().setUser(null); const { result } = setup();
  await act(async () => { await result.current.open("1"); await result.current.save(); });
  expect(getConfig).not.toHaveBeenCalled(); expect(detail).not.toHaveBeenCalled(); expect(result.current.active).toBeNull();
});
it("読み込み成功後だけ編集を置換し最後のプロジェクトを記録する", async () => {
  const { result } = setup(); const loaded = { ...empty, revision: 2, savedRevision: 2 }; vi.mocked(loadEdit).mockResolvedValue(loaded);
  await act(async () => { await result.current.open("1"); });
  expect(result.current.active).toEqual({ id: "1", name: "demo", version: "3", owner: "1" });
  expect(useEditStore.getState().edit).toBe(loaded); expect(lastProject("1")).toBe("1"); expect(result.current.note).toBe("保存済みの編集を開きました");
  expect(loadEdit).toHaveBeenCalledWith(saveAPI, d, config.storage_origin, expect.any(AbortSignal)); expect(result.current.busy).toBe(false);
});
it.each([{ reads: false }, { storage_origin: "" }])("再編集が無効なら通信を進めない %#", async patch => {
  vi.mocked(getConfig).mockResolvedValue({ ...config, ...patch }); const { result } = setup();
  await act(async () => { await result.current.open("1"); }); expect(detail).not.toHaveBeenCalled(); expect(result.current.error).toContain("再編集機能"); expect(result.current.active).toBeNull();
});
it("404のプロジェクトを再度自動で開かない", async () => {
  rememberProject("1", "1"); vi.mocked(detail).mockRejectedValue(new ApiError({ kind: "HTTP_ERROR", status: 404, code: "NOT_FOUND" }, "見つかりません"));
  const { result } = setup(); await act(async () => { await result.current.open("1"); });
  expect(lastProject("1")).toBeNull(); expect(result.current.error).toBe("見つかりません"); expect(loadEdit).not.toHaveBeenCalled();
});
it("読み込み中に利用者が変わったら結果を破棄して動画URLを解放する", async () => {
  const { result } = setup(); let finish: (value: EditState) => void = () => {};
  vi.mocked(loadEdit).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  let pending = Promise.resolve(); act(() => { pending = result.current.open("1"); }); await waitFor(() => expect(loadEdit).toHaveBeenCalledOnce());
  await act(async () => { await result.current.open("2"); }); expect(detail).toHaveBeenCalledOnce();
  act(() => useStore.getState().setUser({ ...user, id: "2" }));
  const loaded = { ...empty, sources: [{ localId: "db:2", file: new File(["1234"], "a.mp4"), url: "blob:old", info }] };
  await act(async () => { finish(loaded); await pending; });
  expect(vi.mocked(loadEdit).mock.calls[0][3].aborted).toBe(true); expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:old");
  expect(result.current.active).toBeNull(); expect(useEditStore.getState().edit.sources).toHaveLength(0); expect(lastProject("1")).toBeNull();
});
it("別操作で版番号が変わったプロジェクトの保存を拒否する", async () => {
  const { result } = setup(); await act(async () => { await result.current.open("1"); });
  vi.mocked(detail).mockResolvedValue({ ...d, project: { ...project, version: "9" } });
  await act(async () => { await result.current.save(); }); expect(saveEdit).not.toHaveBeenCalled(); expect(result.current.error).toContain("開き直してください"); expect(result.current.active?.version).toBe("3");
});
it.each([{ saves: false }, { storage_origin: "" }])("保存が無効なら編集更新を行わない %#", async patch => {
  const { result } = setup(); await act(async () => { await result.current.open("1"); });
  vi.mocked(getConfig).mockResolvedValue({ ...config, ...patch }); await act(async () => { await result.current.save(); });
  expect(saveEdit).not.toHaveBeenCalled(); expect(result.current.error).toContain("保存機能");
});
it("保存結果の版番号で不要素材だけを削除しキャッシュを更新する", async () => {
  const { result, client } = setup(); await act(async () => { await result.current.open("1"); });
  const next: EditState = { ...empty, sources: [{ localId: "db:2", file: new File(["1234"], "a.mp4"), url: "blob:keep", info }], revision: 1 };
  act(() => useEditStore.getState().replaceEdit(next)); vi.mocked(sourceID).mockReturnValue("2");
  vi.mocked(detail).mockResolvedValue({ ...d, sources: [source, { ...source, id: "3" }, { ...source, id: "4", delete_pending: true }] });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  await act(async () => { await result.current.save(); });
  expect(deleteSource).toHaveBeenCalledExactlyOnceWith("1", "3", "4", expect.any(AbortSignal)); expect(result.current.active?.version).toBe("5");
  expect(useEditStore.getState().edit.savedRevision).toBe(1); expect(invalidate).toHaveBeenCalledWith({ queryKey: ["projects", "1"] }); expect(invalidate).toHaveBeenCalledWith({ queryKey: ["project", "1"] }); expect(result.current.note).toBe("編集内容を保存しました");
});
it("保存中に中断した場合は成功扱いにせず、後から再操作できる", async () => {
  const { result } = setup(); await act(async () => { await result.current.open("1"); });
  act(() => useEditStore.getState().replaceEdit({ ...empty, revision: 1 }));
  let finish: (value: Awaited<ReturnType<typeof saveEdit>>) => void = () => {};
  vi.mocked(saveEdit).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  let pending = Promise.resolve(); act(() => { pending = result.current.save(); }); await waitFor(() => expect(saveEdit).toHaveBeenCalledOnce());
  await act(async () => { await result.current.save(); }); expect(saveEdit).toHaveBeenCalledOnce(); act(() => result.current.cancel());
  await act(async () => { finish({ project: { ...project, version: "4" }, clips: [] }); await pending; });
  expect(vi.mocked(saveEdit).mock.calls[0][5].aborted).toBe(true); expect(useEditStore.getState().edit.savedRevision).toBe(0); expect(deleteSource).not.toHaveBeenCalled(); expect(result.current.busy).toBe(false);
  await act(async () => { await result.current.save(); }); expect(saveEdit).toHaveBeenCalledTimes(2); expect(useEditStore.getState().edit.savedRevision).toBe(1);
});
it("保存開始後に編集が進んだ場合は新しい編集番号を未保存として残す", async () => {
  const { result } = setup(); await act(async () => { await result.current.open("1"); }); act(() => useEditStore.getState().replaceEdit({ ...empty, revision: 1 }));
  vi.mocked(saveEdit).mockImplementationOnce(async () => { useEditStore.getState().replaceEdit({ ...empty, revision: 2 }); return { project: { ...project, version: "4" }, clips: [] }; });
  await act(async () => { await result.current.save(); }); expect(useEditStore.getState().edit).toMatchObject({ revision: 2, savedRevision: 1 });
});

it("読み込み中の通常のAPIエラーは最後のプロジェクト記憶を消さない", async () => {
  rememberProject("1", "1"); vi.mocked(detail).mockRejectedValueOnce(new Error("通信切断"));
  const { result } = setup(); await act(async () => { await result.current.open("1"); });
  expect(lastProject("1")).toBe("1"); expect(result.current.error).toBe("通信切断"); expect(result.current.active).toBeNull(); expect(result.current.busy).toBe(false);
});
it("保存APIが失敗した場合は保存済み番号を進めない", async () => {
  const { result } = setup(); await act(async () => { await result.current.open("1"); });
  act(() => useEditStore.getState().replaceEdit({ ...empty, revision: 1 }));
  vi.mocked(saveEdit).mockRejectedValueOnce(new Error("保存失敗"));
  await act(async () => { await result.current.save(); });
  expect(result.current.error).toBe("保存失敗"); expect(result.current.active?.version).toBe("3"); expect(useEditStore.getState().edit.savedRevision).toBe(0); expect(result.current.busy).toBe(false);
});
it("不要素材の削除失敗を成功扱いにせず編集を保持する", async () => {
  const { result } = setup(); await act(async () => { await result.current.open("1"); });
  act(() => useEditStore.getState().replaceEdit({ ...empty, revision: 1 }));
  vi.mocked(detail).mockResolvedValue({ ...d, sources: [source] });
  vi.mocked(deleteSource).mockRejectedValueOnce(new Error("削除失敗"));
  await act(async () => { await result.current.save(); });
  expect(result.current.error).toBe("削除失敗"); expect(useEditStore.getState().edit).toMatchObject({ revision: 1, savedRevision: 0 }); expect(result.current.active?.version).toBe("4");
});
it("不要素材削除の途中で中断した場合は保存済み番号を進めない", async () => {
  const { result } = setup(); await act(async () => { await result.current.open("1"); });
  act(() => useEditStore.getState().replaceEdit({ ...empty, revision: 1 }));
  vi.mocked(detail).mockResolvedValue({ ...d, sources: [source] });
  let finish: (version: string) => void = () => {};
  vi.mocked(deleteSource).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  let pending = Promise.resolve(); act(() => { pending = result.current.save(); });
  await waitFor(() => expect(deleteSource).toHaveBeenCalledOnce());
  act(() => result.current.cancel()); await act(async () => { finish("5"); await pending; });
  expect(vi.mocked(deleteSource).mock.calls[0][3]?.aborted).toBe(true); expect(useEditStore.getState().edit.savedRevision).toBe(0); expect(result.current.busy).toBe(false);
});

it("同じ利用者のプロフィール更新では開いたプロジェクトを維持する", async () => {
  const { result } = setup();
  await act(async () => { await result.current.open("1"); });
  act(() => useStore.getState().setUser({ ...user, name: "更新後の名前" }));
  expect(result.current.active).toEqual({ id: "1", name: "demo", version: "3", owner: "1" });
  expect(result.current.note).toBe("保存済みの編集を開きました");
  expect(loadEdit).toHaveBeenCalledOnce();
});

it("プロジェクト復元中の再操作で別の読み込みを開始しない", async () => {
  const { result } = setup();
  let finish: (value: EditState) => void = () => {};
  vi.mocked(loadEdit).mockReturnValueOnce(new Promise<EditState>(resolve => { finish = resolve; }));
  let opening: Promise<void> = Promise.resolve();
  act(() => { opening = result.current.open("1"); });
  await waitFor(() => expect(loadEdit).toHaveBeenCalledOnce());
  await act(async () => { await result.current.open("2"); await result.current.save(); });
  expect(detail).toHaveBeenCalledExactlyOnceWith("1"); expect(saveEdit).not.toHaveBeenCalled();
  await act(async () => { finish(empty); await opening; });
  expect(result.current.active?.id).toBe("1"); expect(result.current.busy).toBe(false);
});

// 初回保存では元動画と編集を置換せず、作成したプロジェクトに直接保存する。
const initialProject = { ...project, version: "1" };
function draft(): EditState {
  return {
    sources: [{ localId: "local:1", file: new File(["1234"], "a.mp4"), url: "blob:draft", info }],
    clips: [
      { id: "b", sourceId: "local:1", startUs: 1_000_000, endUs: 2_000_000, cropX: 2000, cropY: 8000 },
      { id: "a", sourceId: "local:1", startUs: 0, endUs: 1_000_000, cropX: 5000, cropY: 5000 },
    ],
    revision: 5,
    savedRevision: null,
  };
}
function initialSave() {
  const before = draft();
  useEditStore.getState().replaceEdit(before);
  vi.mocked(create).mockResolvedValue(initialProject);
  vi.mocked(detail).mockResolvedValue({ ...d, project: initialProject });
  vi.mocked(saveEdit).mockResolvedValue({ project: { ...initialProject, version: "2" }, clips: [] });
  return { before, ...setup() };
}
it("初回保存はopenを呼ばずFile・URL・分割・並び順・位置を保持して保存する", async () => {
  const { before, result } = initialSave();
  await act(async () => { await result.current.save(" demo "); });
  expect(create).toHaveBeenCalledExactlyOnceWith("demo", expect.any(String));
  expect(loadEdit).not.toHaveBeenCalled();
  expect(saveEdit).toHaveBeenCalledExactlyOnceWith(saveAPI, before, { ...d, project: initialProject }, config.storage_origin, expect.any(Map), expect.any(AbortSignal), expect.any(Function));
  expect(useEditStore.getState().edit.sources).toBe(before.sources);
  expect(useEditStore.getState().edit.clips).toBe(before.clips);
  expect(useEditStore.getState().edit.savedRevision).toBe(5);
  expect(revoke).not.toHaveBeenCalled();
  expect(result.current.active).toEqual({ id: "1", name: "demo", version: "2", owner: "1" });
  expect(lastProject("1")).toBe("1");
});
it("作成の応答が失われた場合は同じキーで再試行し、編集を保持する", async () => {
  const { before, result } = initialSave();
  vi.mocked(create).mockRejectedValueOnce(new Error("作成応答の消失"));
  await act(async () => { await result.current.save("demo"); });
  expect(result.current.error).toBe("作成応答の消失");
  expect(result.current.active).toBeNull(); expect(saveEdit).not.toHaveBeenCalled();
  expect(useEditStore.getState().edit).toBe(before);
  await act(async () => { await result.current.save("demo"); });
  expect(create).toHaveBeenCalledTimes(2);
  expect(vi.mocked(create).mock.calls[1]).toEqual(vi.mocked(create).mock.calls[0]);
  expect(result.current.active?.version).toBe("2");
});
it("作成後に動画保存が失敗しても次回は作成せず同じプロジェクトに保存する", async () => {
  const { before, result } = initialSave();
  vi.mocked(saveEdit).mockRejectedValueOnce(new Error("アップロード失敗"));
  await act(async () => { await result.current.save("demo"); });
  expect(result.current.active?.id).toBe("1");
  expect(result.current.active?.version).toBe("1");
  expect(result.current.error).toBe("アップロード失敗");
  expect(useEditStore.getState().edit).toBe(before);
  await act(async () => { await result.current.save(); });
  expect(create).toHaveBeenCalledOnce(); expect(loadEdit).not.toHaveBeenCalled();
  expect(saveEdit).toHaveBeenCalledTimes(2);
  expect(vi.mocked(saveEdit).mock.calls[1][1]).toBe(before);
  expect(vi.mocked(saveEdit).mock.calls[1][4]).toBe(vi.mocked(saveEdit).mock.calls[0][4]);
  expect(result.current.active?.version).toBe("2");
});
it("新規保存の連打は二重作成にならない", async () => {
  const { result } = initialSave();
  await act(async () => { await Promise.all([result.current.save("demo"), result.current.save("demo")]); });
  expect(create).toHaveBeenCalledOnce(); expect(saveEdit).toHaveBeenCalledOnce();
});
it("初回作成中に利用者が切り替わったら旧プロジェクトに保存しない", async () => {
  const { result } = initialSave();
  let finish: (p: typeof initialProject) => void = () => {};
  vi.mocked(create).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  let pending = Promise.resolve();
  act(() => { pending = result.current.save("demo"); });
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  act(() => useStore.getState().setUser({ ...user, id: "2" }));
  await act(async () => { finish(initialProject); await pending; });
  expect(detail).not.toHaveBeenCalled(); expect(saveEdit).not.toHaveBeenCalled();
  expect(result.current.active).toBeNull(); expect(useEditStore.getState().edit.sources).toHaveLength(0);
});
it.each(["guest", "unpublished", "empty", "invalid-clips", "invalid-name", "project-limit", "nonempty-replay"])("初回保存の拒否で素材転送を開始しない: %s", async scenario => {
  const before = draft();
  if (scenario === "guest") useStore.getState().setUser(null);
  if (scenario === "unpublished") vi.mocked(getConfig).mockResolvedValue({ ...config, stage: 3 });
  const next = scenario === "empty" ? empty : scenario === "invalid-clips" ? { ...before, clips: [{ ...before.clips[0], startUs: -1 }] } : before;
  useEditStore.getState().replaceEdit(next);
  vi.mocked(create).mockResolvedValue(scenario === "nonempty-replay" ? { ...initialProject, source_count: 1 } : initialProject);
  if (scenario === "project-limit") vi.mocked(create).mockRejectedValue(new ApiError({ kind: "HTTP_ERROR", status: 409, code: "PROJECT_LIMIT" }, "最大2件です"));
  const { result } = setup();
  await act(async () => { await result.current.save(scenario === "invalid-name" ? "x".repeat(51) : "demo"); });
  expect(saveEdit).not.toHaveBeenCalled(); expect(detail).not.toHaveBeenCalled();
  expect(loadEdit).not.toHaveBeenCalled(); expect(result.current.active).toBeNull();
  expect(useEditStore.getState().edit).toBe(next);
  if (!["project-limit", "nonempty-replay"].includes(scenario)) expect(create).not.toHaveBeenCalled();
  if (scenario === "project-limit") expect(result.current.error).toBe("最大2件です");
});
it("編集保存後に不要素材削除が失敗した場合は確認済み版番号から再試行する", async () => {
  const { result } = setup(); await act(async () => { await result.current.open("1"); });
  act(() => useEditStore.getState().replaceEdit({ ...empty, revision: 1 }));
  vi.mocked(detail).mockResolvedValue({ ...d, sources: [source] });
  vi.mocked(deleteSource).mockRejectedValueOnce(new Error("削除失敗"));
  await act(async () => { await result.current.save(); });
  expect(result.current.active?.version).toBe("4");
  expect(useEditStore.getState().edit.savedRevision).toBe(0);
  vi.mocked(detail).mockResolvedValue({ ...d, project: { ...project, version: "4" }, sources: [source] });
  vi.mocked(saveEdit).mockResolvedValue({ project: { ...project, version: "5" }, clips: [] });
  vi.mocked(deleteSource).mockResolvedValue("6");
  await act(async () => { await result.current.save(); });
  expect(deleteSource).toHaveBeenLastCalledWith("1", "2", "5", expect.any(AbortSignal));
  expect(result.current.active?.version).toBe("6");
  expect(useEditStore.getState().edit.savedRevision).toBe(1);
});

it("削除成功後は対象の編集・保存先・最後の記憶だけを初期化する", async () => {
  const { result } = setup();
  const loaded: EditState = { ...empty, sources: [{ localId: "db:2", file: new File(["1234"], "a.mp4"), url: "blob:deleted", info }] };
  vi.mocked(loadEdit).mockResolvedValue(loaded);
  await act(async () => { await result.current.open("1"); });
  act(() => result.current.onDeleted("2"));
  expect(result.current.active?.id).toBe("1");
  expect(useEditStore.getState().edit).toBe(loaded);
  expect(lastProject("1")).toBe("1");
  act(() => result.current.onDeleted("1"));
  expect(result.current.active).toBeNull();
  expect(useEditStore.getState().edit.sources).toHaveLength(0);
  expect(revoke).toHaveBeenCalledWith("blob:deleted");
  expect(lastProject("1")).toBeNull();
});

it("保存先未選択で空白の名前を渡しても作成や素材転送を開始しない", async () => {
  const { before, result } = initialSave();
  await act(async () => { await result.current.save("   "); });
  expect(create).not.toHaveBeenCalled();
  expect(getConfig).not.toHaveBeenCalled();
  expect(saveEdit).not.toHaveBeenCalled();
  expect(useEditStore.getState().edit).toBe(before);
});

it("制御文字を含むプロジェクト名で保存枠を消費しない", async () => {
  const { before, result } = initialSave();
  await act(async () => { await result.current.save("動画\u0000編集"); });
  expect(result.current.error).toBe("プロジェクト名は1〜50文字で入力してください");
  expect(create).not.toHaveBeenCalled();
  expect(saveEdit).not.toHaveBeenCalled();
  expect(useEditStore.getState().edit).toBe(before);
});

it.each([{ version: "2" }, { clip_count: 1 }])("初回作成の再送で別の編集がある場合は上書きしない: %j", async patch => {
  const { before, result } = initialSave();
  vi.mocked(create).mockResolvedValueOnce({ ...initialProject, ...patch });
  await act(async () => { await result.current.save("demo"); });
  expect(result.current.error).toContain("作成済みプロジェクトの状態を確認してください");
  expect(detail).not.toHaveBeenCalled();
  expect(saveEdit).not.toHaveBeenCalled();
  expect(useEditStore.getState().edit).toBe(before);
});

it("保存処理の進捗通知を表示し、成功後は完了通知に置き換える", async () => {
  const { result } = initialSave();
  let finish: () => void = () => {};
  const gate = new Promise<void>(resolve => { finish = resolve; });
  vi.mocked(saveEdit).mockImplementationOnce(async (_api, _edit, _detail, _origin, _tickets, _signal, note) => {
    note("元動画をアップロードしています");
    await gate;
    return { project: { ...initialProject, version: "2" }, clips: [] };
  });
  let pending = Promise.resolve();
  act(() => { pending = result.current.save("demo"); });
  try {
    await waitFor(() => expect(result.current.note).toBe("元動画をアップロードしています"));
    expect(result.current.busy).toBe(true);
  } finally {
    await act(async () => { finish(); await pending; });
  }
  expect(result.current.note).toBe("編集内容を保存しました");
  expect(result.current.busy).toBe(false);
});

it("別利用者への切替後に届いた削除成功通知では新しい編集を消さない", async () => {
  const { result } = setup();
  await act(async () => { await result.current.open("1"); });
  const oldDeleted = result.current.onDeleted;
  const next = draft();
  act(() => {
    useStore.getState().setUser({ ...user, id: "2" });
    useEditStore.getState().replaceEdit(next);
    rememberProject("2", "1");
  });
  act(() => oldDeleted("1"));
  expect(useEditStore.getState().edit).toBe(next);
  expect(lastProject("2")).toBe("1");
  expect(result.current.note).not.toBe("プロジェクトを削除しました");
});

it("プロジェクト復元中に画面を離れたら遅延結果を破棄する", async () => {
  const { result, unmount } = setup();
  let finish: (value: EditState) => void = () => {};
  vi.mocked(loadEdit).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  let pending = Promise.resolve();
  act(() => { pending = result.current.open("1"); });
  await waitFor(() => expect(loadEdit).toHaveBeenCalledOnce());
  const signal = vi.mocked(loadEdit).mock.calls[0][3];
  unmount();
  expect(signal.aborted).toBe(true);
  const loaded = { ...empty, sources: [{ localId: "db:2", file: new File(["1234"], "a.mp4"), url: "blob:unmounted", info }] };
  await act(async () => { finish(loaded); await pending; });
  expect(revoke).toHaveBeenCalledWith("blob:unmounted");
  expect(useEditStore.getState().edit).toBe(empty);
  expect(lastProject("1")).toBeNull();
});

it("保存中に画面を離れたら保存完了通知や不要素材削除を行わない", async () => {
  const { result, unmount } = setup();
  await act(async () => { await result.current.open("1"); });
  let finish: (value: Awaited<ReturnType<typeof saveEdit>>) => void = () => {};
  vi.mocked(saveEdit).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  act(() => useEditStore.getState().replaceEdit({ ...empty, revision: 1 }));
  let pending = Promise.resolve();
  act(() => { pending = result.current.save(); });
  await waitFor(() => expect(saveEdit).toHaveBeenCalledOnce());
  const signal = vi.mocked(saveEdit).mock.calls[0][5];
  unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => { finish({ project: { ...project, version: "4" }, clips: [] }); await pending; });
  expect(deleteSource).not.toHaveBeenCalled();
  expect(useEditStore.getState().edit.savedRevision).toBe(0);
});

it("保存エラーの処理中に中断したら古いエラーを表示しない", async () => {
  let finish: (message: string) => void = () => {};
  const handle = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  vi.spyOn(errors, "useError").mockReturnValue({ switchErrorHandling: handle });
  const { result } = setup();
  await act(async () => { await result.current.open("1"); });
  vi.mocked(saveEdit).mockRejectedValueOnce(new Error("保存失敗"));
  let pending: Promise<void> = Promise.resolve();
  act(() => { pending = result.current.save(); });
  await waitFor(() => expect(handle).toHaveBeenCalledOnce());
  act(() => result.current.cancel());
  await act(async () => { finish("古いエラー"); await pending; });
  expect(result.current.error).toBe("");
  expect(result.current.note).toBe("");
  expect(result.current.busy).toBe(false);
  expect(result.current.active?.version).toBe("3");
});


it("別利用者に切り替えた後は古い保存・再編集コールバックから通信を開始しない", async () => {
  const { result } = setup();
  await act(async () => { await result.current.open("1"); });
  const { open, save } = result.current;
  vi.mocked(getConfig).mockClear();
  vi.mocked(detail).mockClear();
  act(() => { useStore.getState().setUser({ ...user, id: "2" }); });
  const next = draft();
  act(() => { useEditStore.getState().replaceEdit(next); });
  await act(async () => { await open("1"); await save("demo"); });
  expect(getConfig).not.toHaveBeenCalled();
  expect(detail).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  expect(saveEdit).not.toHaveBeenCalled();
  expect(useEditStore.getState().edit).toBe(next);
  expect(result.current.active).toBeNull();
});

it("処理の中断・認証世代・利用者をそれぞれ確認する", () => {
  const abort = new AbortController();
  const epoch = sessionEpoch();
  expect(() => checkSaveSession(abort.signal, epoch, user.id)).not.toThrow();
  expect(() => checkSaveSession(abort.signal, epoch, "2")).toThrow("ログイン状態が変わりました");
  expect(() => checkSaveSession(abort.signal, epoch - 1, user.id)).toThrow("ログイン状態が変更されました");
  abort.abort();
  expect(() => checkSaveSession(abort.signal, epoch, user.id)).toThrow();
});

it("遅延した版番号更新は一致する保存先だけに適用する", () => {
  const selected = { id: "1", name: "demo", version: "3", owner: "1" };
  expect(updateProjectVersion(null, "1", "1", "4")).toBeNull();
  expect(updateProjectVersion(selected, "2", "1", "4")).toBe(selected);
  expect(updateProjectVersion(selected, "1", "2", "4")).toBe(selected);
  expect(updateProjectVersion(selected, "1", "1", "4")).toEqual({ ...selected, version: "4" });
  expect(selected.version).toBe("3");
});


it("設定取得中に利用者が変わったら旧プロジェクトの詳細通信へ進まない", async () => {
  const { result } = setup();
  let finish: (value: typeof config) => void = () => {};
  vi.mocked(getConfig).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  let pending = Promise.resolve();
  act(() => { pending = result.current.open("1"); });
  await waitFor(() => expect(getConfig).toHaveBeenCalledOnce());
  act(() => { useStore.getState().setUser({ ...user, id: "2" }); });
  const next = draft();
  act(() => { useEditStore.getState().replaceEdit(next); });
  await act(async () => { finish(config); await pending; });
  expect(detail).not.toHaveBeenCalled();
  expect(loadEdit).not.toHaveBeenCalled();
  expect(useEditStore.getState().edit).toBe(next);
  expect(result.current.active).toBeNull();
  expect(result.current.busy).toBe(false);
});
