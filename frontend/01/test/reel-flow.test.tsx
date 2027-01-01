// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import Reel from "../src/components/Reel";
import useAuth from "../src/hooks/useAuth";
import useLocalEdit from "../src/hooks/useLocalEdit";
import { useSaveEdit } from "../src/hooks/useSaveEdit";
import { rememberProject } from "../src/hooks/lastProject";
import useStore from "../src/store";
import { useEditStore } from "../src/store/edit";
import type { EditState, LocalSource } from "../src/editor/types";
import type { Editor } from "../src/editor/Editor";
import type ProjectMenu from "../src/components/ProjectMenu";
import type Retirement from "../src/components/Retirement";
import type Save from "../src/components/Save";
import type Export from "../src/components/Export";

let receivedFirstSave: (() => void) | undefined;
let receivedOpen: ((id: string) => boolean) | undefined;

// Reelの連携を検証する。各子画面の内部動作は既存の専用テストで検証する。
vi.mock("../src/hooks/useAuth", () => ({ default: vi.fn() }));
vi.mock("../src/hooks/useLocalEdit", () => ({ default: vi.fn() }));
vi.mock("../src/hooks/useSaveEdit", () => ({ useSaveEdit: vi.fn() }));
vi.mock("../src/editor/Editor", () => ({ Editor: ({ actions, saveAction, feedback, blocked, isSaved }: ComponentProps<typeof Editor>) => (
  <section aria-label="編集連携"><p>{isSaved ? "保存済み" : "未保存"}</p><button disabled={blocked}>編集操作</button>{saveAction}{actions}{feedback}</section>
) }));
vi.mock("../src/components/ProjectMenu", () => ({ default: ({ active, blocked, onOpen }: ComponentProps<typeof ProjectMenu>) => {
  receivedOpen = onOpen;
  return <button disabled={blocked} onClick={() => { onOpen?.("9"); }}>{active?.name ?? "プロジェクトを開く"}</button>;
} }));
vi.mock("../src/components/Save", () => ({ default: ({ blocked, save, onFirstSave }: ComponentProps<typeof Save>) => {
  receivedFirstSave = onFirstSave;
  return <button disabled={blocked || save.busy}>保存連携</button>;
} }));
vi.mock("../src/components/Export", () => ({ default: ({ disabled }: ComponentProps<typeof Export>) => <button disabled={disabled}>書き出し連携</button> }));
vi.mock("../src/components/Retirement", () => ({ default: ({ onCancel, onComplete }: ComponentProps<typeof Retirement>) => <section aria-label="退会連携"><button onClick={onCancel}>退会を取り消す</button><button onClick={onComplete}>退会完了</button></section> }));

const user = { id: "1", name: "利用者", email: "user@example.com" };
const config = { stage: 6, min_password: 8, storage_origin: "https://storage.example.test", reads: true, saves: true };
const empty: EditState = { sources: [], clips: [], revision: 0, savedRevision: null };
const source: LocalSource = { localId: "local-1", file: new File(["data"], "video.mp4"), url: "blob:test", info: { durationUs: 2_000_000, width: 720, height: 1280, rotation: 0, hasAudio: false, sizeBytes: 4, fpsNum: 30, fpsDen: 1, videoOriginUs: 0, audioOffsetUs: null, audioLayout: "", videoCodec: "h264", audioCodec: null, sampleAspectRatio: { num: 1, den: 1 } } };
const active = { id: "7", name: "編集中の動画", version: "1", owner: "1" };
const open = vi.fn(async (_id: string) => { void _id; });
const cancel = vi.fn();
const retry = vi.fn(async () => {});
function auth(patch: Partial<ReturnType<typeof useAuth>> = {}) {
  vi.mocked(useAuth).mockReturnValue({ checking: false, busy: false, error: "", notice: "", restoreError: false, config, minPassword: 8, signUp: vi.fn(async () => false), login: vi.fn(async () => false), logout: vi.fn(async () => {}), retry, ...patch });
}
function edit(patch: Partial<ReturnType<typeof useLocalEdit>> = {}) {
  vi.mocked(useLocalEdit).mockReturnValue({ edit: empty, busy: false, error: "", apply: vi.fn(), addFiles: vi.fn(async () => {}), cancel, replaceEdit: useEditStore.getState().replaceEdit, ...patch });
}
function save(patch: Partial<ReturnType<typeof useSaveEdit>> = {}) {
  vi.mocked(useSaveEdit).mockReturnValue({ active: null, busy: false, note: "", error: "", open, save: vi.fn(async () => {}), cancel: vi.fn(), onDeleted: vi.fn(), ...patch });
}
function Location() { const { pathname } = useLocation(); return <output aria-label="現在の画面">{pathname}</output>; }
function setup(path = "/", state?: { sessionExpired: boolean }) {
  return render(<MemoryRouter initialEntries={[{ pathname: path, state }]}><Reel /><Location /></MemoryRouter>);
}
beforeEach(() => {
  vi.clearAllMocks(); sessionStorage.clear();
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { revokeObjectURL: vi.fn() }));
  useStore.getState().setUser(user); useEditStore.getState().replaceEdit(empty);
  auth(); edit(); save();
});
afterEach(() => { cleanup(); useEditStore.getState().resetEdit(); useStore.getState().setUser(null); sessionStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("初回だけ利用者の最後のプロジェクトを復元する", async () => {
  rememberProject("1", "7"); const ui = setup();
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith("7"));
  save({ active }); ui.rerender(<MemoryRouter><Reel /><Location /></MemoryRouter>);
  await act(async () => {}); expect(open).toHaveBeenCalledOnce();
});
it.each(["guest", "stage3", "reads-off", "no-config", "no-project", "active", "busy", "local-video", "login", "signup"])("自動復元が許可されない状態では開かない: %s", async scenario => {
  if (scenario !== "no-project") rememberProject("1", "7");
  if (scenario === "guest") useStore.getState().setUser(null);
  if (scenario === "stage3") auth({ config: { ...config, stage: 3 } });
  if (scenario === "reads-off") auth({ config: { ...config, reads: false } });
  if (scenario === "no-config") auth({ config: undefined });
  if (scenario === "active") save({ active });
  if (scenario === "busy") edit({ busy: true });
  if (scenario === "local-video") { const next = { ...empty, sources: [source], revision: 1 }; useEditStore.getState().replaceEdit(next); edit({ edit: next }); }
  setup(scenario === "login" ? "/login" : scenario === "signup" ? "/signup" : "/");
  await act(async () => {}); expect(open).not.toHaveBeenCalled();
  if (scenario === "local-video") expect(useEditStore.getState().edit.sources).toEqual([source]);
});
it("認証確認中は復元せず、確認完了後に開く", async () => {
  rememberProject("1", "7"); auth({ checking: true }); const ui = setup();
  expect(screen.getByText("認証状態を確認中…")).toBeTruthy(); expect(open).not.toHaveBeenCalled();
  auth(); ui.rerender(<MemoryRouter><Reel /><Location /></MemoryRouter>);
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith("7"));
});
it("認証期限切れのログイン画面に再認証の理由を表示する", () => {
  useStore.getState().setUser(null); setup("/login", { sessionExpired: true });
  expect(screen.getByText("ログイン状態を確認できません。もう一度ログインしてください。")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "編集連携" })).toBeNull();
});
it("認証エラー時の再確認と編集エラーの表示を接続する", async () => {
  auth({ restoreError: true, error: "認証エラー" }); edit({ error: "検査失敗", busy: true }); setup();
  expect(screen.getByText("認証エラー")).toBeTruthy(); expect(screen.getByText("検査失敗")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "状態を再確認" })); expect(retry).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "動画検査を中断" })); expect(cancel).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "編集操作" })).toHaveProperty("disabled", true);
  await act(async () => {});
});
it.each([{ stage: 2, reads: false, saves: false, menu: false, saving: false, exporting: false }, { stage: 3, reads: false, saves: false, menu: true, saving: false, exporting: false }, { stage: 4, reads: true, saves: true, menu: true, saving: true, exporting: false }, { stage: 5, reads: false, saves: true, menu: true, saving: true, exporting: false }, { stage: 5, reads: true, saves: false, menu: true, saving: false, exporting: false }, { stage: 5, reads: true, saves: true, menu: true, saving: true, exporting: true }])("公開段階とサーバー設定の両方を守る: %#", ({stage, reads, saves, menu, saving, exporting}) => {
  auth({ config: { ...config, stage, reads, saves } }); setup();
  expect(Boolean(screen.queryByRole("button", { name: "プロジェクトを開く" }))).toBe(menu);
  expect(Boolean(screen.queryByRole("button", { name: "保存連携" }))).toBe(saving);
  expect(Boolean(screen.queryByRole("button", { name: "書き出し連携" }))).toBe(exporting);
});
it("未保存編集の破棄は確認で許可した場合だけ開く", () => {
  edit({ edit: { ...empty, sources: [source], revision: 1 } }); const confirm = vi.spyOn(window, "confirm").mockReturnValue(false); setup();
  const button = screen.getByRole("button", { name: "プロジェクトを開く" }); fireEvent.click(button);
  expect(confirm).toHaveBeenCalledOnce(); expect(open).not.toHaveBeenCalled();
  confirm.mockReturnValue(true); fireEvent.click(button); expect(open).toHaveBeenCalledExactlyOnceWith("9");
});
it("保存済み編集は破棄確認なしで切り替えられる", () => {
  edit({ edit: { ...empty, sources: [source], revision: 2, savedRevision: 2 } }); save({ active }); const confirm = vi.spyOn(window, "confirm"); setup();
  expect(screen.getByText("保存済み", { exact: true })).toBeTruthy(); fireEvent.click(screen.getByRole("button", { name: active.name }));
  expect(confirm).not.toHaveBeenCalled(); expect(open).toHaveBeenCalledExactlyOnceWith("9");
});
it("保存中はプロジェクト変更・書き出し・編集を制限する", () => {
  save({ busy: true, active, note: "保存中", error: "保存失敗" }); setup();
  for (const name of [active.name, "編集操作", "書き出し連携", "保存連携", "全端末からログアウト"]) expect(screen.getByRole("button", { name })).toHaveProperty("disabled", true);
  expect(screen.getByText("保存中")).toBeTruthy(); expect(screen.getByText("保存失敗")).toBeTruthy();
});
it("ゲストへの通知は未保存表示と併記する", () => {
  useStore.getState().setUser(null); auth({ notice: "ログアウトしました" }); setup();
  expect(screen.getByText(/ログアウトしました。ゲストの編集は未保存/)).toBeTruthy();
});
it("退会画面を取り消すと編集に戻り、完了時もホームに戻る", () => {
  setup(); fireEvent.click(screen.getByRole("button", { name: "退会" }));
  expect(screen.getByRole("region", { name: "退会連携" })).toBeTruthy(); expect(screen.queryByRole("region", { name: "編集連携" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "退会を取り消す" })); expect(screen.getByRole("region", { name: "編集連携" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "退会" })); fireEvent.click(screen.getByRole("button", { name: "退会完了" }));
  expect(screen.getByLabelText("現在の画面").textContent).toBe("/"); expect(screen.queryByRole("region", { name: "退会連携" })).toBeNull();
});
it("退会画面を開いた利用者と現在の利用者が異なる場合は退会画面を閉じる", () => {
  setup(); fireEvent.click(screen.getByRole("button", { name: "退会" }));
  act(() => useStore.getState().setUser({ ...user, id: "2" }));
  expect(screen.queryByRole("region", { name: "退会連携" })).toBeNull(); expect(screen.getByRole("region", { name: "編集連携" })).toBeTruthy();
});

// 管理メニューと編集復元の公開条件は独立している。
it.each([
  { stage: 3, reads: false, storage_origin: "" },
  { stage: 3, reads: true, storage_origin: config.storage_origin },
  { stage: 4, reads: false, storage_origin: config.storage_origin },
  { stage: 4, reads: true, storage_origin: "" },
])("再編集未公開時は管理メニューから復元を開始しない: %#", (flags) => {
  auth({ config: { ...config, ...flags } });
  const confirm = vi.spyOn(window, "confirm");
  setup();
  fireEvent.click(screen.getByRole("button", { name: "プロジェクトを開く" }));
  expect(open).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
});


it("動画検査中は子画面から初回保存が要求されても認証画面へ進まない", () => {
  useStore.getState().setUser(null);
  edit({ busy: true, edit: { ...empty, sources: [source], revision: 1 } });
  setup();
  expect(receivedFirstSave).toBeTypeOf("function");
  act(() => { receivedFirstSave?.(); });
  expect(screen.getByLabelText("現在の画面").textContent).toBe("/");
  expect(screen.getByRole("button", { name: "保存連携" })).toHaveProperty("disabled", true);
});

it("開いた管理画面から保存中にプロジェクト選択が届いても現在の編集を開き直さない", () => {
  save({ active });
  const ui = setup();
  save({ active, busy: true });
  ui.rerender(<MemoryRouter><Reel /><Location /></MemoryRouter>);
  expect(receivedOpen).toBeTypeOf("function");
  expect(receivedOpen?.("9")).toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: active.name })).toHaveProperty("disabled", true);
});
