import { useRef, useState, type FormEvent } from "react";

//一覧と詳細を取得するフックを使用する
import { useProject, useProjects } from "../hooks/useProjects";

export default function Projects({
  onOpen,
  activeId = null,
  onDeleted,
  onDeletingChange,
}: { onOpen?: (id: string) => void; activeId?: string | null; onDeleted?: (id: string) => void; onDeletingChange?: (busy: boolean) => void } = {}) {
  const deleting = useRef(false);
  const {
    items,
    loading, //一覧取得中の状態
    error,
    busy,
    refresh, //一覧の再取得
    create: createProject,
    rename,
    remove,
  } = useProjects();

  //新規プロジェクトの名前を保持する
  const [name, setName] = useState("");

  //選択中のプロジェクトIDを保持する
  const [selectedId, setSelectedId] = useState<string | null>(null);

  //選択されたプロジェクトの詳細を取得する
  const selectedProject = useProject(selectedId);

  //プロジェクトの新規作成を実行する
  const create = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();

    void createProject(name.trim())
      .then(() => setName(""))
      .catch(() => {});
  };

  return (
    <section
      id="projects"
      //スマホ・PCの余白をTailwindで調整する
      className="projects-panel min-w-0"
      aria-label="プロジェクト管理"
    >
      {/*プロジェクト一覧の見出し*/}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="m-0 text-sm font-bold">保存済みプロジェクト</h2>

        <span className="badge badge-neutral">
          {items ? `${items.used_slots} / ${items.limit} 件` : "未取得"}
        </span>
      </div>

      {/*一覧を取得している間は読み込み中と表示する*/}
      {loading && (
        <p className="mb-3 text-sm text-[color:var(--muted)]" role="status">
          プロジェクトを読み込み中…
        </p>
      )}

      {/*取得・更新エラーを表示し、一覧を再取得できるようにする*/}
      {error && (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <p className="error" role="alert">
            {error.message}
          </p>

          <button
            type="button"
            onClick={() => void refresh()}
            disabled={busy || loading}
            className="min-h-11"
          >
            一覧を再取得
          </button>
        </div>
      )}

      {/*作成フォームと一覧をコンパクトな1列にまとめる*/}
      <div className="grid min-w-0 grid-cols-1 items-start gap-3">
        <div className="order-2 min-w-0">
          {/*取得できた一覧だけを表示する*/}
          {items && items.projects.length > 0 ? (
            <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0">
              {items.projects.map((project) => (
                <li
                  key={project.id}
                  className="min-w-0 rounded-xl border border-[color:var(--border)] bg-[color:var(--surface-2)] p-3"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      className="grid size-10 shrink-0 place-items-center rounded-lg bg-[#e5eaf1] text-[#334155]"
                      aria-hidden="true"
                    >
                      ▣
                    </span>
                    <div className="grid min-w-0 flex-1 gap-1">
                      <strong className="min-w-0 break-words">
                        {project.name}
                      </strong>
                      <small>バージョン {project.version}</small>
                    </div>
                    {activeId === project.id && (
                      <span className="badge badge-success">編集中</span>
                    )}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {/*詳細を開く・閉じる操作*/}
                    <button
                      type="button"
                      disabled={busy}
                      aria-pressed={selectedId === project.id}
                      onClick={() =>
                        setSelectedId((current) =>
                          current === project.id ? null : project.id,
                        )
                      }
                      className="min-h-11"
                    >
                      {selectedId === project.id
                        ? "詳細を閉じる"
                        : "詳細を見る"}
                    </button>

                    {onOpen && (
                      <button
                        type="button"
                        className="btn-primary min-h-11"
                        disabled={busy}
                        onClick={() => onOpen(project.id)}
                      >
                        編集を開く
                      </button>
                    )}
                    {/* プロジェクト名変更と削除*/}
                    <button
                      type="button"
                      disabled={busy}
                      className="min-h-11"
                      onClick={() => {
                        const next = window.prompt("新しい名前", project.name);

                        if (next?.trim()) {
                          void rename(
                            project.id,
                            project.version,
                            next.trim(),
                          ).catch(() => {});
                        }
                      }}
                    >
                      名前変更
                    </button>

                    <button
                      type="button"
                      className="btn-danger min-h-11"
                      disabled={busy}
                      onClick={() => {
                        if (
                          deleting.current || !window.confirm(
                            `「${project.name}」を本当に削除しますか？\n保存した動画と編集内容${activeId === project.id ? "（未保存の変更を含む）" : ""}も削除され、復元できません。`,
                          )
                        ) {
                          return;
                        }

                        deleting.current = true;
                        onDeletingChange?.(true);
                        void remove(project.id, project.version, true, (id) => {
                          //削除後に詳細表示も閉じる
                          setSelectedId((current) => current === id ? null : current);
                          onDeleted?.(id);
                        })
                          .catch(() => {})
                          .finally(() => {
                            deleting.current = false;
                            onDeletingChange?.(false);
                          });
                      }}
                    >
                      削除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : items ? (
            <p className="m-0 rounded-lg border border-dashed border-[color:var(--border-light)] bg-[color:var(--surface-2)] px-4 py-6 text-sm text-[color:var(--muted)]">
              まだプロジェクトがありません。新しいプロジェクトを作成してください。
            </p>
          ) : null}

          {/*選択したプロジェクトの詳細画面*/}
          {selectedId !== null && (
            <section
              aria-label="プロジェクト詳細"
              className="mt-4 min-w-0 rounded-xl border border-[color:var(--border)] bg-[color:var(--surface-2)] p-4"
            >
              <h3 className="mb-3 font-bold">プロジェクト詳細</h3>

              {/*詳細取得中の表示*/}
              {selectedProject.isPending && (
                <p role="status">詳細を読み込み中…</p>
              )}

              {/*詳細取得エラーの表示*/}
              {selectedProject.error && (
                <p role="alert" className="error">
                  {selectedProject.error.message}
                </p>
              )}

              {/*取得したプロジェクト情報を表示*/}
              {selectedProject.data && (
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                  <dt className="text-[color:var(--muted)]">ID</dt>
                  <dd className="min-w-0 break-all">
                    {selectedProject.data.id}
                  </dd>

                  <dt className="text-[color:var(--muted)]">名前</dt>
                  <dd className="min-w-0 break-words">
                    {selectedProject.data.name}
                  </dd>

                  <dt className="text-[color:var(--muted)]">版番号</dt>
                  <dd>{selectedProject.data.version}</dd>

                  <dt className="text-[color:var(--muted)]">素材</dt>
                  <dd>{selectedProject.data.source_count} 件</dd>

                  <dt className="text-[color:var(--muted)]">クリップ</dt>
                  <dd>{selectedProject.data.clip_count} 件</dd>
                </dl>
              )}
            </section>
          )}
        </div>

        {/*一覧の上に作成フォームを配置する*/}
        <form
          className="order-1 grid min-w-0 gap-2 rounded-xl border border-[color:var(--border)] bg-[#f6f7f9] p-3"
          onSubmit={create}
        >
          <h3 className="m-0">新しいプロジェクト</h3>

          <label className="grid min-w-0 gap-1.5">
            プロジェクト名
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={50}
              placeholder="例：旅行リール"
              className="min-w-0 w-full"
            />
          </label>

          <button
            type="submit"
            className="btn-primary min-h-11 border-[color:var(--accent)] bg-[color:var(--accent)] text-[#ffffff]"
            disabled={
              busy ||
              !name.trim() ||
              (items !== null && items.used_slots >= items.limit)
            }
          >
            + 作成する
          </button>

          <small className="text-[color:var(--muted)]">
            利用できるプロジェクトは最大2件です。
          </small>
        </form>
      </div>
    </section>
  );
}
