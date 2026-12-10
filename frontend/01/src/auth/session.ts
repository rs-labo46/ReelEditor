import { http, type Method, type RequestOptions } from "../api/client";
import { ApiError } from "../api/errors";
import { invalidResponse, record, str } from "../api/parse";
import useStore from "../store";
import type { AuthView, User } from "../types/auth";

type Session = { access: string; expiresAt: number; user: User }; //API認証に使用するAccess TokenとAccess Tokenの有効期限とログイン中のユーザー情報

//ログイン情報の管理
const state: {
  session: Session | null; //ログイン中のAccess TokenとUser情報
  csrf: string;
  epoch: number; //ログイン状態が変更された時の番号
  channel: BroadcastChannel | null; //別タブとのログイン状態の連携
} = { session: null, csrf: "", epoch: 0, channel: null };

let restoreInFlight: Promise<User | null> | null = null;
const lockName = "reeleditor-auth";

export function sessionEpoch(): number {
  return state.epoch;
}

export function checkEpoch(epoch: number): void {
  if (epoch !== state.epoch)
    throw new ApiError(
      { kind: "SESSION_CHANGED" },
      "ログイン状態が変更されました",
    );
}

//別タブと認証状態を共有する
export function setupChannel(): void {
  if (state.channel !== null || typeof BroadcastChannel === "undefined") return;
  state.channel = new BroadcastChannel(lockName);
  state.channel.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (event.data === "invalidate") clearSession(false);
  });
}

export function notifySessionChanged(): void {
  setupChannel();
  state.channel?.postMessage("invalidate");
}

//clearSessionの処理:epochを増やすことで、以前のログイン状態で開始した非同期処理の結果を受け入れないように。通知するだけではバックエンドのトークンは失効しない。それはバックで。
export function clearSession(broadcast: boolean): void {
  state.epoch++;
  state.session = null;
  state.csrf = "";
  useStore.getState().setUser(null);
  if (broadcast) notifySessionChanged();
}

//ログイン成功時の認証情報を保持
export function acceptSession(auth: AuthView, epoch: number): User {
  checkEpoch(epoch);
  //同じ利用者が再認証した場合も、以前の認証情報で始めた通信を無効にする。
  state.epoch++;
  //Access Tokenをメモリ上に保存。
  state.session = {
    access: auth.access_token,
    expiresAt: Date.now() + auth.expires_in * 1000,
    user: auth.user,
  };
  //ユーザー情報をZustandへ反映。
  useStore.getState().setUser(auth.user);
  return auth.user;
}

//同時に認証処理を実行させない
export async function withAuthLock<T>(action: () => Promise<T>): Promise<T> {
  //navigator.locks同じ名前のロックを使う処理を順番に実行するブラウザの機能
  if (typeof navigator === "undefined" || !navigator.locks) {
    throw new ApiError(
      { kind: "UNSUPPORTED_BROWSER" },
      "安全なログイン更新機能に対応したChromeまたはEdgeを使用してください",
    );
  }
  return navigator.locks.request(lockName, action);
}

//同時に起動したログイン復元処理では、同じPromiseを共有する。
//navigator.locks単独では重複通信を防げない。
export function restoreSession(
  refresh: () => Promise<User | null>,
): Promise<User | null> {
  setupChannel();
  //すでに有効なセッションを復元済みなら再発行を要求しない。
  if (state.session && state.session.expiresAt > Date.now() + 30_000)
    return Promise.resolve(state.session.user);

  if (!restoreInFlight) {
    restoreInFlight = withAuthLock(refresh).finally(() => {
      restoreInFlight = null;
    });
  }
  return restoreInFlight;
}

//拒否された確認値だけを破棄する。次の操作で新しい値を取得する。
export function discardCsrfToken(rejected: string): void {
  if (state.csrf === rejected) state.csrf = "";
}

// 複数のリクエストで同時に拒否されても、同じログイン状態なら取得を1回にまとめる。
let pendingCsrf: { epoch: number; token: Promise<string> } | undefined;

export async function csrfToken(): Promise<string> {
  if (state.csrf) return state.csrf;
  const epoch = sessionEpoch();
  if (pendingCsrf?.epoch === epoch) return pendingCsrf.token;
  const token = fetchCsrf(epoch);
  pendingCsrf = { epoch, token };
  try {
    return await token;
  } finally {
    if (pendingCsrf?.token === token) pendingCsrf = undefined;
  }
}

//CSRFトークンを取得する。
async function fetchCsrf(epoch: number): Promise<string> {
  const token = str(record(await http("/csrf", "GET")).csrf_token);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token))
    throw invalidResponse("CSRF確認値が不正です");
  checkEpoch(epoch);
  state.csrf = token;
  return token;
}

// 認証に関わる通信だけ、開始時のログイン状態をエラーに紐づける。
export async function authHttp(
  path: string,
  method: Method,
  options: RequestOptions,
): Promise<unknown> {
  const epoch = sessionEpoch();
  try {
    return await http(path, method, options);
  } catch (cause: unknown) {
    checkEpoch(epoch);
    if (cause instanceof ApiError) {
      cause.requestSession = { epoch, authenticated: Boolean(options.access) };
      if (cause.status === 403 && cause.code === "CSRF_INVALID" && options.csrf)
        discardCsrfToken(options.csrf);
    }
    throw cause;
  }
}

export async function sessionHttp(
  path: string,
  method: Method,
  body?: object,
  signal?: AbortSignal,
): Promise<unknown> {
  const session = state.session;
  if (!session)
    throw new ApiError({ kind: "AUTH_REQUIRED" }, "ログインが必要です");

  const epoch = sessionEpoch();
  //csrfの確認
  const csrf = method === "GET" ? undefined : await csrfToken();
  checkEpoch(epoch);
  const response = await authHttp(path, method, {
    body,
    access: session.access,
    csrf,
    signal,
  });
  checkEpoch(epoch);
  return response;
}
