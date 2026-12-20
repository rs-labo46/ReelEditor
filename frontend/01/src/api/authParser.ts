import type { AuthView, User } from "../types/auth";
import { invalidResponse, record, str } from "./parse";

//バックエンドから受け取ったデータが、想定した形式か
export function parseUser(value: unknown): User {
  const v = record(value);
  const id = str(v.id);
  if (!/^[1-9][0-9]*$/.test(id))
    throw invalidResponse("利用者IDの形式が不正です");
  return { id, name: str(v.name), email: str(v.email) };
}

export function parseAuthView(value: unknown): AuthView {
  const v = record(value);
  const access = str(v.access_token);
  if (
    v.token_type !== "Bearer" ||
    v.expires_in !== 900 ||
    !/^[A-Za-z0-9_.-]{40,4096}$/.test(access)
  ) {
    throw invalidResponse("認証の応答が不正です");
  }
  return {
    access_token: access,
    token_type: v.token_type,
    expires_in: v.expires_in,
    user: parseUser(v.user),
  };
}
