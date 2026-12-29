// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/App";
import * as auth from "../src/api/authClient";
import * as projects from "../src/api/projectClient";
import { detail } from "../src/api/saveClient";
import { loadEdit, saveEdit } from "../src/media/save";
import { rememberProject } from "../src/hooks/lastProject";
import useStore from "../src/store";
import { useEditStore } from "../src/store/edit";
import type { EditState } from "../src/editor/types";

vi.mock("../src/api/authClient", () => ({ getConfig: vi.fn(), restore: vi.fn(), login: vi.fn(), signUp: vi.fn(), logoutAll: vi.fn(), retire: vi.fn() }));
vi.mock("../src/api/projectClient", () => ({ list: vi.fn(), detail: vi.fn(), create: vi.fn(), rename: vi.fn(), remove: vi.fn() }));
vi.mock("../src/api/saveClient", () => ({ detail: vi.fn(), deleteSource: vi.fn(), saveAPI: {} }));
vi.mock("../src/media/save", () => ({ loadEdit: vi.fn(), saveEdit: vi.fn(), sourceID: vi.fn() }));
vi.mock("../src/editor/Preview", () => ({ Preview: () => <div>プレビュー</div> }));

const user = { id: "1", name: "利用者", email: "demo@example.com" };
const config = { stage: 4, min_password: 8, storage_origin: "https://storage.example.test", saves: true, reads: true };
const project = { id: "8", name: "新規リール", version: "1", source_count: 0, clip_count: 0 };
const clients: QueryClient[] = [];
const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const close = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");
const revoke = vi.fn();
function draft(): EditState {
  return {
    sources: [{ localId: "local-1", file: new File(["1234"], "video.mp4", { type: "video/mp4" }), url: "blob:draft", info: { durationUs: 2_000_000, width: 720, height: 1280, rotation: 0, hasAudio: false, sizeBytes: 4, fpsNum: 30, fpsDen: 1, videoOriginUs: 0, audioOffsetUs: null, audioLayout: "", videoCodec: "h264", audioCodec: null, sampleAspectRatio: { num: 1, den: 1 } } }],
    clips: [
      { id: "b", sourceId: "local-1", startUs: 1_000_000, endUs: 2_000_000, cropX: 3000, cropY: 5000 },
      { id: "a", sourceId: "local-1", startUs: 0, endUs: 1_000_000, cropX: 5000, cropY: 6000 },
    ],
    revision: 4,
    savedRevision: null,
  };
}
beforeEach(() => {
  vi.resetAllMocks(); sessionStorage.clear(); window.history.replaceState(null, "", "/");
  useStore.getState().setUser(null); useEditStore.getState().resetEdit();
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { revokeObjectURL: revoke }));
  // jsdomではモーダルの開閉だけを代替し、フォーム・認証・編集ストアは実装を使う。
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); } });
  vi.mocked(auth.getConfig).mockResolvedValue(config);
  vi.mocked(auth.restore).mockResolvedValue(null);
  vi.mocked(projects.list).mockResolvedValue({ projects: [], used_slots: 0, limit: 2, deleting_count: 0 });
  vi.mocked(projects.create).mockResolvedValue(project);
  vi.mocked(detail).mockResolvedValue({ project, clips: [], sources: [] });
  vi.mocked(saveEdit).mockResolvedValue({ project: { ...project, version: "2" }, clips: [] });
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear(); clients.length = 0;
  useStore.getState().setUser(null); useEditStore.getState().resetEdit(); sessionStorage.clear();
  if (showModal) Object.defineProperty(HTMLDialogElement.prototype, "showModal", showModal);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  if (close) Object.defineProperty(HTMLDialogElement.prototype, "close", close);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});
async function app(withDraft = true) {
  const before = draft();
  if (withDraft) useEditStore.getState().replaceEdit(before);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); clients.push(client);
  render(<QueryClientProvider client={client}><App /></QueryClientProvider>);
  await screen.findByRole("region", { name: "リール動画の編集ワークスペース" });
  return before;
}
function clickSave() { fireEvent.click(screen.getByRole("button", { name: "保存する" })); }
async function authForm(signup = false) {
  const region = await screen.findByRole("region", { name: signup ? "会員登録" : "ログイン" });
  if (signup) fireEvent.change(within(region).getByLabelText("お名前"), { target: { value: user.name } });
  fireEvent.change(within(region).getByLabelText("メールアドレス"), { target: { value: user.email } });
  fireEvent.change(within(region).getByLabelText("パスワード"), { target: { value: "password123" } });
  fireEvent.click(within(region).getByRole("button", { name: signup ? "アカウントを作成" : "ログイン" }));
}
async function saveDialog() {
  return screen.findByRole("dialog", { name: "新規プロジェクトとして保存" });
}
function submitDialog(dialog: HTMLElement, name = project.name) {
  fireEvent.change(within(dialog).getByLabelText("プロジェクト名"), { target: { value: name } });
  fireEvent.click(within(dialog).getByRole("button", { name: "作成して保存する" }));
}
it.each([false, true])("ゲスト保存から認証へ進み、同じFileと編集を新規保存する（会員登録=%s）", async signup => {
  rememberProject(user.id, "99");
  vi.mocked(signup ? auth.signUp : auth.login).mockImplementationOnce(async () => { useStore.getState().setUser(user); return user; });
  const before = await app();
  expect(screen.getByRole("button", { name: "保存する" }).closest(".studio-save-slot")).not.toBeNull();
  clickSave(); await screen.findByRole("region", { name: "ログイン" });
  expect(window.location.pathname).toBe("/login"); expect(useEditStore.getState().edit).toBe(before);
  expect(projects.create).not.toHaveBeenCalled(); expect(saveEdit).not.toHaveBeenCalled();
  if (signup) fireEvent.click(screen.getByRole("link", { name: "会員登録" }));
  await authForm(signup);
  const dialog = await saveDialog();
  expect(window.location.pathname).toBe("/"); expect(useEditStore.getState().edit).toBe(before);
  expect(document.querySelector(".studio-save-slot .studio-save-button")).not.toBeNull();
  expect(loadEdit).not.toHaveBeenCalled(); expect(projects.create).not.toHaveBeenCalled();
  submitDialog(dialog);
  await screen.findByText("編集内容を保存しました");
  expect(projects.create).toHaveBeenCalledExactlyOnceWith(project.name, expect.any(String));
  expect(vi.mocked(saveEdit).mock.calls[0][1]).toBe(before);
  expect(useEditStore.getState().edit.sources[0].file).toBe(before.sources[0].file);
  expect(useEditStore.getState().edit.clips).toEqual(before.clips);
  expect(useEditStore.getState().edit.savedRevision).toBe(before.revision);
  expect(revoke).not.toHaveBeenCalled(); expect(loadEdit).not.toHaveBeenCalled();
  expect(screen.getByLabelText("編集内容は保存済み")).toBeTruthy();
});
it("ログインに失敗しても編集が残り、キャンセルすると編集に戻れる", async () => {
  vi.mocked(auth.login).mockRejectedValueOnce(new Error("ログイン失敗"));
  const before = await app(); clickSave(); await authForm();
  await screen.findByText("ログイン失敗");
  expect(useEditStore.getState().edit).toBe(before);
  fireEvent.click(screen.getByRole("link", { name: "編集画面に戻る" }));
  await screen.findByRole("region", { name: "リール動画の編集ワークスペース" });
  expect(useEditStore.getState().edit).toBe(before);
  expect(projects.create).not.toHaveBeenCalled(); expect(saveEdit).not.toHaveBeenCalled();
});
it("通常ログインから戻った未紐付け編集も保存でき、作成失敗時は名前と編集を維持する", async () => {
  vi.mocked(auth.login).mockImplementationOnce(async () => { useStore.getState().setUser(user); return user; });
  vi.mocked(projects.create).mockRejectedValueOnce(new Error("プロジェクトは最大2件です"));
  const before = await app(); fireEvent.click(screen.getByRole("link", { name: "ログイン" })); await authForm();
  await screen.findByRole("region", { name: "リール動画の編集ワークスペース" });
  expect(screen.queryByRole("dialog", { name: "新規プロジェクトとして保存" })).toBeNull();
  clickSave(); const dialog = await saveDialog(); submitDialog(dialog);
  await screen.findByText("プロジェクトは最大2件です");
  expect(useEditStore.getState().edit).toBe(before); expect(saveEdit).not.toHaveBeenCalled();
  clickSave(); const retry = await saveDialog();
  expect(within(retry).getByLabelText("プロジェクト名")).toHaveProperty("value", project.name);
  fireEvent.click(within(retry).getByRole("button", { name: "後で保存する" }));
  expect(screen.queryByRole("dialog", { name: "新規プロジェクトとして保存" })).toBeNull();
  expect(useEditStore.getState().edit).toBe(before);
});
it("動画未選択のゲストでは保存操作を開始できない", async () => {
  await app(false); expect(screen.getByRole("button", { name: "保存する" })).toHaveProperty("disabled", true);
  clickSave(); expect(window.location.pathname).toBe("/"); expect(projects.create).not.toHaveBeenCalled();
});
it("未保存の間だけページ離脱時に警告を要求する", async () => {
  await app(); const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event); expect(event.defaultPrevented).toBe(true);
  await act(async () => useEditStore.getState().resetEdit());
  const emptyEvent = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(emptyEvent);
  expect(emptyEvent.defaultPrevented).toBe(false);
});
it("認証済みの利用者が変わった場合はダイアログと編集を破棄する", async () => {
  vi.mocked(auth.restore).mockImplementationOnce(async () => { useStore.getState().setUser(user); return user; });
  await app(); clickSave(); await saveDialog();
  await act(async () => useStore.getState().setUser({ ...user, id: "2" }));
  expect(screen.queryByRole("dialog", { name: "新規プロジェクトとして保存" })).toBeNull();
  expect(useEditStore.getState().edit.sources).toHaveLength(0);
  expect(projects.create).not.toHaveBeenCalled();
});
