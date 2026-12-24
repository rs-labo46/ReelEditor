// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { createRoot, renderRoot } = vi.hoisted(() => ({ createRoot: vi.fn(), renderRoot: vi.fn() }));
vi.mock("react-dom/client", () => ({ createRoot }));
vi.mock("../src/App", () => ({ default: () => null }));
vi.mock("@tanstack/react-query-devtools", () => ({ ReactQueryDevtools: () => null }));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("VITE_USE_MOCK", "false");
  createRoot.mockReset().mockReturnValue({ render: renderRoot });
  renderRoot.mockReset();
  document.body.replaceChildren();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
function root() {
  const element = document.createElement("div");
  element.id = "root";
  document.body.append(element);
  return element;
}
it("通常起動でrootへReactを描画する", async () => {
  const element = root();
  await import("../src/main");
  await vi.waitFor(() => expect(renderRoot).toHaveBeenCalledOnce());
  expect(createRoot).toHaveBeenCalledWith(element);
  expect(console.error).not.toHaveBeenCalled();
});
it("rootが存在しない場合は起動失敗を記録して描画しない", async () => {
  await import("../src/main");
  await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith("アプリの起動に失敗しました", expect.objectContaining({ message: "root要素が見つかりません" })));
  expect(createRoot).not.toHaveBeenCalled();
});
it("React起動に失敗した場合は利用者にエラー表示を残す", async () => {
  const element = root();
  const cause = new Error("render failed");
  renderRoot.mockImplementationOnce(() => { throw cause; });
  await import("../src/main");
  await vi.waitFor(() => expect(element.textContent).toBe("アプリを起動できませんでした。コンソールを確認してください。"));
  expect(console.error).toHaveBeenCalledWith("アプリの起動に失敗しました", cause);
});

it("開発用モックは永続データ復元・設定・起動の完了後にReactを描画する", async () => {
  vi.stubEnv("DEV", true);
  vi.stubEnv("VITE_USE_MOCK", "true");
  const order: string[] = [];
  const handlers: unknown[] = [];
  vi.doMock("virtual:msw", () => ({ network: { configure: vi.fn(() => order.push("configure")), enable: vi.fn(async () => { order.push("enable"); }) } }));
  vi.doMock("../src/mocks/handlers", () => ({ handlers }));
  vi.doMock("../src/mocks/persistence", () => ({ startMockPersistence: vi.fn(async () => { order.push("restore"); }) }));
  renderRoot.mockImplementation(() => { order.push("render"); });
  root();
  try {
    await import("../src/main");
    await vi.waitFor(() => expect(renderRoot).toHaveBeenCalledOnce());
    expect(order).toEqual(["restore", "configure", "enable", "render"]);
    expect(console.error).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock("virtual:msw"); vi.doUnmock("../src/mocks/handlers"); vi.doUnmock("../src/mocks/persistence");
  }
});
