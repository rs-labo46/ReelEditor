// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Save from "../src/components/Save";
import Retirement from "../src/components/Retirement";
import { useEditStore } from "../src/store/edit";
import type { useSaveEdit } from "../src/hooks/useSaveEdit";
import { useRetirement } from "../src/hooks/useRetirement";
vi.mock("../src/hooks/useRetirement", () => ({ useRetirement: vi.fn() }));
const submit = vi.fn<(password: string) => Promise<boolean>>();
const save = vi.fn(async () => {});
const cancel = vi.fn();
const active = { id: "1", name: "demo", version: "1", owner: "1" };
function props(patch: Partial<ReturnType<typeof useSaveEdit>> = {}): ReturnType<typeof useSaveEdit> {
  return { active, busy: false, note: "", error: "", open: vi.fn(async () => {}), save, cancel, onDeleted: vi.fn(), ...patch };
}
beforeEach(() => { vi.clearAllMocks(); submit.mockReset().mockResolvedValue(true); vi.mocked(useRetirement).mockReturnValue({ busy: false, error: "", submit }); useEditStore.getState().replaceEdit({ sources: [], clips: [], revision: 1, savedRevision: 0 }); });
afterEach(() => { cleanup(); useEditStore.getState().resetEdit(); });
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
it("未保存の編集を保存し、処理中は中断だけできる", () => {
  const ui = render(<Save save={props()} blocked={false} />); fireEvent.click(button("保存する")); expect(save).toHaveBeenCalledOnce();
  ui.rerender(<Save save={props({ busy: true })} blocked={false} />); expect(button("保存する").disabled).toBe(true);
  fireEvent.click(button("中断")); expect(cancel).toHaveBeenCalledOnce();
});
it.each(["blocked", "no-project", "saved"] as const)("保存できない状態では送信しない: %s", state => {
  if (state === "saved") useEditStore.getState().replaceEdit({ sources: [], clips: [], revision: 1, savedRevision: 1 });
  render(<Save save={props(state === "no-project" ? { active: null } : {})} blocked={state === "blocked"} />);
  expect(button("保存する").disabled).toBe(true); fireEvent.click(button("保存する")); expect(save).not.toHaveBeenCalled();
  if (state === "no-project") expect(button("保存する").title).toBe("プロジェクトを選択してください");
});
function retirement() { const onCancel = vi.fn(); const onComplete = vi.fn(); const ui = render(<Retirement onCancel={onCancel} onComplete={onComplete} />); return { ...ui, onCancel, onComplete }; }
function step2() { fireEvent.click(button("パスワード確認へ進む")); }
function password(value: string) { fireEvent.change(screen.getByLabelText("パスワードを再入力"), { target: { value } }); }
function confirm() { fireEvent.click(screen.getByRole("checkbox")); }
it("第1段階では退会APIを呼ばずキャンセルできる", () => { const ui = retirement(); expect(screen.queryByLabelText("パスワードを再入力")).toBeNull(); fireEvent.click(button("キャンセルして編集へ戻る")); expect(ui.onCancel).toHaveBeenCalledOnce(); expect(submit).not.toHaveBeenCalled(); });
it("パスワードと削除同意の両方がそろうまで送信を拒否する", () => {
  const ui = retirement(); step2(); const form = ui.container.querySelector("form")!;
  fireEvent.submit(form); password("password123"); fireEvent.submit(form); expect(submit).not.toHaveBeenCalled();
  confirm(); password(""); fireEvent.submit(form); expect(submit).not.toHaveBeenCalled(); expect(button("退会を確定する").disabled).toBe(true);
});
it.each([true, false])("退会APIの成功時だけ入力を消去する: %s", async success => {
  submit.mockResolvedValue(success); const ui = retirement(); step2(); password("password123"); confirm();
  fireEvent.submit(ui.container.querySelector("form")!); await waitFor(() => expect(submit).toHaveBeenCalledExactlyOnceWith("password123"));
  await waitFor(() => expect((screen.getByLabelText("パスワードを再入力") as HTMLInputElement).value).toBe(success ? "" : "password123"));
});
it("処理中の再送とキャンセルを拒否し、エラーを表示する", () => {
  const ui = retirement(); step2(); password("password123"); confirm();
  vi.mocked(useRetirement).mockReturnValue({ busy: true, error: "退会失敗", submit });
  ui.rerender(<Retirement onCancel={ui.onCancel} onComplete={ui.onComplete} />);
  expect(button("退会を確定する").disabled).toBe(true); expect(button("キャンセルして編集へ戻る").disabled).toBe(true);
  fireEvent.submit(ui.container.querySelector("form")!); fireEvent.click(button("キャンセルして編集へ戻る"));
  expect(submit).not.toHaveBeenCalled(); expect(ui.onCancel).not.toHaveBeenCalled(); expect(screen.getByRole("alert").textContent).toBe("退会失敗");
});
