import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/auth/session";
import * as projects from "../src/api/projectClient";

//通信自体は差し替え、API応答の型検証と送信内容だけを確認する。
vi.mock("../src/auth/session", () => ({ sessionHttp: vi.fn() }));

//正常なAPIレスポンスとして使用するプロジェクトを定義する。
const sample = {
  id: "1",
  name: "旅行リール",
  version: "1",
  source_count: 0,
  clip_count: 0,
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe("projectClientの入力・応答検証", () => {
  it("一覧のJSONを検証し、ProjectListとして返す", async () => {
    vi.mocked(api.sessionHttp).mockResolvedValueOnce({
      projects: [sample],
      used_slots: 1,
      deleting_count: 0,
      limit: 2,
    });
    await expect(projects.list()).resolves.toEqual({
      projects: [sample],
      used_slots: 1,
      deleting_count: 0,
      limit: 2,
    });
    expect(api.sessionHttp).toHaveBeenCalledWith("/projects", "GET");
  });

  it("一覧のprojectsが配列でなければ拒否する", async () => {
    vi.mocked(api.sessionHttp).mockResolvedValueOnce({
      projects: {},
      used_slots: 0,
      deleting_count: 0,
      limit: 2,
    });
    await expect(projects.list()).rejects.toThrow("一覧形式が不正です");
  });

  it("一覧内の数値が負数や小数なら拒否する", async () => {
    vi.mocked(api.sessionHttp).mockResolvedValueOnce({
      projects: [{ ...sample, source_count: -1 }],
      used_slots: 1,
      deleting_count: 0,
      limit: 2,
    });
    await expect(projects.list()).rejects.toThrow("API応答が不正です");
    vi.mocked(api.sessionHttp).mockResolvedValueOnce({
      projects: [],
      used_slots: 0.5,
      deleting_count: 0,
      limit: 2,
    });
    await expect(projects.list()).rejects.toThrow("API応答が不正です");
  });

  it("一覧に必須の文字列フィールドがなければ拒否する", async () => {
    vi.mocked(api.sessionHttp).mockResolvedValueOnce({
      projects: [{ ...sample, name: null }],
      used_slots: 1,
      deleting_count: 0,
      limit: 2,
    });
    await expect(projects.list()).rejects.toThrow("API応答に不足があります");
  });

  it("詳細をGETし、不正な形式なら拒否する", async () => {
    vi.mocked(api.sessionHttp).mockResolvedValueOnce({ project: sample });
    await expect(projects.detail("1")).resolves.toEqual(sample);
    expect(api.sessionHttp).toHaveBeenCalledWith("/projects/1", "GET");

    vi.mocked(api.sessionHttp).mockResolvedValueOnce({ project: [sample] });
    await expect(projects.detail("1")).rejects.toThrow("API応答が不正です");
  });

  it("詳細IDの空文字は通信前に拒否し、URLエンコードする", async () => {
    await expect(projects.detail("  ")).rejects.toThrow(
      "プロジェクトIDが不正です",
    );
    expect(api.sessionHttp).not.toHaveBeenCalled();

    vi.mocked(api.sessionHttp).mockResolvedValueOnce({ project: sample });
    await projects.detail("動画/1");
    expect(api.sessionHttp).toHaveBeenCalledWith(
      "/projects/%E5%8B%95%E7%94%BB%2F1",
      "GET",
    );
  });

  it("作成時は名前と作成キーをPOSTする", async () => {
    vi.mocked(api.sessionHttp).mockResolvedValueOnce({ project: sample });
    await expect(
      projects.create("旅行リール", "create-key-1"),
    ).resolves.toEqual(sample);
    expect(api.sessionHttp).toHaveBeenCalledWith("/projects", "POST", {
      name: "旅行リール",
      create_key: "create-key-1",
    });
  });

  it("名前変更はID・版番号・新しい名前をPATCHする", async () => {
    const updated = { ...sample, name: "変更後", version: "2" };
    vi.mocked(api.sessionHttp).mockResolvedValueOnce({ project: updated });
    await expect(projects.rename("1", "1", "変更後")).resolves.toEqual(updated);
    expect(api.sessionHttp).toHaveBeenCalledWith("/projects/1", "PATCH", {
      name: "変更後",
      version: "1",
    });
  });

  it("削除は版番号をDELETEのBodyで送る", async () => {
    vi.mocked(api.sessionHttp).mockResolvedValueOnce(null);
    await expect(projects.remove("1", "3")).resolves.toBeUndefined();
    expect(api.sessionHttp).toHaveBeenCalledWith("/projects/1", "DELETE", {
      version: "3",
    });
  });
});

it("確認済みの一括削除だけdelete_contentsを送信する", async () => {
  vi.mocked(api.sessionHttp).mockResolvedValueOnce(null);
  await projects.remove("1", "3", true);
  expect(api.sessionHttp).toHaveBeenCalledExactlyOnceWith("/projects/1", "DELETE", { version: "3", delete_contents: true });
});
