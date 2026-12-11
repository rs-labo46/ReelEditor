import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { retire } from "../api/authClient";
import { checkEpoch, sessionEpoch } from "../auth/session";
import useStore from "../store";
import { useEditStore } from "../store/edit";
import { useError } from "./useErrors";

//退会APIの実行・成功時の後処理・共通エラー処理を担当する。
export function useRetirement(onComplete: () => void) {
  const client = useQueryClient();
  const { switchErrorHandling } = useError();
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  //パスワードをMutationのvariables（キャッシュ・Devtools）に残さない。
  const pending = useRef<{ password: string; epoch: number } | null>(null);

  const mutation = useMutation({
    mutationFn: () => {
      const input = pending.current;
      pending.current = null;
      if (!input) throw new Error("退会情報がありません");
      checkEpoch(input.epoch);
      return retire(input.password);
    },
    //退会APIを自動再送・オフライン待機させない。
    retry: false,
    networkMode: "always",
    onSuccess: () => {
      //retire()で認証情報は破棄済み。別の利用者がログインしていればその状態を変更しない。
      if (useStore.getState().user !== null) return;
      useEditStore.getState().resetEdit();
      client.removeQueries({ queryKey: ["projects"] });
      client.removeQueries({ queryKey: ["project"] });
      onComplete();
    },
    onError: async (cause: unknown) => {
      setError(
        await switchErrorHandling(cause, "退会を受け付けられませんでした"),
      );
    },
  });

  const submit = async (password: string): Promise<boolean> => {
    //Reactの再描画前に連続で操作されても二重送信しない。
    if (inFlight.current || !password || !useStore.getState().user)
      return false;
    inFlight.current = true;
    setError("");
    pending.current = { password, epoch: sessionEpoch() };
    try {
      await mutation.mutateAsync();
      return true;
    } catch {
      //onErrorで共通処理済み。Promiseのrejectだけを捕捉する。
      return false;
    } finally {
      pending.current = null;
      inFlight.current = false;
    }
  };

  return { busy: mutation.isPending, error, submit };
}
