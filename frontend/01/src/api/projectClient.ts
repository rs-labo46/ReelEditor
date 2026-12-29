import { sessionHttp } from "../auth/session";
import type {
  CreateProjectInput,
  DeleteProjectInput,
  Project,
  ProjectList,
  RenameProjectInput,
} from "../types/project";

import { ApiError } from "./errors";
import { invalidResponse, nat, record } from "./parse";
import { parseProject } from "./projectParser";

//プロジェクトの一覧取得
export async function list(): Promise<ProjectList> {
  const r = record(await sessionHttp("/projects", "GET"));
  if (!Array.isArray(r.projects)) throw invalidResponse("一覧形式が不正です");
  return {
    projects: r.projects.map(parseProject),
    used_slots: nat(r.used_slots),
    deleting_count: nat(r.deleting_count),
    limit: nat(r.limit),
  };
}
function projectPath(id: string): string {
  //プロジェクトIDが空文字列の場合は処理を拒否する
  if (!id.trim() || id === "." || id === "..") {
    throw new ApiError({ kind: "INVALID_INPUT" }, "プロジェクトIDが不正です");
  }

  return `/projects/${encodeURIComponent(id)}`;
}

//指定したプロジェクトの詳細を取得する
export async function detail(id: string): Promise<Project> {
  //プロジェクトIDをURL用に変換してGETする
  //取得したデータをProject型として検証する
  return parseProject(
    record(await sessionHttp(projectPath(id), "GET")).project,
  );
}

//新規作成
export async function create(name: string, key: string): Promise<Project> {
  const body: CreateProjectInput = { name, create_key: key };
  const response = record(await sessionHttp("/projects", "POST", body));
  return parseProject(response.project);
}

//名前変更
export async function rename(
  id: string,
  version: string,
  name: string,
): Promise<Project> {
  const body: RenameProjectInput = { name, version };
  const response = record(await sessionHttp(projectPath(id), "PATCH", body));
  return parseProject(response.project);
}

//削除
export async function remove(
  id: string,
  version: string,
  deleteContents = false,
): Promise<void> {
  const body: DeleteProjectInput = deleteContents
    ? { version, delete_contents: true }
    : { version };
  await sessionHttp(projectPath(id), "DELETE", body);
}
