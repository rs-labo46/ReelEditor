// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import Auth from "../src/components/Auth";
import Account from "../src/components/Account";
import WorkspaceDialog from "../src/components/WorkspaceDialog";
import useStore from "../src/store";
import { createRef } from "react";

afterEach(() => { cleanup(); useStore.getState().setUser(null); vi.restoreAllMocks(); });
function authScreen(signup: boolean, blocked = false, succeeds = true) {
  const onSignup = vi.fn(async () => succeeds);
  const onLogin = vi.fn(async () => succeeds);
  const onSuccess = vi.fn();
  const ui = render(<MemoryRouter><Auth signup={signup} blocked={blocked} minPassword={8} onSignup={onSignup} onLogin={onLogin} onSuccess={onSuccess} /></MemoryRouter>);
  return { ...ui, onSignup, onLogin, onSuccess };
}
it.each([true, false])("登録/ログインの入力を送信し、成功時だけ画面遷移する (%s)", async signup => {
  const ui = authScreen(signup);
  if (signup) fireEvent.change(screen.getByLabelText("お名前"), { target: { value: "test" } });
  fireEvent.change(screen.getByLabelText("メールアドレス"), { target: { value: "test@example.com" } });
  fireEvent.change(screen.getByLabelText("パスワード"), { target: { value: "test-password" } });
  fireEvent.submit(ui.container.querySelector("form")!);
  await waitFor(() => expect(ui.onSuccess).toHaveBeenCalledOnce());
  const input = { email: "test@example.com", password: "test-password" };
  if (signup) {
    expect(ui.onSignup).toHaveBeenCalledWith({ ...input, name: "test" }); expect(ui.onLogin).not.toHaveBeenCalled();
    expect(screen.getByText("8文字以上")).toBeTruthy();
  } else {
    expect(ui.onLogin).toHaveBeenCalledWith(input); expect(ui.onSignup).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("お名前")).toBeNull();
  }
});
it("認証失敗時は成功通知を実行しない", async () => {
  const ui = authScreen(false, false, false);
  fireEvent.change(screen.getByLabelText("メールアドレス"), { target: { value: "test@example.com" } });
  fireEvent.change(screen.getByLabelText("パスワード"), { target: { value: "wrong-password" } });
  fireEvent.submit(ui.container.querySelector("form")!);
  await waitFor(() => expect(ui.onLogin).toHaveBeenCalledOnce());
  expect(ui.onSuccess).not.toHaveBeenCalled();
});
it("処理中は入力・送信を無効化", () => {
  const ui = authScreen(true, true);
  expect(ui.container.querySelector("fieldset")?.disabled).toBe(true);
  expect((screen.getByRole("button", { name: "アカウントを作成" }) as HTMLButtonElement).matches(":disabled")).toBe(true);
  expect(ui.onSignup).not.toHaveBeenCalled();
});
it("会員メニューのログアウトと退会を別々に実行", () => {
  useStore.getState().setUser({ id: "1", name: "test", email: "test@example.com" });
  const logout = vi.fn(async () => {}); const retire = vi.fn();
  render(<MemoryRouter><Account busy={false} logout={logout} onRetire={retire} /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "全端末からログアウト" }));
  expect(logout).toHaveBeenCalledOnce(); expect(retire).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "退会" })); expect(retire).toHaveBeenCalledOnce();
});
it("モーダルは処理中のキャンセルを防止し、完了後は閉じられる", () => {
  const dialog = createRef<HTMLDialogElement>(); const onClose = vi.fn();
  const ui = render(<WorkspaceDialog dialog={dialog} title="編集" busy={true} onClose={onClose}>内容</WorkspaceDialog>);
  const el = dialog.current!; const close = vi.fn(); Object.defineProperty(el, "close", { value: close });
  const cancel = new Event("cancel", { cancelable: true }); fireEvent(el, cancel);
  expect(cancel.defaultPrevented).toBe(true); expect(close).not.toHaveBeenCalled();
  ui.rerender(<WorkspaceDialog dialog={dialog} title="編集" onClose={onClose}>内容</WorkspaceDialog>);
  const later = new Event("cancel", { cancelable: true }); fireEvent(el, later); expect(later.defaultPrevented).toBe(false);
  fireEvent.click(el.querySelector("button")!); expect(close).toHaveBeenCalledOnce();
  fireEvent(el, new Event("close")); expect(onClose).toHaveBeenCalledOnce();
});

it("無効化された登録フォームの送信では入力値を取得できず認証成功に進まない", async () => {
  const ui = authScreen(true, true, false);
  // disabled fieldsetの入力はFormDataに含まれない。プログラムからsubmitされた場合も成功扱いしない。
  fireEvent.submit(ui.container.querySelector("form")!);
  await waitFor(() => expect(ui.onSignup).toHaveBeenCalledExactlyOnceWith({ name: "", email: "", password: "" }));
  expect(ui.onSuccess).not.toHaveBeenCalled();
  expect(ui.onLogin).not.toHaveBeenCalled();
});
