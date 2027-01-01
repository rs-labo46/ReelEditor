// @vitest-environment jsdom
import { MemoryRouter } from "react-router-dom";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import useAuth from "../src/hooks/useAuth";
import useStore from "../src/store";
import * as api from "../src/api/authClient";
import * as errors from "../src/hooks/useErrors";

// APIレスポンスとZustandへの反映を独立して確認する。
// 本物のAccess Token/パスワードはテストのStateには保持しない。
vi.mock("../src/api/authClient", () => ({
  getConfig: vi.fn(async () => ({ stage: 1, min_password: 8 })),
  restore: vi.fn(async () => null),
  signUp: vi.fn(async () => null),
  login: vi.fn(async () => null),
  logoutAll: vi.fn(async () => undefined),
}));

function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    client,
    wrapper: ({ children }: { children: ReactNode }) => (
      <MemoryRouter>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </MemoryRouter>
    ),
  };
}

describe("useAuth", () => {
  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => {
    vi.clearAllMocks();
    useStore.getState().setUser(null);
  });

  it("起動後に設定を取得し、ログイン復元が完了する", async () => {
    const { client, wrapper } = createWrapper();
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.checking).toBe(false));
    expect(api.getConfig).toHaveBeenCalledTimes(1);
    expect(api.restore).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(["app", "config"])).toEqual({
      stage: 1,
      min_password: 8,
    });
    expect(result.current.minPassword).toBe(8);
    client.clear();
  });

  it("ログインMutationが完了したら通知が更新される", async () => {
    const { client, wrapper } = createWrapper();
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.checking).toBe(false));
    await act(async () => {
      const ok = await result.current.login({
        email: "demo@example.com",
        password: "password123",
      });
      expect(ok).toBe(true);
    });
    expect(api.login).toHaveBeenCalledTimes(1);
    expect(result.current.notice).toBe("ログインしました");
    expect(
      client
        .getMutationCache()
        .getAll()
        .some((mutation) => mutation.state.status === "success"),
    ).toBe(true);
    client.clear();
  });

  it("ログイン失敗を起動時復元エラーとして扱わない", async () => {
    const { wrapper, client } = createWrapper();
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.checking).toBe(false));
    vi.mocked(api.login).mockRejectedValueOnce(new Error("ログインできません"));
    await act(async () => {
      const ok = await result.current.login({
        email: "demo@example.com",
        password: "wrong",
      });
      expect(ok).toBe(false);
    });
    expect(result.current.error).toBe("ログインできません");
    expect(result.current.restoreError).toBe(false);
    client.clear();
  });

  it("Mutation失敗時はonErrorだけで共通処理し、認証情報をvariablesに残さない", async () => {
    const cause = new Error("認証エラー");
    const handle = vi.fn(async () => "共通処理済み");
    vi.spyOn(errors, "useError").mockReturnValue({
      switchErrorHandling: handle,
    });
    vi.mocked(api.login).mockRejectedValueOnce(cause);
    vi.mocked(api.signUp).mockRejectedValueOnce(cause);
    vi.mocked(api.logoutAll).mockRejectedValueOnce(cause);
    const { wrapper, client } = createWrapper();
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.checking).toBe(false));
    await act(async () => {
      expect(
        await result.current.login({
          email: "demo@example.com",
          password: "wrong",
        }),
      ).toBe(false);
    });
    expect(handle).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe("共通処理済み");
    await act(async () => {
      expect(
        await result.current.signUp({
          name: "demo",
          email: "demo@example.com",
          password: "wrong",
        }),
      ).toBe(false);
    });
    expect(handle).toHaveBeenCalledTimes(2);
    await act(async () => {
      await result.current.logout();
    });
    expect(handle).toHaveBeenCalledTimes(3);
    expect(result.current.restoreError).toBe(false);
    expect(client.getMutationCache().getAll()).toHaveLength(3);
    expect(
      client
        .getMutationCache()
        .getAll()
        .every((m) => m.state.variables === undefined),
    ).toBe(true);
    client.clear();
  });
});

it("登録・ログアウト成功時に前利用者のキャッシュを消す", async () => {
  vi.mocked(api.signUp).mockResolvedValueOnce({ id: "1", name: "demo", email: "demo@example.com" });
  const { client, wrapper } = createWrapper();
  const { result, unmount } = renderHook(useAuth, { wrapper });
  await waitFor(() => expect(result.current.checking).toBe(false));
  client.setQueryData(["projects"], ["old"]);
  client.setQueryData(["project", "1"], { id: "1" });
  await act(async () => {
    expect(await result.current.signUp({ name: "demo", email: "demo@example.com", password: "password123" })).toBe(true);
  });
  expect(result.current.notice).toBe("登録が完了し、自動ログインしました");
  expect(client.getQueryData(["projects"])).toBeUndefined();
  expect(client.getQueryData(["project", "1"])).toBeUndefined();
  client.setQueryData(["projects"], ["new"]);
  await act(async () => { await result.current.logout(); });
  expect(result.current.notice).toBe("全端末からログアウトしました");
  expect(client.getQueryData(["projects"])).toBeUndefined();
  unmount(); client.clear();
});
it("起動時の復元失敗を表示し、再確認で復帰する", async () => {
  vi.mocked(api.restore).mockRejectedValueOnce(new Error("復元失敗"));
  const { wrapper, client } = createWrapper();
  const { result, unmount } = renderHook(useAuth, { wrapper });
  await waitFor(() => expect(result.current.checking).toBe(false));
  expect(result.current.restoreError).toBe(true);
  expect(result.current.error).toBe("復元失敗");
  await act(async () => { await result.current.retry(); });
  expect(result.current.checking).toBe(false);
  expect(result.current.restoreError).toBe(false);
  expect(result.current.error).toBe("");
  unmount(); client.clear();
});

it("認証復元中は登録・ログイン・ログアウトを送信しない", async () => {
  vi.clearAllMocks();
  let finish: (user: null) => void = () => {};
  vi.mocked(api.restore).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const { client, wrapper } = createWrapper();
  const { result, unmount } = renderHook(useAuth, { wrapper });
  await waitFor(() => expect(api.restore).toHaveBeenCalledOnce());
  expect(result.current.checking).toBe(true);
  const input = { email: "demo@example.com", password: "password123" };
  await act(async () => {
    expect(await result.current.login(input)).toBe(false);
    expect(await result.current.signUp({ ...input, name: "demo" })).toBe(false);
    await result.current.logout();
  });
  expect(api.login).not.toHaveBeenCalled();
  expect(api.signUp).not.toHaveBeenCalled();
  expect(api.logoutAll).not.toHaveBeenCalled();
  await act(async () => { finish(null); });
  await waitFor(() => expect(result.current.checking).toBe(false));
  unmount(); client.clear();
});

it("ログイン実行中の再送信を拒否し、完了後は再操作できる", async () => {
  vi.clearAllMocks();
  let finish: (user: { id: string; name: string; email: string }) => void = () => {};
  const user = { id: "1", name: "demo", email: "demo@example.com" };
  vi.mocked(api.login).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const { client, wrapper } = createWrapper();
  const { result, unmount } = renderHook(useAuth, { wrapper });
  await waitFor(() => expect(result.current.checking).toBe(false));
  const input = { email: user.email, password: "password123" };
  let pending = Promise.resolve(false);
  act(() => { pending = result.current.login(input); });
  await waitFor(() => expect(api.login).toHaveBeenCalledOnce());
  expect(await result.current.login(input)).toBe(false);
  await act(async () => { finish(user); expect(await pending).toBe(true); });
  expect(api.login).toHaveBeenCalledOnce();
  vi.mocked(api.login).mockResolvedValueOnce(user);
  await act(async () => { expect(await result.current.login(input)).toBe(true); });
  expect(api.login).toHaveBeenCalledTimes(2);
  unmount(); client.clear();
});

it.each(["login", "signUp"] as const)("消費済みの認証Mutationは資格情報を再送できない: %s", async (method) => {
  vi.clearAllMocks();
  const { wrapper, client } = createWrapper();
  const { result, unmount } = renderHook(useAuth, { wrapper });
  await waitFor(() => expect(result.current.checking).toBe(false));
  try {
    await act(async () => {
      const input = { name: "demo", email: "demo@example.com", password: "password123" };
      expect(await result.current[method](input)).toBe(true);
    });
    const mutation = client.getMutationCache().getAll()[0];
    expect(mutation.state.variables).toBeUndefined();
    await act(async () => {
      await expect(mutation.execute(undefined)).rejects.toThrow(method === "login" ? "ログイン情報がありません" : "登録情報がありません");
    });
    expect(api[method]).toHaveBeenCalledOnce();
  } finally { unmount(); client.clear(); }
});
