import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as api from "../api/authClient";
import type { LoginInput, SignupInput } from "../types/auth";
import { useError } from "./useErrors";

//useAuthが返すデータと関数の型
type State = {
  checking: boolean; //起動した時のログイン状態を確認
  busy: boolean; //会員登録・ログイン・ログアウトのApiの処理中
  error: string;
  notice: string; //成功メッセージ
  restoreError: boolean;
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
    mutationFn: (input: SignupInput) => api.signUp(input),
    retry: false,
    onSuccess: () => {
      client.removeQueries({ queryKey: ["projects"] });
      client.removeQueries({ queryKey: ["project"] });
      setNotice("登録が完了し、自動ログインしました");
    },
  });
  const loginMutation = useMutation({
    mutationFn: (input: LoginInput) => api.login(input),
    retry: false,
    onSuccess: () => {
      client.removeQueries({ queryKey: ["projects"] });
      client.removeQueries({ queryKey: ["project"] });
      setNotice("ログインしました");
    },
  });
  const logoutMutation = useMutation({
    mutationFn: () => api.logoutAll(),
    retry: false,
    onSuccess: () => {
      // 別ユーザーへ前ユーザーのプロジェクト情報を見せない。
      client.removeQueries({ queryKey: ["projects"] });
      client.removeQueries({ queryKey: ["project"] });
      setNotice("全端末からログアウトしました");
    },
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
    } catch (cause: unknown) {
      setError(await switchErrorHandling(cause));
      return false;
    } finally {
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
    minPassword: configQuery.data?.min_password ?? 8,
    signUp: (input) => run(() => signUpMutation.mutateAsync(input)),
    login: (input) => run(() => loginMutation.mutateAsync(input)),
    logout: async () => {
      await run(() => logoutMutation.mutateAsync());
    },
    retry,
  };
}
