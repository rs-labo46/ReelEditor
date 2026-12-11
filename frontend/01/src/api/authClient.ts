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
  withAuthLock,
} from "../auth/session";
import type {
  AuthView,
  Config,
  LoginInput,
  SignupInput,
  User,
} from "../types/auth";
import { http } from "./client";
import { ApiError } from "./errors";
import { invalidResponse, nat, record, str } from "./parse";

//バックエンドから受け取ったデータが、想定した形式か
function user(value: unknown): User {
  const v = record(value);
  const id = str(v.id);
  if (!/^[1-9][0-9]*$/.test(id))
    throw invalidResponse("利用者IDの形式が不正です");
  return { id, name: str(v.name), email: str(v.email) };
}

function authView(value: unknown): AuthView {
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
    user: user(v.user),
  };
}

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
    const result = await authHttp(path, "POST", { body, csrf });
    //認証結果を検証
    const current = acceptSession(authView(result), epoch);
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
  return restoreSession(async () => {
    const epoch = sessionEpoch();
    try {
      const csrf = await csrfToken();
      checkEpoch(epoch);
      return acceptSession(
        authView(await authHttp("/refresh", "POST", { csrf })),
        epoch,
      );
    } catch (cause: unknown) {
      if (epoch !== sessionEpoch()) return null;
      if (cause instanceof ApiError && cause.status === 401) {
        clearSession(false);
        return null;
      }
      throw cause;
    }
  });
}

//ログイン中のユーザー情報を取得する。
export async function me(): Promise<User> {
  return user(record(await sessionHttp("/me", "GET")).user);
}

//ログアウトAPIを実行する。
export async function logoutAll(): Promise<void> {
  await withAuthLock(async () => {
    try {
      await sessionHttp("/logout", "POST");
    } catch (cause: unknown) {
      if (cause instanceof ApiError && cause.kind === "AUTH_REQUIRED") return;
      throw cause;
    }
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
    const response = await sessionHttp(
      "/me",
      "DELETE",
      { password, confirm: true },
      undefined,
    );
    if (record(response).status !== "deleting")
      //退会が受理されたか確認
      throw invalidResponse("退会受付を確認できません");
    clearSession(true);
  });
}
