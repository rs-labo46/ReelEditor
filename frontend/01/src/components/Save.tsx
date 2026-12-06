import { useEditStore } from "../store/edit";
import type { useSaveEdit } from "../hooks/useSaveEdit";

//保存対象プロジェクトと未保存状態を表示する。
export default function Save({
  save,
  blocked,
}: {
  save: ReturnType<typeof useSaveEdit>;
  blocked: boolean;
}) {
  const edit = useEditStore((s) => s.edit);
  const pending = edit.revision !== edit.savedRevision;
  return (
    <div
      className="studio-save-actions flex shrink-0 flex-wrap items-center gap-2"
      aria-label="編集内容の保存"
    >
      {save.busy && (
        <button type="button" onClick={save.cancel}>
          中断
        </button>
      )}
      <button
        type="button"
        onClick={() => void save.save()}
        disabled={blocked || save.busy || !save.active || !pending}
        title={!save.active ? "プロジェクトを選択してください" : undefined}
      >
        保存する
      </button>
    </div>
  );
}
