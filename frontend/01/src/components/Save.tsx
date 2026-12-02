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
    <section
      className="my-4 grid gap-3 rounded-xl border border-[#343434] bg-[#151515] p-4 text-white sm:flex sm:items-center sm:justify-between"
      aria-label="編集内容の保存"
    >
      <div className="min-w-0">
        <h2 className="text-base font-bold">
          {save.active ? `編集中：${save.active.name}` : "プロジェクト未選択"}
        </h2>
        <p className="mt-1 text-xs text-[#b5b5b5]">
          {save.active
            ? pending
              ? "未保存の変更があります"
              : "保存済み"
            : "一覧の「編集を開く」からプロジェクトを選択してください"}
        </p>
        {save.note && (
          <p role="status" className="mt-2 text-xs">
            {save.note}
          </p>
        )}
        {save.error && (
          <p role="alert" className="mt-2 text-xs text-red-300">
            {save.error}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {save.busy && (
          <button
            type="button"
            className="min-h-11 rounded-lg border border-[#525252] px-4"
            onClick={save.cancel}
          >
            中断
          </button>
        )}
        <button
          type="button"
          className="min-h-11 rounded-lg bg-[#f4f4f5] px-5 font-bold text-black disabled:opacity-40"
          onClick={() => void save.save()}
          disabled={blocked || save.busy || !save.active || !pending}
        >
          保存する
        </button>
      </div>
    </section>
  );
}
