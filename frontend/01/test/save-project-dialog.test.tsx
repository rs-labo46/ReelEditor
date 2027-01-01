// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import SaveProjectDialog from "../src/components/SaveProjectDialog";

const original = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) { this.setAttribute("open", ""); },
  });
});
afterEach(() => {
  cleanup();
  if (original) Object.defineProperty(HTMLDialogElement.prototype, "showModal", original);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
});

it.each(["   ", "あ".repeat(51)])("空白・文字数超過の名前を直接送信しても保存しない: %s", name => {
  const onSubmit = vi.fn();
  const { container } = render(<SaveProjectDialog initialName={name} onCancel={vi.fn()} onSubmit={onSubmit} />);
  const form = container.querySelector("form");
  if (!form) throw new Error("保存フォームがありません");
  fireEvent.submit(form);
  expect(onSubmit).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toBeTruthy();
});

it("前後の空白を除いて送信し、連続送信でも一度だけ作成を依頼する", () => {
  const onSubmit = vi.fn();
  const { container } = render(<SaveProjectDialog initialName="  旅行リール  " onCancel={vi.fn()} onSubmit={onSubmit} />);
  const form = container.querySelector("form");
  if (!form) throw new Error("保存フォームがありません");
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("旅行リール");
});

it("StrictModeのEffect再実行で既に開いている保存ダイアログを重複表示しない", () => {
  const show = vi.spyOn(HTMLDialogElement.prototype, "showModal");
  try {
    render(<StrictMode><SaveProjectDialog initialName="旅行" onCancel={vi.fn()} onSubmit={vi.fn()} /></StrictMode>);
    expect(show).toHaveBeenCalledOnce();
    expect(screen.getByRole("dialog")).toHaveProperty("open", true);
  } finally { show.mockRestore(); }
});
