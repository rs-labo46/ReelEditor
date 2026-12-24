// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/App";
import * as api from "../src/api/authClient";
import useStore from "../src/store";
import { useEditStore } from "../src/store/edit";
import type { Config } from "../src/types/auth";

vi.mock("../src/api/authClient", () => ({ getConfig: vi.fn(), restore: vi.fn(), login: vi.fn(), signUp: vi.fn(), logoutAll: vi.fn(), retire: vi.fn() }));
const user = { id: "1", name: "利用者", email: "demo@example.com" };
const config: Config = { stage: 2, min_password: 8, storage_origin: "", saves: false, reads: false };
const clients: QueryClient[] = [];
beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, "", "/");
  useStore.getState().setUser(null);
  useEditStore.getState().resetEdit();
  vi.mocked(api.getConfig).mockResolvedValue(config);
  vi.mocked(api.restore).mockResolvedValue(null);
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  useStore.getState().setUser(null);
  useEditStore.getState().resetEdit();
  vi.restoreAllMocks();
});
function app(path = "/") {
  window.history.replaceState(null, "", path);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  return render(<QueryClientProvider client={client}><App /></QueryClientProvider>);
}
it("第2編のゲストはログインなしで編集でき、保存メニューは公開されない", async () => {
  app();
  await screen.findByRole("region", { name: "リール動画の編集ワークスペース" });
  expect(screen.getByText(/ゲストの編集は未保存/)).toBeTruthy();
  expect(screen.getByLabelText("端末から動画を選択")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "保存する" })).toBeNull();
  expect(screen.queryByRole("button", { name: "プロジェクト管理を開く" })).toBeNull();
  expect(api.restore).toHaveBeenCalledOnce();
});
it("ログイン成功後は編集画面に戻り、第2編では保存を解放しない", async () => {
  vi.mocked(api.login).mockImplementationOnce(async () => { useStore.getState().setUser(user); return user; });
  app("/login");
  await screen.findByRole("region", { name: "ログイン" });
  fireEvent.change(screen.getByLabelText("メールアドレス"), { target: { value: user.email } });
  fireEvent.change(screen.getByLabelText("パスワード"), { target: { value: "password123" } });
  fireEvent.click(screen.getByRole("button", { name: "ログイン" }));
  await screen.findByRole("region", { name: "リール動画の編集ワークスペース" });
  expect(window.location.pathname).toBe("/");
  expect(screen.getByRole("button", { name: "全端末からログアウト" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "保存する" })).toBeNull();
  expect(api.login).toHaveBeenCalledWith({ email: user.email, password: "password123" });
});
it("認証復元が失敗した場合は再確認で復帰する", async () => {
  vi.mocked(api.restore).mockRejectedValueOnce(new Error("復元失敗"));
  app();
  const retry = await screen.findByRole("button", { name: "状態を再確認" });
  expect(screen.getByRole("alert").textContent).toBe("復元失敗");
  fireEvent.click(retry);
  await waitFor(() => expect(screen.queryByRole("button", { name: "状態を再確認" })).toBeNull());
  await screen.findByRole("region", { name: "リール動画の編集ワークスペース" });
  expect(api.restore).toHaveBeenCalledTimes(2);
});
it("登録フォームへ移動し成功後に自動ログインする", async () => {
  vi.mocked(api.signUp).mockImplementationOnce(async () => { useStore.getState().setUser(user); return user; });
  app();
  await screen.findByRole("region", { name: "リール動画の編集ワークスペース" });
  fireEvent.click(screen.getByRole("link", { name: "無料で始める" }));
  await screen.findByRole("region", { name: "会員登録" });
  fireEvent.change(screen.getByLabelText("お名前"), { target: { value: user.name } });
  fireEvent.change(screen.getByLabelText("メールアドレス"), { target: { value: user.email } });
  fireEvent.change(screen.getByLabelText("パスワード"), { target: { value: "password123" } });
  fireEvent.click(screen.getByRole("button", { name: "アカウントを作成" }));
  await screen.findByRole("region", { name: "リール動画の編集ワークスペース" });
  expect(api.signUp).toHaveBeenCalledWith({ name: user.name, email: user.email, password: "password123" });
  expect(window.location.pathname).toBe("/");
});
it("ログアウト成功後はゲスト表示に戻る", async () => {
  vi.mocked(api.restore).mockImplementationOnce(async () => { useStore.getState().setUser(user); return user; });
  vi.mocked(api.logoutAll).mockImplementationOnce(async () => { useStore.getState().setUser(null); });
  app();
  const button = await screen.findByRole("button", { name: "全端末からログアウト" });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  await act(async () => { fireEvent.click(button); });
  await screen.findByText(/ゲストの編集は未保存/);
  expect(api.logoutAll).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "全端末からログアウト" })).toBeNull();
});
