import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getConfig } from "../api/authClient";
import { create } from "../api/projectClient";
import { checkEdit } from "../editor/edit";
import { checkEpoch, sessionEpoch } from "../auth/session";
import { detail, deleteSource, saveAPI } from "../api/saveClient";
import { loadEdit, saveEdit, sourceID, type Tickets } from "../media/save";
import useStore from "../store";
import { useEditStore } from "../store/edit";
import type { EditState } from "../editor/types";
import { rememberProject, forgetProject } from "./lastProject";
import { ApiError } from "../api/errors";
import { useError } from "./useErrors";

type SelectedProject = {
  id: string;
  name: string;
  version: string;
  owner: string;
};

// 現在の認証・利用者と処理開始時点が一致していることを検証する。
export function checkSaveSession(
  signal: AbortSignal,
  epoch: number,
  userId: string,
): void {
  signal.throwIfAborted();
  checkEpoch(epoch);
  if (useStore.getState().user?.id !== userId)
    throw new Error("ログイン状態が変わりました");
}

// 遅延した保存結果で、別の利用者・プロジェクトの版番号を変更しない。
export function updateProjectVersion(
  project: SelectedProject | null,
  owner: string,
  id: string,
  version: string,
): SelectedProject | null {
  return project && project.owner === owner && project.id === id
    ? { ...project, version }
    : project;
}

//保存対象プロジェクトと非同期の保存・再編集処理を管理する。
export function useSaveEdit() {
  const userId = useStore((s) => s.user?.id ?? null);
  const replaceEdit = useEditStore((s) => s.replaceEdit);
  const client = useQueryClient();
  const [selected, setSelected] = useState<SelectedProject | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const { switchErrorHandling } = useError();
  const [error, setError] = useState("");
  const run = useRef<AbortController | null>(null);
  const tickets = useRef<Tickets>(new Map());
  // 初回作成の応答が失われても、同じ編集から別のプロジェクトを作らない。
  const createKey = useRef<string | null>(null);
  const active =
    userId !== null && selected?.owner === userId ? selected : null;
  //ログイン状態が切り替わったら、古い認証状態での非同期処理を中断する。
  useEffect(
    () =>
      useStore.subscribe((next, previous) => {
        if (next.user?.id === previous.user?.id) return;
        run.current?.abort();
        tickets.current.clear();
        createKey.current = null;
        setSelected(null);
        setNote("");
      }),
    [],
  );

  // 画面を離れた後に、古い読み込み結果で編集内容を上書きしない。
  useEffect(
    () => () => {
      run.current?.abort();
      run.current = null;
    },
    [],
  );

  //認証済みプロジェクトを開き、保存済みの編集データを再取得する。
  const open = async (projectID: string): Promise<void> => {
    if (!userId || run.current || useStore.getState().user?.id !== userId)
      return;
    const epoch = sessionEpoch();
    const abort = new AbortController();
    run.current = abort;
    setBusy(true);
    setError("");
    setNote("保存済みの編集を読み込み中…");
    try {
      const cfg = await getConfig();
      checkSaveSession(abort.signal, epoch, userId);
      if (!cfg.reads || !cfg.storage_origin)
        throw new Error("再編集機能はまだ利用できません");
      const d = await detail(projectID);
      checkSaveSession(abort.signal, epoch, userId);
      const next = await loadEdit(saveAPI, d, cfg.storage_origin, abort.signal);
      try {
        checkSaveSession(abort.signal, epoch, userId);
        replaceEdit(next);
        // 別のプロジェクトを明示的に開いたら、初回保存の作成キーは破棄する。
        createKey.current = null;
      } catch (cause) {
        for (const source of next.sources) URL.revokeObjectURL(source.url);
        throw cause;
      }
      setSelected({
        id: d.project.id,
        name: d.project.name,
        version: d.project.version,
        owner: userId,
      });
      rememberProject(userId, d.project.id);
      setNote("保存済みの編集を開きました");
    } catch (cause: unknown) {
      setNote("");
      if (cause instanceof ApiError && cause.status === 404)
        forgetProject(userId, projectID);
      if (!abort.signal.aborted)
        setError(await switchErrorHandling(cause, "読み込みに失敗しました"));
    } finally {
      if (run.current === abort) run.current = null;
      setBusy(false);
    }
  };

  //元動画の保存と編集データ更新を順番に実行する。
  const save = async (name?: string): Promise<void> => {
    const projectName = name?.trim() ?? "";
    if (
      !userId ||
      run.current ||
      (!active && !projectName) ||
      useStore.getState().user?.id !== userId
    )
      return;
    const epoch = sessionEpoch();
    const abort = new AbortController();
    run.current = abort;
    setBusy(true);
    setError("");
    setNote("");
    const before: EditState = useEditStore.getState().edit;
    let target = active;
    const checkCurrent = () => {
      checkSaveSession(abort.signal, epoch, userId);
    };
    try {
      const cfg = await getConfig();
      checkCurrent();
      if (cfg.stage < 4 || !cfg.saves || !cfg.storage_origin)
        throw new Error("保存機能はまだ利用できません");
      if (!target) {
        // 作成前に編集内容を検証し、保存できない編集で枠を消費しない。
        if (before.sources.length === 0)
          throw new Error("保存する動画を選択してください");
        checkEdit(before, true);
        if (
          [...projectName].length > 50 ||
          [...projectName].some((c) => {
            const code = c.charCodeAt(0);
            return code < 32 || code === 127;
          })
        )
          throw new Error("プロジェクト名は1〜50文字で入力してください");
        const key = createKey.current ?? crypto.randomUUID();
        createKey.current = key;
        setNote("新規プロジェクトを作成しています");
        const project = await create(projectName, key);
        checkCurrent();
        // open()は呼ばない。端末のFileとクリップを保持したまま保存先だけを確定する。
        // 再送で取得したプロジェクトに他の編集がある場合は上書きしない。
        if (
          project.version !== "1" ||
          project.source_count !== 0 ||
          project.clip_count !== 0
        )
          throw new Error(
            "作成済みプロジェクトの状態を確認してください。編集は未保存のまま保持されています",
          );
        target = {
          id: project.id,
          name: project.name,
          version: project.version,
          owner: userId,
        };
        setSelected(target);
        createKey.current = null;
        await client.invalidateQueries({ queryKey: ["projects", userId] });
        checkCurrent();
      }
      const d = await detail(target.id);
      checkCurrent();
      if (d.project.version !== target.version)
        throw new Error(
          "プロジェクトが別の操作で更新されています。開き直してください",
        );
      const result = await saveEdit(
        saveAPI,
        before,
        d,
        cfg.storage_origin,
        tickets.current,
        abort.signal,
        (message) => {
          checkCurrent();
          setNote(message);
        },
      );
      checkCurrent();
      // 保存自体が成功したら、後続の不要素材削除が失敗しても最新の版番号を保持する。
      const updateVersion = (version: string) => {
        setSelected((p) =>
          updateProjectVersion(p, userId, d.project.id, version),
        );
      };
      updateVersion(result.project.version);
      //編集から外された元動画は、版番号を使って削除受付まで行う。
      const kept = new Set(
        before.sources
          .map((item) => sourceID(d.project.id, item.localId, tickets.current))
          .filter((id): id is string => id !== null),
      );
      let updatedVersion = result.project.version;
      for (const source of d.sources) {
        if (!kept.has(source.id) && !source.delete_pending) {
          updatedVersion = await deleteSource(
            d.project.id,
            source.id,
            updatedVersion,
            abort.signal,
          );
          checkCurrent();
          updateVersion(updatedVersion);
        }
      }
      checkCurrent();
      const now = useEditStore.getState().edit;
      //保存中に編集が進んだ場合は、保存済み版番号だけを元の編集番号に合わせる。
      replaceEdit({ ...now, savedRevision: before.revision });
      rememberProject(userId, d.project.id);
      await Promise.all([
        client.invalidateQueries({ queryKey: ["projects", userId] }),
        client.invalidateQueries({ queryKey: ["project", userId] }),
      ]);
      checkCurrent();
      setNote("編集内容を保存しました");
    } catch (cause: unknown) {
      if (!abort.signal.aborted && useStore.getState().user?.id === userId) {
        setNote("");
        const message = await switchErrorHandling(cause, "保存に失敗しました");
        if (!abort.signal.aborted && useStore.getState().user?.id === userId)
          setError(message);
      }
    } finally {
      if (run.current === abort) run.current = null;
      setBusy(false);
    }
  };

  // 削除成功後だけ対象プロジェクトのローカル編集と記憶を破棄する。
  const onDeleted = (id: string) => {
    if (!userId || useStore.getState().user?.id !== userId) return;
    forgetProject(userId, id);
    if (active?.id !== id) return;
    run.current?.abort();
    tickets.current.clear();
    createKey.current = null;
    setSelected(null);
    useEditStore.getState().resetEdit();
    setError("");
    setNote("プロジェクトを削除しました");
  };

  return {
    active,
    busy,
    note,
    error,
    open,
    save,
    onDeleted,
    cancel: () => run.current?.abort(),
  };
}
