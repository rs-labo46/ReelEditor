// @vitest-environment jsdom
import { MemoryRouter } from "react-router-dom";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { useProject, useProjects } from "../src/hooks/useProjects";
import type { Project, ProjectList } from "../src/types/project";
import * as project from "../src/api/projectClient";
import useStore from "../src/store";
import * as errors from "../src/hooks/useErrors";

//APIの戻り値だけをモックし、React QueryとZustandの動作は本物を使用する。
vi.mock("../src/api/projectClient", () => ({
  list: vi.fn(),
  detail: vi.fn(),
  create: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
}));

//テストで共通使用する正常なProjectと一覧を定義する。
const sample: Project = {
  id: "1",
  name: "旅行リール",
  version: "1",
  source_count: 0,
  clip_count: 0,
};
const items: ProjectList = {
  projects: [sample],
  used_slots: 1,
  deleting_count: 0,
  limit: 2,
};

const clients: QueryClient[] = [];

//React Queryのキャッシュがテスト間で共有されないようにする。
function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  return {
    client,
    wrapper: ({ children }: { children: ReactNode }) => (
      <MemoryRouter>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </MemoryRouter>
    ),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("crypto", { randomUUID: () => "test-create-unique-key" });
  useStore
    .getState()
    .setUser({ id: "1", name: "利用者1", email: "one@example.com" });
  vi.mocked(project.list).mockResolvedValue(items);
  vi.mocked(project.detail).mockResolvedValue(sample);
  vi.mocked(project.create).mockResolvedValue(sample);
  vi.mocked(project.rename).mockResolvedValue({
    ...sample,
    name: "変更後",
    version: "2",
  });
  vi.mocked(project.remove).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  useStore.getState().setUser(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useProjects / useProject", () => {
  it("ログイン中は一覧を取得してReact Queryのキャッシュに保存する", async () => {
    const { wrapper, client } = createWrapper();
    const { result } = renderHook(() => useProjects(), { wrapper });
    await waitFor(() => expect(result.current.items).toEqual(items));
    expect(project.list).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(["projects", "1"])).toEqual(items);
  });

  it("ゲストの場合は一覧APIを呼び出さない", async () => {
    useStore.getState().setUser(null);
    const { wrapper } = createWrapper();
    renderHook(() => useProjects(), { wrapper });
    expect(project.list).not.toHaveBeenCalled();
  });

  it("作成成功後に一覧を再取得する", async () => {
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useProjects(), { wrapper });
    await waitFor(() => expect(result.current.items).toEqual(items));
    await act(async () => {
      await result.current.create("旅行リール");
    });
    expect(project.create).toHaveBeenCalledWith(
      "旅行リール",
      "test-create-unique-key",
    );
    await waitFor(() => expect(project.list).toHaveBeenCalledTimes(2));
  });

  it("通信失敗後に同じ名前で作成を再試行すると作成キーを再利用する", async () => {
    vi.mocked(project.create)
      .mockRejectedValueOnce(new Error("通信失敗"))
      .mockResolvedValueOnce(sample);
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useProjects(), { wrapper });
    await waitFor(() => expect(result.current.items).toEqual(items));
    await act(async () => {
      await expect(result.current.create("旅行リール")).rejects.toThrow(
        "通信失敗",
      );
    });
    await act(async () => {
      await result.current.create("旅行リール");
    });
    const calls = vi.mocked(project.create).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][1]).toBe(calls[1][1]);
  });

  it("名前変更成功時に一覧と詳細のキャッシュを無効化する", async () => {
    const { wrapper, client } = createWrapper();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useProjects(), { wrapper });
    await waitFor(() => expect(result.current.items).toEqual(items));
    await act(async () => {
      await result.current.rename("1", "1", "変更後");
    });
    expect(project.rename).toHaveBeenCalledWith("1", "1", "変更後");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["projects", "1"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["project", "1"] });
  });

  it("削除成功時に一覧と詳細のキャッシュを無効化する", async () => {
    const { wrapper, client } = createWrapper();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useProjects(), { wrapper });
    await waitFor(() => expect(result.current.items).toEqual(items));
    await act(async () => {
      await result.current.remove("1", "1");
    });
    expect(project.remove).toHaveBeenCalledWith("1", "1");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["projects", "1"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["project", "1"] });
  });

  it("詳細IDが未選択の場合は通信せず、選択後に詳細取得する", async () => {
    const { wrapper } = createWrapper();
    const { result, rerender } = renderHook(
      ({ id }: { id: string | null }) => useProject(id),
      { initialProps: { id: null } as { id: string | null }, wrapper },
    );
    expect(project.detail).not.toHaveBeenCalled();
    rerender({ id: "1" });
    await waitFor(() => expect(result.current.data).toEqual(sample));
    expect(project.detail).toHaveBeenCalledWith("1");
  });

  it("ユーザーを切り替えた場合はキャッシュを別のキーで管理する", async () => {
    const { wrapper, client } = createWrapper();
    const { result } = renderHook(() => useProjects(), { wrapper });
    await waitFor(() => expect(result.current.items).toEqual(items));
    act(() => {
      useStore
        .getState()
        .setUser({ id: "2", name: "利用者2", email: "two@example.com" });
    });
    await waitFor(() =>
      expect(client.getQueryData(["projects", "2"])).toEqual(items),
    );
    expect(client.getQueryData(["projects", "1"])).toEqual(items);
    expect(project.list).toHaveBeenCalledTimes(2);
  });

  it("作成・名前変更・削除の失敗をonErrorで一度ずつ処理し、成功後は消す", async () => {
    const cause = new Error("APIエラー");
    const handle = vi.fn(async () => "共通処理済み");
    vi.spyOn(errors, "useError").mockReturnValue({
      switchErrorHandling: handle,
    });
    vi.mocked(project.create).mockRejectedValueOnce(cause);
    vi.mocked(project.rename).mockRejectedValueOnce(cause);
    vi.mocked(project.remove).mockRejectedValueOnce(cause);
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useProjects(), { wrapper });
    await waitFor(() => expect(result.current.items).toEqual(items));
    await act(async () => {
      await expect(result.current.create("旅行リール")).rejects.toBe(cause);
    });
    expect(handle).toHaveBeenCalledTimes(1);
    expect(result.current.error?.message).toBe("共通処理済み");
    await act(async () => {
      await expect(result.current.rename("1", "1", "変更後")).rejects.toBe(
        cause,
      );
    });
    expect(handle).toHaveBeenCalledTimes(2);
    await act(async () => {
      await expect(result.current.remove("1", "1")).rejects.toBe(cause);
    });
    expect(handle).toHaveBeenCalledTimes(3);
    expect(result.current.error?.message).toBe("共通処理済み");
    await act(async () => {
      await result.current.create("旅行リール");
    });
    expect(result.current.error).toBeNull();
    expect(handle).toHaveBeenCalledTimes(3);
  });

  it("利用者変更後に以前のMutationのエラーを表示しない", async () => {
    const handle = vi.fn(async () => "古いエラー");
    vi.spyOn(errors, "useError").mockReturnValue({
      switchErrorHandling: handle,
    });
    let reject: (cause: Error) => void = () => {};
    vi.mocked(project.create).mockImplementationOnce(
      () =>
        new Promise<Project>((_, fail) => {
          reject = fail;
        }),
    );
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useProjects(), { wrapper });
    await waitFor(() => expect(result.current.items).toEqual(items));
    let pending: Promise<unknown> = Promise.resolve();
    act(() => {
      pending = result.current.create("旅行リール").catch(() => {});
    });
    await waitFor(() => expect(project.create).toHaveBeenCalledTimes(1));
    act(() => {
      useStore
        .getState()
        .setUser({ id: "2", name: "利用者2", email: "two@example.com" });
    });
    await act(async () => {
      reject(new Error("古いエラー"));
      await pending;
    });
    expect(handle).not.toHaveBeenCalled();
    expect(result.current.error).toBeNull();
  });
});
