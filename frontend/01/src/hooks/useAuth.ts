import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as api from "../api/authClient";
import type { Config, LoginInput, SignupInput } from "../types/auth";
import { useError } from "./useErrors";

//useAuthが返すデータと関数の型
type State = {
  checking: boolean; //起動した時のログイン状態を確認
  busy: boolean; //会員登録・ログイン・ログアウトのApiの処理中
  error: string;
  notice: string; //成功メッセージ
  restoreError: boolean;
  config: Config | undefined;
  minPassword: number; //パスワードの最小文字数
  signUp: (input: SignupInput) => Promise<boolean>;
  login: (input: LoginInput) => Promise<boolean>;
  logout: () => Promise<void>;
  retry: () => Promise<void>; //ログイン状態の確認を再実行
};

//認証に必要な状態と操作
export default function useAuth(): State {
  const client = useQueryClient();
  const { switchErrorHandling } = useError();
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(true);
  const [restoreError, setRestoreError] = useState(false);
  const [notice, setNotice] = useState("");
  const actionInFlight = useRef(false);
  // パスワードをMutationのvariables（キャッシュ・Devtools）に残さない。
  const signupInput = useRef<SignupInput | null>(null);
  const loginInput = useRef<LoginInput | null>(null);

  // 更新系APIの失敗時はonErrorから共通エラーフックを呼び出す。
  const handleError = async (cause: unknown): Promise<void> => {
    setError(await switchErrorHandling(cause));
  };

  //サーバーの設定値。キャッシュするが認証トークンは保存しない。
  const configQuery = useQuery({
    queryKey: ["app", "config"],
    queryFn: api.getConfig,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  //ユーザーが実行する更新系API。自動再試行しない。
  const signUpMutation = useMutation({
    mutationFn: () => {
      const input = signupInput.current;
      signupInput.current = null;
      if (!input) throw new Error("登録情報がありません");
      return api.signUp(input);
    },
    // オフライン時に認証情報を保持して待機せず、通信結果を受け取る。
    networkMode: "always",
    retry: false,
    onSuccess: () => {
      client.removeQueries({ queryKey: ["projects"] });
      client.removeQueries({ queryKey: ["project"] });
      setNotice("登録が完了し、自動ログインしました");
    },
    onError: handleError,
  });
  const loginMutation = useMutation({
    mutationFn: () => {
      const input = loginInput.current;
      loginInput.current = null;
      if (!input) throw new Error("ログイン情報がありません");
      return api.login(input);
    },
    networkMode: "always",
    retry: false,
    onSuccess: () => {
      client.removeQueries({ queryKey: ["projects"] });
      client.removeQueries({ queryKey: ["project"] });
      setNotice("ログインしました");
    },
    onError: handleError,
  });
  const logoutMutation = useMutation({
    mutationFn: () => api.logoutAll(),
    networkMode: "always",
    retry: false,
    onSuccess: () => {
      // 別ユーザーへ前ユーザーのプロジェクト情報を見せない。
      client.removeQueries({ queryKey: ["projects"] });
      client.removeQueries({ queryKey: ["project"] });
      setNotice("全端末からログアウトしました");
    },
    onError: handleError,
  });

  const retry = async (): Promise<void> => {
    setChecking(true);
    setRestoreError(false);
    setError("");
    try {
      // QueryClientを経由して取得し、重複したGETはQuery側でまとめる。
      await client.ensureQueryData({
        queryKey: ["app", "config"],
        queryFn: api.getConfig,
        staleTime: 60_000,
      });
      // 起動時の復元はQueryキャッシュに載せない
      await api.restore();
      // API内でZustandが同期。ここではUserが消えても安全な状態にする。
    } catch (cause: unknown) {
      setRestoreError(true);
      setError(await switchErrorHandling(cause));
    } finally {
      setChecking(false);
    }
  };
  const restoreOnMount = useEffectEvent(retry);

  // マウント時に復元。Effect内から直接setStateせず非同期の継続で更新する。
  useEffect(() => {
    void Promise.resolve().then(() => restoreOnMount());
  }, []);

  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    if (actionInFlight.current || checking) return false;
    actionInFlight.current = true;
    setError("");
    setNotice("");
    try {
      await action();
      return true;
    } catch {
      // mutateAsyncはonError実行後もrejectするため、ここでは失敗だけを返す。
      // 共通エラー処理はonErrorで実行済み。重複して呼ばない。
      return false;
    } finally {
      signupInput.current = null;
      loginInput.current = null;
      actionInFlight.current = false;
    }
  };

  return {
    checking,
    busy:
      signUpMutation.isPending ||
      loginMutation.isPending ||
      logoutMutation.isPending,
    error,
    restoreError,
    notice,
    config: configQuery.data,
    minPassword: configQuery.data?.min_password ?? 8,
    signUp: (input) =>
      run(() => {
        signupInput.current = input;
        return signUpMutation.mutateAsync();
      }),
    login: (input) =>
      run(() => {
        loginInput.current = input;
        return loginMutation.mutateAsync();
      }),
    logout: async () => {
      await run(() => logoutMutation.mutateAsync());
    },
    retry,
  };
}
