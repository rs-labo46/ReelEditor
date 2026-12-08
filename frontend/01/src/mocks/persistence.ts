import { http } from "msw/http";
import { failure } from "./errors";
import { mock, saveMockSession } from "./state";

//開発用DB。実APIクライアント・ゲスト編集には依存させない。
const DB = "reeleditor-msw-v1";
const STORE = "snapshots";
const KEY = "state";
const LOCK = "reeleditor-msw-storage-v1";

type Snapshot = Pick<
  typeof mock,
  | "accounts"
  | "nextUser"
  | "nextProject"
  | "nextSource"
  | "projects"
  | "owners"
  | "createRequests"
  | "sourceRequests"
  | "sources"
  | "clips"
> & { schema: 1 };

function snapshot(): Snapshot {
  return {
    schema: 1,
    accounts: mock.accounts,
    nextUser: mock.nextUser,
    nextProject: mock.nextProject,
    nextSource: mock.nextSource,
    projects: mock.projects,
    owners: mock.owners,
    createRequests: mock.createRequests,
    sourceRequests: mock.sourceRequests,
    sources: mock.sources,
    clips: mock.clips,
  };
}

function restore(value: Snapshot): void {
  //認証トークン・一時URL・ログイン中の利用者はDBに保存しない。
  const { schema, ...state } = value;
  void schema;
  Object.assign(mock, state);
}

let database: IDBDatabase | null = null;

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("別タブの開発用DBを閉じてください"));
  });
}

function read(db: IDBDatabase): Promise<Snapshot | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(KEY);
    tx.oncomplete = () => {
      const value: unknown = req.result;
      if (value === undefined) return resolve(undefined);
      //既知のスキーマ以外を空データで上書きしない。
      if (
        typeof value !== "object" ||
        value === null ||
        !("schema" in value) ||
        value.schema !== 1 ||
        !("accounts" in value) ||
        !(value.accounts instanceof Map) ||
        !("projects" in value) ||
        !(value.projects instanceof Map) ||
        !("owners" in value) ||
        !(value.owners instanceof Map) ||
        !("createRequests" in value) ||
        !(value.createRequests instanceof Map) ||
        !("sourceRequests" in value) ||
        !(value.sourceRequests instanceof Map) ||
        !("sources" in value) ||
        !(value.sources instanceof Map) ||
        !("clips" in value) ||
        !(value.clips instanceof Map) ||
        !("nextUser" in value) ||
        !Number.isSafeInteger(value.nextUser) ||
        !("nextProject" in value) ||
        !Number.isSafeInteger(value.nextProject) ||
        !("nextSource" in value) ||
        !Number.isSafeInteger(value.nextSource)
      ) {
        reject(new Error("開発用DBの形式が不正です"));
        return;
      }
      resolve(value as Snapshot);
    };
    tx.onabort = () =>
      reject(tx.error ?? new Error("開発用DBを読み込めません"));
  });
}

function write(db: IDBDatabase, value: Snapshot): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.oncomplete = () => resolve(); //実際の書き込み完了を待つ。
    tx.onabort = () =>
      reject(tx.error ?? new Error("開発用DBに保存できません"));
    tx.objectStore(STORE).put(value, KEY);
  });
}

//途中で閉じたアップロードは期限経過後に枠と容量を解放する。
function expireReservations(): boolean {
  let changed = false;
  for (const source of mock.sources.values()) {
    if (
      (source.state === "reserved" || source.state === "validating") &&
      source.upload_expires_at &&
      Date.parse(source.upload_expires_at) <= Date.now()
    ) {
      source.state = "expired";
      source.delete_pending = true;
      source.bytes = null;
      changed = true;
    }
  }
  return changed;
}

function reconcileSession(): void {
  //古いセッションのIDを新しく登録した別人へ割り当てない。
  if (mock.user) {
    const account = mock.accounts.get(mock.user.email);
    if (!account || account.deleting || account.user.id !== mock.user.id) {
      mock.user = null;
      mock.active = false;
      saveMockSession();
    }
  }
}

//React描画・MSWの起動前に復元する。Web Locksは既存の認証処理でも必須。
export async function startMockPersistence(): Promise<void> {
  if (!navigator.locks || typeof indexedDB === "undefined")
    throw new Error("開発用DBに対応するブラウザを使用してください");
  const db = await openDB();
  try {
    await navigator.locks.request(LOCK, async () => {
      const saved = await read(db);
      if (saved) {
        restore(saved);
        if (expireReservations()) await write(db, snapshot());
      } else await write(db, snapshot());
      reconcileSession();
    });
    database = db;
    db.onversionchange = () => db.close();
  } catch (cause) {
    db.close();
    throw cause;
  }
}

//テスト用の通常ハンドラーもそのまま利用可能。ブラウザ起動時のみDBを使う。
type Resolver = (args: {
  request: Request;
  params: Record<string, string | readonly string[] | undefined>;
}) => Response | Promise<Response>;

function durable(resolver: Resolver, mutates: boolean): Resolver {
  return async (args) => {
    const db = database;
    if (!db) return resolver(args);
    //別タブからの更新を取り込んでから処理し、更新の上書きを防止する。
    return navigator.locks.request(LOCK, async () => {
      try {
        const saved = await read(db);
        if (!saved) throw new Error("開発用DBのデータがありません");
        restore(saved);
        if (expireReservations()) await write(db, snapshot());
        reconcileSession();
        const session = {
          user: mock.user,
          active: mock.active,
          deleting: mock.deleting,
        };
        try {
          const response = await resolver(args);
          if (mutates && response.ok) await write(db, snapshot());
          return response;
        } catch (cause) {
          //DB保存に失敗した場合、メモリだけ成功した状態にしない。
          const previous = await read(db);
          if (previous) restore(previous);
          Object.assign(mock, session);
          saveMockSession();
          throw cause;
        }
      } catch (cause) {
        console.error("MSWの永続化に失敗しました", cause);
        return failure(
          503,
          "MOCK_STORAGE_FAILED",
          "開発用DBを読み書きできません。空き容量やブラウザの設定を確認してください",
        );
      }
    });
  };
}

//更新系APIはレスポンスを返す前にDBへ確定する。
export const mockHttp = {
  get: (path: string, resolver: Resolver) =>
    http.get(path, durable(resolver, false)),
  postRead: (path: string, resolver: Resolver) =>
    http.post(path, durable(resolver, false)),
  post: (path: string, resolver: Resolver) =>
    http.post(path, durable(resolver, true)),
  put: (path: string, resolver: Resolver) =>
    http.put(path, durable(resolver, true)),
  patch: (path: string, resolver: Resolver) =>
    http.patch(path, durable(resolver, true)),
  delete: (path: string, resolver: Resolver) =>
    http.delete(path, durable(resolver, true)),
};
