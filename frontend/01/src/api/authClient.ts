import {
  acceptSession,
  authHttp,
  checkEpoch,
  clearSession,
  csrfToken,
  notifySessionChanged,
  restoreSession,
  sessionEpoch,
  sessionHttp,
  sessionHttpLocked,
  withAuthLock,
} from "../auth/session";
import type { Config, LoginInput, SignupInput, User } from "../types/auth";
import { parseAuthView, parseUser } from "./authParser";
import { http } from "./client";
import { invalidResponse, nat, record } from "./parse";

//アプリの情報を取得
export async function getConfig(): Promise<Config> {
  const v = record(await http("/config", "GET"));
  const stage = nat(v.stage);
  const minPassword = nat(v.min_password);
  if (stage === 0 || minPassword === 0)
    throw invalidResponse("構成を確認できません");

  return {
    stage,
    min_password: minPassword,
    storage_origin:
      typeof v.storage_origin === "string" ? v.storage_origin : "",
    saves: v.saves === true,
    reads: v.reads === true,
  };
}

//1. バックエンドの認証応答が正しいか検証。
//2. Access Tokenをメモリ上に保存。
//3. ユーザー情報をZustandへ反映。
function authenticate(
  path: "/signup" | "/login",
  body: LoginInput | SignupInput,
): Promise<User> {
  return withAuthLock(async () => {
    const epoch = sessionEpoch();
    const csrf = await csrfToken();
    checkEpoch(epoch);
    const startedAt = Date.now();
    const result = await authHttp(path, "POST", { body, csrf });
    //認証結果を検証
    const current = acceptSession(parseAuthView(result), epoch, startedAt);
    notifySessionChanged();
    return current;
  });
}

//会員登録
export function signUp(input: SignupInput): Promise<User> {
  return authenticate("/signup", input);
}

//ログイン
export function login(input: LoginInput): Promise<User> {
  return authenticate("/login", input);
}

//ログイン状態を復元する。Access TokenはZustandや永続ストレージへ保存しない。
export function restore(): Promise<User | null> {
  return restoreSession();
}

//ログイン中のユーザー情報を取得する。
export async function me(): Promise<User> {
  return parseUser(record(await sessionHttp("/me", "GET")).user);
}

//ログアウトAPIを実行する。
export async function logoutAll(): Promise<void> {
  const epoch = sessionEpoch();
  await withAuthLock(async () => {
    // ロック待機中の利用者変更を検知する。別の利用者をログアウトさせない。
    checkEpoch(epoch);
    await sessionHttpLocked("/logout", "POST", undefined, 204);
    checkEpoch(epoch);
    clearSession(true);
  });
}

//退会後にセッションを破棄して別タブも。
export async function retire(password: string): Promise<void> {
  const epoch = sessionEpoch();
  await withAuthLock(async () => {
    // ロックの待機中にログイン状態が変わった場合は、別の利用者を退会させない。
    checkEpoch(epoch);
    //他の認証操作との競合を防ぐ
    //認証セッションを使用してAPI通信を行う
    const response = await sessionHttpLocked("/me", "DELETE", {
      password,
      confirm: true,
    });
    checkEpoch(epoch);
    if (record(response).status !== "deleting")
      //退会が受理されたか確認
      throw invalidResponse("退会受付を確認できません");
    clearSession(true);
  });
}
