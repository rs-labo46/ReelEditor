import { useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import useStore from "../store";
import * as project from "../api/projectClient";
import { useError } from "./useErrors";

// QueryとMutationに失敗を伝え、画面には共通フックが返したメッセージを表示する。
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
  const requestKey = useRef<{ name: string; key: string } | null>(null);

  const projectsQuery = useQuery({
    queryKey: ["projects", userId],
    queryFn: () => run(project.list()),
    enabled: userId !== null,
    retry: false,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });

  const createMutation = useMutation({
    mutationFn: async (name: string) => {
      // ネットワーク障害時、同じ名前で再実行する場合は同じ冪等キーを使う。
      if (!requestKey.current || requestKey.current.name !== name) {
        requestKey.current = { name, key: crypto.randomUUID() };
      }
      return run(project.create(name, requestKey.current.key));
    },
    retry: false,
    onSuccess: async () => {
      requestKey.current = null;
      await client.invalidateQueries({ queryKey: ["projects", userId] });
    },
  });
  const renameMutation = useMutation({
    mutationFn: (p: { id: string; version: string; name: string }) =>
      run(project.rename(p.id, p.version, p.name)),

    retry: false,

    //名前変更後に一覧と詳細の両方を最新にする
    onSuccess: async () => {
      await Promise.all([
        //既存：プロジェクト一覧を再取得する
        client.invalidateQueries({
          queryKey: ["projects", userId],
        }),
        //プロジェクト詳細も再取得する
        client.invalidateQueries({
          queryKey: ["project", userId],
        }),
      ]);
    },
  });
  const removeMutation = useMutation({
    mutationFn: (p: { id: string; version: string }) =>
      run(project.remove(p.id, p.version)),

    retry: false,

    //削除後に一覧と詳細のキャッシュを更新する
    onSuccess: async () => {
      await Promise.all([
        //既存：一覧を再取得する
        client.invalidateQueries({
          queryKey: ["projects", userId],
        }),

        //古くなった詳細キャッシュを無効化する
        client.invalidateQueries({
          queryKey: ["project", userId],
        }),
      ]);
    },
  });

  return {
    items: projectsQuery.data ?? null,
    loading: projectsQuery.isPending,
    error:
      projectsQuery.error ??
      createMutation.error ??
      renameMutation.error ??
      removeMutation.error,
    busy:
      createMutation.isPending ||
      renameMutation.isPending ||
      removeMutation.isPending,
    refresh: async () => {
      await projectsQuery.refetch();
    },
    create: (name: string) => createMutation.mutateAsync(name),
    rename: (id: string, version: string, name: string) =>
      renameMutation.mutateAsync({ id, version, name }),
    remove: (id: string, version: string) =>
      removeMutation.mutateAsync({ id, version }),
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
