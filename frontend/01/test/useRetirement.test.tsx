// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { retire } from "../src/api/authClient";
import { useRetirement } from "../src/hooks/useRetirement";
import * as errors from "../src/hooks/useErrors";
import useStore from "../src/store";

//退会APIのみモックし、Mutationとキャッシュは実物を使用する。
vi.mock("../src/api/authClient", () => ({ retire: vi.fn() }));

const clients: QueryClient[] = [];
function setup() {
  const client = new QueryClient();
  clients.push(client);
  const onComplete = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </MemoryRouter>
  );
  return {
    client,
    onComplete,
    ...renderHook(() => useRetirement(onComplete), { wrapper }),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  useStore
    .getState()
    .setUser({ id: "1", name: "利用者1", email: "one@example.com" });
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  useStore.getState().setUser(null);
  vi.restoreAllMocks();
});

it("パスワード違いではonErrorを一度実行し、認証状態とキャッシュを維持する", async () => {
  const cause = new Error("パスワード違い");
  const handle = vi.fn(async () => "パスワードを確認してください");
  vi.spyOn(errors, "useError").mockReturnValue({ switchErrorHandling: handle });
  vi.mocked(retire).mockRejectedValueOnce(cause);
  const { result, client, onComplete } = setup();
  client.setQueryData(["projects", "1"], ["saved"]);
  await act(async () => {
    expect(await result.current.submit("wrong")).toBe(false);
  });
  expect(handle).toHaveBeenCalledTimes(1);
  expect(handle).toHaveBeenCalledWith(cause, "退会を受け付けられませんでした");
  expect(result.current.error).toBe("パスワードを確認してください");
  expect(onComplete).not.toHaveBeenCalled();
  expect(useStore.getState().user?.id).toBe("1");
  expect(client.getQueryData(["projects", "1"])).toEqual(["saved"]);
  expect(client.getMutationCache().getAll()[0].state.variables).toBeUndefined();
});

it("二重送信を拒否し、退会受付成功後にだけキャッシュを消す", async () => {
  let finish: () => void = () => {};
  vi.mocked(retire).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = () => {
          useStore.getState().setUser(null);
          resolve();
        };
      }),
  );
  const { result, client, onComplete } = setup();
  client.setQueryData(["projects", "1"], ["saved"]);
  client.setQueryData(["project", "1", "1"], { id: "1" });
  let pending: Promise<boolean> = Promise.resolve(false);
  act(() => {
    pending = result.current.submit("password123");
  });
  await waitFor(() => expect(result.current.busy).toBe(true));
  await waitFor(() => expect(retire).toHaveBeenCalledTimes(1));
  expect(await result.current.submit("password123")).toBe(false);
  expect(onComplete).not.toHaveBeenCalled();
  await act(async () => {
    finish();
    expect(await pending).toBe(true);
  });
  expect(retire).toHaveBeenCalledTimes(1);
  expect(onComplete).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(["projects", "1"])).toBeUndefined();
  expect(client.getQueryData(["project", "1", "1"])).toBeUndefined();
  expect(result.current.error).toBe("");
  expect(client.getMutationCache().getAll()[0].state.variables).toBeUndefined();
});

it("空のパスワードまたは未認証では退会APIを送信しない", async () => {
  const { result } = setup();
  await act(async () => { expect(await result.current.submit("")).toBe(false); });
  act(() => useStore.getState().setUser(null));
  await act(async () => { expect(await result.current.submit("password123")).toBe(false); });
  expect(retire).not.toHaveBeenCalled();
});

it("退会受付と同時に別利用者へ切り替わった場合は新利用者のキャッシュを消さない", async () => {
  const { result, client, onComplete } = setup();
  vi.mocked(retire).mockImplementationOnce(async () => { useStore.getState().setUser({ id: "2", name: "利用者2", email: "two@example.com" }); });
  client.setQueryData(["projects", "2"], ["new"]);
  await act(async () => { expect(await result.current.submit("password123")).toBe(true); });
  expect(client.getQueryData(["projects", "2"])).toEqual(["new"]);
  expect(useStore.getState().user?.id).toBe("2"); expect(onComplete).not.toHaveBeenCalled();
});

it("消費済みの退会Mutationはパスワードを再送できない", async () => {
  vi.mocked(retire).mockRejectedValueOnce(new Error("通信失敗"));
  const { result, client, onComplete } = setup();
  await act(async () => { expect(await result.current.submit("password123")).toBe(false); });
  const mutation = client.getMutationCache().getAll()[0];
  expect(mutation.state.variables).toBeUndefined();
  await act(async () => { await expect(mutation.execute(undefined)).rejects.toThrow("退会情報がありません"); });
  expect(retire).toHaveBeenCalledOnce();
  expect(useStore.getState().user?.id).toBe("1");
  expect(onComplete).not.toHaveBeenCalled();
});
