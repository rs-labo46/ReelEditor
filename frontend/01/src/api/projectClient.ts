import { projectHttp } from "./client";
export type Project = {
  id: string;
  name: string;
  version: string;
  source_count: number;
  clip_count: number;
};
export type ProjectList = {
  projects: Project[];
  used_slots: number;
  deleting_count: number;
  limit: number;
};

//オブジェクトの確認
function record(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== "object" || Array.isArray(x))
    throw new Error("API応答が不正です");
  return x as Record<string, unknown>;
}

//文字列の確認
function str(x: unknown): string {
  if (typeof x !== "string") throw new Error("API応答に不足があります");
  return x;
}
//0以上の整数
function num(x: unknown): number {
  if (typeof x !== "number" || !Number.isSafeInteger(x) || x < 0)
    throw new Error("API応答が不正です");
  return x;
}

// API応答をProjectへ変換
function project(x: unknown): Project {
  const v = record(x);
  return {
    id: str(v.id),
    name: str(v.name),
    version: str(v.version),
    source_count: num(v.source_count),
    clip_count: num(v.clip_count),
  };
}

//プロジェクトの一覧取得
export async function list(): Promise<ProjectList> {
  const r = record(await projectHttp("/projects", "GET"));
  if (!Array.isArray(r.projects)) throw new Error("一覧形式が不正です");
  return {
    projects: r.projects.map(project),
    used_slots: num(r.used_slots),
    deleting_count: num(r.deleting_count),
    limit: num(r.limit),
  };
}
//指定したプロジェクトの詳細を取得する
export async function detail(id: string): Promise<Project> {
  //プロジェクトIDが空文字列の場合は処理を拒否する
  if (!id.trim()) {
    throw new Error("プロジェクトIDが不正です");
  }

  //プロジェクトIDをURL用に変換してGETする
  const r = record(
    await projectHttp(`/projects/${encodeURIComponent(id)}`, "GET"),
  );

  //取得したデータをProject型として検証する
  return project(r.project);
}

//新規作成
export async function create(name: string, key: string): Promise<Project> {
  return project(
    record(await projectHttp("/projects", "POST", { name, create_key: key }))
      .project,
  );
}

//名前変更
export async function rename(
  id: string,
  version: string,
  name: string,
): Promise<Project> {
  return project(
    record(await projectHttp("/projects/" + id, "PATCH", { name, version }))
      .project,
  );
}

//削除
export async function remove(id: string, version: string): Promise<void> {
  await projectHttp("/projects/" + id, "DELETE", { version });
}
