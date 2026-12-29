// @vitest-environment jsdom
import { MemoryRouter } from "react-router-dom";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, ProjectList } from "../src/types/project";
import * as project from "../src/api/projectClient";
import Projects from "../src/components/Projects";
import useStore from "../src/store";

//画面の操作とReact Queryの連携を検証する。API通信だけモックする。
vi.mock("../src/api/projectClient", () => ({
  list: vi.fn(),
  detail: vi.fn(),
  create: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
}));

const sample: Project = {
  id: "1",
  name: "旅行リール",
  version: "1",
  source_count: 0,
  clip_count: 0,
};
const list: ProjectList = {
  projects: [sample],
  used_slots: 1,
  deleting_count: 0,
  limit: 2,
};
const clients: QueryClient[] = [];

//毎回独立したReact Queryのキャッシュで画面を表示する。
function renderProjects() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <Projects />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("crypto", { randomUUID: () => "screen-test-create-key" });
  useStore
    .getState()
    .setUser({ id: "1", name: "利用者1", email: "one@example.com" });
  vi.mocked(project.list).mockResolvedValue(list);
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useStore.getState().setUser(null);
});

describe("Projects画面", () => {
  it("一覧取得中はLoadingを表示する", () => {
    vi.mocked(project.list).mockReturnValue(new Promise<ProjectList>(() => {}));
    renderProjects();
    expect(screen.getByRole("status").textContent).toContain("読み込み中");
  });

  it("一覧にプロジェクト名と使用枠を表示する", async () => {
    renderProjects();
    expect(await screen.findByText("旅行リール")).toBeTruthy();
    expect(screen.getByText("1 / 2 件")).toBeTruthy();
    expect(screen.getByRole("button", { name: "詳細を見る" })).toBeTruthy();
  });

  it("詳細を見る操作で1件取得して素材数・クリップ数を表示する", async () => {
    renderProjects();
    fireEvent.click(await screen.findByRole("button", { name: "詳細を見る" }));
    const detail = await screen.findByRole("region", {
      name: "プロジェクト詳細",
    });
    await waitFor(() => expect(project.detail).toHaveBeenCalledWith("1"));
    expect(within(detail).getByText("版番号")).toBeTruthy();
    expect(within(detail).getByText("素材")).toBeTruthy();
    expect(within(detail).getByText("クリップ")).toBeTruthy();
    expect(within(detail).getAllByText("0 件")).toHaveLength(2);
  });

  it("入力した名前で新しいプロジェクトを作成する", async () => {
    renderProjects();
    await screen.findByText("旅行リール");
    fireEvent.change(screen.getByPlaceholderText("例：旅行リール"), {
      target: { value: "新規動画" },
    });
    fireEvent.click(screen.getByRole("button", { name: "+ 作成する" }));
    await waitFor(() =>
      expect(project.create).toHaveBeenCalledWith(
        "新規動画",
        "screen-test-create-key",
      ),
    );
    await waitFor(() =>
      expect(screen.getByPlaceholderText("例：旅行リール")).toHaveProperty(
        "value",
        "",
      ),
    );
  });

  it("最大2件に到達すると作成ボタンを無効にする", async () => {
    vi.mocked(project.list).mockResolvedValueOnce({
      ...list,
      projects: [sample, { ...sample, id: "2", name: "別の動画" }],
      used_slots: 2,
    });
    renderProjects();
    expect(await screen.findByText("2 / 2 件")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("例：旅行リール"), {
      target: { value: "3件目" },
    });
    expect(screen.getByRole("button", { name: "+ 作成する" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(project.create).not.toHaveBeenCalled();
  });

  it("名前変更操作で版番号を渡して更新する", async () => {
    vi.spyOn(window, "prompt").mockReturnValue("変更後");
    renderProjects();
    fireEvent.click(await screen.findByRole("button", { name: "名前変更" }));
    await waitFor(() =>
      expect(project.rename).toHaveBeenCalledWith("1", "1", "変更後"),
    );
  });

  it("確認ダイアログで許可したときだけ削除する", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderProjects();
    const button = await screen.findByRole("button", { name: "削除" });
    fireEvent.click(button);
    expect(project.remove).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(button);
    await waitFor(() => expect(project.remove).toHaveBeenCalledWith("1", "1", true));
  });

  it("取得失敗時はエラーと一覧の再取得ボタンを表示する", async () => {
    vi.mocked(project.list).mockRejectedValueOnce(
      new Error("一覧を取得できません"),
    );
    renderProjects();
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "一覧を取得できません",
    );
    fireEvent.click(screen.getByRole("button", { name: "一覧を再取得" }));
    await waitFor(() => expect(project.list).toHaveBeenCalledTimes(2));
  });

  it("詳細取得失敗時は詳細画面内にエラーを表示する", async () => {
    vi.mocked(project.detail).mockRejectedValueOnce(
      new Error("詳細を取得できません"),
    );
    renderProjects();
    fireEvent.click(await screen.findByRole("button", { name: "詳細を見る" }));
    const detail = await screen.findByRole("region", {
      name: "プロジェクト詳細",
    });
    await waitFor(() =>
      expect(within(detail).getByRole("alert").textContent).toContain(
        "詳細を取得できません",
      ),
    );
  });
});

it("詳細表示中のプロジェクトを削除したら詳細を閉じる", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  renderProjects(); fireEvent.click(await screen.findByRole("button", { name: "詳細を見る" }));
  await screen.findByRole("region", { name: "プロジェクト詳細" });
  vi.mocked(project.list).mockResolvedValue({ ...list, projects: [], used_slots: 0 });
  fireEvent.click(screen.getByRole("button", { name: "削除" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "プロジェクト詳細" })).toBeNull());
  expect(project.remove).toHaveBeenCalledExactlyOnceWith("1", "1", true);
});
it.each([null, "   "])("名前変更を取り消すか空白の場合は通信しない: %s", async value => {
  vi.spyOn(window, "prompt").mockReturnValue(value);
  renderProjects(); fireEvent.click(await screen.findByRole("button", { name: "名前変更" }));
  expect(project.rename).not.toHaveBeenCalled();
});
it("作成に失敗した場合は入力を残し再操作できる", async () => {
  vi.mocked(project.create).mockRejectedValueOnce(new Error("作成失敗"));
  renderProjects(); await screen.findByText("旅行リール");
  const input = screen.getByPlaceholderText("例：旅行リール");
  fireEvent.change(input, { target: { value: "新規動画" } });
  fireEvent.click(screen.getByRole("button", { name: "+ 作成する" }));
  expect((await screen.findByRole("alert")).textContent).toBe("作成失敗");
  expect(input).toHaveProperty("value", "新規動画");
});
it.each(["rename", "remove"] as const)("%sに失敗した場合は一覧を維持してエラーを表示する", async method => {
  vi.mocked(project[method]).mockRejectedValueOnce(new Error("更新失敗"));
  vi.spyOn(window, "prompt").mockReturnValue("変更後"); vi.spyOn(window, "confirm").mockReturnValue(true);
  renderProjects(); fireEvent.click(await screen.findByRole("button", { name: method === "rename" ? "名前変更" : "削除" }));
  expect((await screen.findByRole("alert")).textContent).toBe("更新失敗");
  expect(screen.getByText("旅行リール")).toBeTruthy();
});

it("編集中のプロジェクトを識別し、詳細を閉じても現在の編集を示す", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); clients.push(client);
  render(<MemoryRouter><QueryClientProvider client={client}><Projects activeId="1" /></QueryClientProvider></MemoryRouter>);
  await screen.findByText("編集中");
  fireEvent.click(screen.getByRole("button", { name: "詳細を見る" }));
  await screen.findByRole("region", { name: "プロジェクト詳細" });
  await waitFor(() => expect(project.detail).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "詳細を閉じる" }));
  expect(screen.queryByRole("region", { name: "プロジェクト詳細" })).toBeNull();
  expect(screen.getByText("編集中")).toBeTruthy();
  expect(project.detail).toHaveBeenCalledOnce();
});

it("動画入りの編集中プロジェクトは確認後のみ削除し、成功後に通知する", async () => {
  const full = { ...sample, source_count: 1, clip_count: 1 };
  vi.mocked(project.list).mockResolvedValue({ ...list, projects: [full] });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const onDeleted = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); clients.push(client);
  render(<MemoryRouter><QueryClientProvider client={client}><Projects activeId="1" onDeleted={onDeleted} /></QueryClientProvider></MemoryRouter>);
  const button = await screen.findByRole("button", { name: "削除" });
  fireEvent.click(button);
  expect(confirm.mock.calls[0][0]).toContain("未保存の変更");
  expect(project.remove).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  vi.mocked(project.remove).mockRejectedValueOnce(new Error("削除失敗"));
  fireEvent.click(button);
  await screen.findByText("削除失敗");
  expect(onDeleted).not.toHaveBeenCalled();
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  fireEvent.click(button);
  await waitFor(() => expect(onDeleted).toHaveBeenCalledExactlyOnceWith("1"));
  expect(project.remove).toHaveBeenLastCalledWith("1", "1", true);
});
