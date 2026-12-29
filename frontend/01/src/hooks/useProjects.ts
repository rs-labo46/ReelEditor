import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import useStore from "../store";
import * as project from "../api/projectClient";
import { useError } from "./useErrors";
import { checkEpoch, sessionEpoch } from "../auth/session";

// 操作開始時の利用者と認証の世代を保持し、古い操作で別の利用者の状態を変更しない。
type RequestScope = { userId: string | null; epoch: number };

function isCurrent(scope: RequestScope): boolean {
  return (
    scope.userId === (useStore.getState().user?.id ?? null) &&
    scope.epoch === sessionEpoch()
  );
}

function checkScope(scope: RequestScope): void {
  checkEpoch(scope.epoch);
  if (scope.userId === null || !isCurrent(scope))
    throw new Error("ログイン状態が変更されました");
}

// useQueryにはonErrorがないため、取得時だけ共通エラー処理を行ってQueryに失敗を伝える。
function useProjectRequest() {
  const { switchErrorHandling } = useError();
  return async <T>(request: Promise<T>): Promise<T> => {
    try {
      return await request;
    } catch (cause: unknown) {
      const message = await switchErrorHandling(
        cause,
        "プロジェクト操作に失敗しました",
      );
      throw new Error(message, { cause });
    }
  };
}

// NewEcho形式：API通信はQuery/Mutation、表示・編集中の値はReact State
// QueryKeyには利用者IDを入れ、別アカウントのキャッシュを共有しない。
export function useProjects() {
  const run = useProjectRequest();
  const userId = useStore((s) => s.user?.id ?? null);
  const client = useQueryClient();
  const { switchErrorHandling } = useError();
  const requestKey = useRef<{
    userId: string | null;
    name: string;
    key: string;
  } | null>(null);
  const [mutationError, setMutationError] = useState<{
    scope: RequestScope;
    error: Error;
  } | null>(null);

  // Mutationの開始時に以前の更新エラーを消す。
  const onMutate = ({ scope }: { scope: RequestScope }) => {
    if (isCurrent(scope)) setMutationError(null);
  };

  // 作成・名前変更・削除の失敗時はonErrorで1回だけ共通処理を行う。
  const handleError = async (
    cause: unknown,
    { scope }: { scope: RequestScope },
  ): Promise<void> => {
    if (!isCurrent(scope)) return;
    const message = await switchErrorHandling(
      cause,
      "プロジェクト操作に失敗しました",
    );
    if (isCurrent(scope))
      setMutationError({ scope, error: new Error(message) });
  };

  const currentScope = (): RequestScope => ({ userId, epoch: sessionEpoch() });

  const projectsQuery = useQuery({
    queryKey: ["projects", userId],
    queryFn: () => run(project.list()),
    enabled: userId !== null,
    retry: false,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });

  const createMutation = useMutation({
    mutationFn: ({ name, scope }: { name: string; scope: RequestScope }) => {
      checkScope(scope);
      // ネットワーク障害時、同じ名前で再実行する場合は同じ冪等キーを使う。
      if (
        !requestKey.current ||
        requestKey.current.userId !== scope.userId ||
        requestKey.current.name !== name
      ) {
        requestKey.current = {
          userId: scope.userId,
          name,
          key: crypto.randomUUID(),
        };
      }
      return project.create(name, requestKey.current.key);
    },
    retry: false,
    networkMode: "always",
    onMutate,
    onError: handleError,
    onSuccess: async (_, { scope }) => {
      if (!isCurrent(scope)) return;
      requestKey.current = null;
      await client.invalidateQueries({ queryKey: ["projects", scope.userId] });
    },
  });
  const renameMutation = useMutation({
    mutationFn: (p: {
      id: string;
      version: string;
      name: string;
      scope: RequestScope;
    }) => {
      checkScope(p.scope);
      return project.rename(p.id, p.version, p.name);
    },

    retry: false,
    networkMode: "always",
    onMutate,
    onError: handleError,

    //名前変更後に一覧と詳細の両方を最新にする
    onSuccess: async (_, { scope }) => {
      if (!isCurrent(scope)) return;
      await Promise.all([
        //既存：プロジェクト一覧を再取得する
        client.invalidateQueries({
          queryKey: ["projects", scope.userId],
        }),
        //プロジェクト詳細も再取得する
        client.invalidateQueries({
          queryKey: ["project", scope.userId],
        }),
      ]);
    },
  });
  const removeMutation = useMutation({
    mutationFn: (p: { id: string; version: string; scope: RequestScope; deleteContents: boolean; onDeleted?: (id: string) => void }) => {
      checkScope(p.scope);
      return p.deleteContents
        ? project.remove(p.id, p.version, true)
        : project.remove(p.id, p.version);
    },

    retry: false,
    networkMode: "always",
    onMutate,
    onError: handleError,

    //削除後に一覧と詳細のキャッシュを更新する
    onSuccess: async (_, { id, scope, onDeleted }) => {
      if (!isCurrent(scope)) return;
      onDeleted?.(id);
      await Promise.all([
        //既存：一覧を再取得する
        client.invalidateQueries({
          queryKey: ["projects", scope.userId],
        }),

        //古くなった詳細キャッシュを無効化する
        client.invalidateQueries({
          queryKey: ["project", scope.userId],
        }),
      ]);
    },
  });

  return {
    items: projectsQuery.data ?? null,
    loading: projectsQuery.isPending,
    error:
      projectsQuery.error ??
      (mutationError && isCurrent(mutationError.scope)
        ? mutationError.error
        : null),
    busy:
      createMutation.isPending ||
      renameMutation.isPending ||
      removeMutation.isPending,
    refresh: async () => {
      setMutationError(null);
      await projectsQuery.refetch();
    },
    create: (name: string) =>
      createMutation.mutateAsync({ name, scope: currentScope() }),
    rename: (id: string, version: string, name: string) =>
      renameMutation.mutateAsync({ id, version, name, scope: currentScope() }),
    remove: (id: string, version: string, deleteContents = false, onDeleted?: (id: string) => void) =>
      removeMutation.mutateAsync({ id, version, deleteContents, onDeleted, scope: currentScope() }),
  };
}

//選択したプロジェクトの詳細を取得するカスタムフック
export function useProject(id: string | null) {
  //ログイン中のユーザーIDをZustandから取得
  const run = useProjectRequest();
  const userId = useStore((s) => s.user?.id ?? null);

  return useQuery({
    //ユーザーIDとプロジェクトIDを組み合わせて管理する
    queryKey: ["project", userId, id],

    //詳細取得APIを呼び出す
    queryFn: () => {
      if (id === null) {
        throw new Error("プロジェクトが未選択です");
      }

      return run(project.detail(id));
    },

    //ログイン済みで対象が選択されている場合だけ取得する
    enabled: userId !== null && id !== null,

    retry: false,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });
}
