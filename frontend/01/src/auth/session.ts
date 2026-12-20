import { http, type Method, type RequestOptions } from "../api/client";
import { parseAuthView } from "../api/authParser";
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
  revision: number; // 同じ利用者のAccess Token更新を識別する
  channel: BroadcastChannel | null; //別タブとのログイン状態の連携
} = { session: null, csrf: "", epoch: 0, revision: 0, channel: null };

let restoreInFlight: { epoch: number; promise: Promise<User | null> } | null =
  null;
const lockName = "reeleditor-auth";
const refreshMargin = 30_000;

export function sessionEpoch(): number {
  return state.epoch;
}

export function sessionRevision(): number {
  return state.revision;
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
  state.revision++;
  state.session = null;
  state.csrf = "";
  useStore.getState().setUser(null);
  if (broadcast) notifySessionChanged();
}

//ログイン成功時の認証情報を保持
export function acceptSession(
  auth: AuthView,
  epoch: number,
  startedAt = Date.now(),
): User {
  checkEpoch(epoch);
  //同じ利用者が再認証した場合も、以前の認証情報で始めた通信を無効にする。
  state.epoch++;
  return setSession(auth, startedAt);
}

function setSession(auth: AuthView, startedAt: number): User {
  state.revision++;
  //Access Tokenをメモリ上に保存。
  state.session = {
    access: auth.access_token,
    // 発行時刻より後になる応答受信時刻ではなく、送信前の時刻で保守的に計算。
    expiresAt: startedAt + auth.expires_in * 1000,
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
  setupChannel();
  return navigator.locks.request(lockName, action);
}

function isFresh(session: Session): boolean {
  return session.expiresAt > Date.now() + refreshMargin;
}

// Web Lockを取得した呼び出し元からだけ実行する。認証更新を二重にロックしない。
async function refreshSession(epoch: number): Promise<User | null> {
  checkEpoch(epoch);
  const previous = state.session;
  if (previous && isFresh(previous)) return previous.user;

  let auth: AuthView;
  let startedAt: number;
  try {
    const csrf = await csrfToken();
    checkEpoch(epoch);
    startedAt = Date.now();
    auth = parseAuthView(await authHttp("/refresh", "POST", { csrf }));
    checkEpoch(epoch);
  } catch (cause: unknown) {
    checkEpoch(epoch);
    if (cause instanceof ApiError && cause.status === 401) {
      clearSession(false);
      return null;
    }
    // 通信障害やCSRF拒否を認証成功・ログアウト成功として扱わない。
    throw cause;
  }

  if (!previous) return acceptSession(auth, epoch, startedAt);
  // 別タブでCookieの利用者が変わっても元の利用者の操作を引き継がない。
  if (previous.user.id !== auth.user.id) {
    clearSession(false);
    checkEpoch(epoch);
  }
  // 同じ利用者の定期更新はepochを維持し、処理中の操作を不要に破棄しない。
  return setSession(auth, startedAt);
}

// 同じタブの起動時復元を共有し、別タブの更新はWeb Locksで直列化する。
export function restoreSession(): Promise<User | null> {
  setupChannel();
  if (state.session && isFresh(state.session))
    return Promise.resolve(state.session.user);

  const epoch = sessionEpoch();
  if (restoreInFlight?.epoch === epoch) return restoreInFlight.promise;
  const promise = withAuthLock(() => refreshSession(epoch))
    .catch((cause: unknown) => {
      if (cause instanceof ApiError && cause.kind === "SESSION_CHANGED")
        return null;
      throw cause;
    })
    .finally(() => {
      if (restoreInFlight?.promise === promise) restoreInFlight = null;
    });
  restoreInFlight = { epoch, promise };
  return promise;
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
  const revision = sessionRevision();
  try {
    return await http(path, method, options);
  } catch (cause: unknown) {
    checkEpoch(epoch);
    if (cause instanceof ApiError) {
      cause.requestSession = {
        epoch,
        revision,
        path,
        authenticated: Boolean(options.access),
      };
      if (cause.status === 403 && cause.code === "CSRF_INVALID" && options.csrf)
        discardCsrfToken(options.csrf);
    }
    throw cause;
  }
}

function requireSession(): Session {
  if (!state.session)
    throw new ApiError({ kind: "AUTH_REQUIRED" }, "ログインが必要です");
  return state.session;
}

function checkSignal(signal?: AbortSignal): void {
  if (signal?.aborted)
    throw new ApiError({ kind: "CANCELED" }, "通信を中断しました");
}

// 呼び出し元が取得したWeb Lockの内側でだけ期限を更新する。
async function ensureFreshLocked(epoch: number): Promise<void> {
  checkEpoch(epoch);
  if (isFresh(requireSession())) return;
  if (!(await refreshSession(epoch)))
    throw new ApiError(
      { kind: "AUTH_REQUIRED" },
      "認証を更新できませんでした。もう一度ログインしてください",
    );
  checkEpoch(epoch);
}

// CSRFの取得を先に済ませ、待機時間を含めてAccess Tokenの期限を確認する。
async function prepareCsrf(
  epoch: number,
  method: Method,
  signal?: AbortSignal,
): Promise<string | undefined> {
  checkEpoch(epoch);
  requireSession();
  checkSignal(signal);
  const csrf = method === "GET" ? undefined : await csrfToken();
  checkEpoch(epoch);
  checkSignal(signal);
  return csrf;
}

async function sendSessionHttp(
  epoch: number,
  path: string,
  method: Method,
  body: object | undefined,
  csrf: string | undefined,
  signal?: AbortSignal,
  expectedStatus?: number,
): Promise<unknown> {
  checkEpoch(epoch);
  checkSignal(signal);
  const session = requireSession();
  if (session.expiresAt <= Date.now())
    throw new ApiError(
      { kind: "REQUEST_FAILED" },
      "認証の有効期限を確認できませんでした。もう一度操作してください",
    );
  const revision = sessionRevision();
  try {
    const response = await authHttp(path, method, {
      body,
      access: session.access,
      csrf: csrf === undefined ? undefined : state.csrf || csrf,
      signal,
      ...(expectedStatus === undefined ? {} : { expectedStatus }),
    });
    checkEpoch(epoch);
    return response;
  } catch (cause: unknown) {
    // サーバー側の期限切れ等でLogoutが401の場合、次の手動操作で更新する。
    // 元の操作は自動再送しない。失効確認前にローカルだけログアウトさせない。
    if (
      path === "/logout" &&
      cause instanceof ApiError &&
      cause.status === 401 &&
      cause.code === "AUTH_REQUIRED" &&
      epoch === sessionEpoch() &&
      revision === sessionRevision()
    ) {
      session.expiresAt = 0;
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
  const epoch = sessionEpoch();
  const csrf = await prepareCsrf(epoch, method, signal);
  checkEpoch(epoch);
  checkSignal(signal);
  if (!isFresh(requireSession())) {
    await withAuthLock(async () => {
      checkSignal(signal);
      await ensureFreshLocked(epoch);
    });
  }
  // 更新系APIを401等で自動再送しない。
  return sendSessionHttp(epoch, path, method, body, csrf, signal);
}

// logout・退会など、呼び出し元がWeb Lockを保持する処理専用。
export async function sessionHttpLocked(
  path: string,
  method: Method,
  body?: object,
  expectedStatus?: number,
): Promise<unknown> {
  const epoch = sessionEpoch();
  const csrf = await prepareCsrf(epoch, method);
  await ensureFreshLocked(epoch);
  return sendSessionHttp(
    epoch,
    path,
    method,
    body,
    csrf,
    undefined,
    expectedStatus,
  );
}
