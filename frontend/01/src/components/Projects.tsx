import { useState, type FormEvent } from "react";

//一覧と詳細を取得するフックを使用する
import { useProject, useProjects } from "../hooks/useProjects";

export default function Projects({
  onOpen,
}: { onOpen?: (id: string) => void } = {}) {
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
      className="panel projects-panel my-4 min-w-0 rounded-[var(--radius)] border border-[color:var(--border)] bg-[color:var(--surface)] p-3 shadow-[0_9px_24px_#00000017] sm:p-5 lg:p-[22px]"
      aria-label="プロジェクト管理"
    >
      {/*プロジェクト一覧の見出し*/}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="mb-2 text-[11px] font-extrabold tracking-[.14em] text-[#b4a1ff] uppercase">
            PROJECT LIBRARY
          </div>
          <h2>プロジェクト</h2>
        </div>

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
            {error instanceof Error
              ? error.message
              : "プロジェクト操作に失敗しました"}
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

      {/*スマホは1列、PCは2列で表示する*/}
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(240px,320px)] lg:gap-[18px]">
        <div className="order-2 min-w-0 lg:order-1">
          {/*取得できた一覧だけを表示する*/}
          {items && items.projects.length > 0 ? (
            <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 xl:grid-cols-[repeat(auto-fill,minmax(185px,1fr))]">
              {items.projects.map((project) => (
                <li
                  key={project.id}
                  className="min-w-0 rounded-xl border border-[color:var(--border)] bg-[color:var(--surface-2)] p-3"
                >
                  <div
                    className="mb-3 grid h-[74px] place-items-center rounded-lg bg-[#302640] text-2xl text-[#e9e1ff]"
                    aria-hidden="true"
                  >
                    ▣
                  </div>

                  <div className="grid min-w-0 gap-1">
                    <strong className="min-w-0 break-words">
                      {project.name}
                    </strong>
                    <small>バージョン {project.version}</small>
                  </div>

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
                    className="mt-3 min-h-11 w-full"
                  >
                    {selectedId === project.id ? "詳細を閉じる" : "詳細を見る"}
                  </button>

                  {onOpen && (
                    <button
                      type="button"
                      className="mt-2 min-h-11 w-full rounded-lg bg-white px-3 font-semibold text-black"
                      disabled={busy}
                      onClick={() => onOpen(project.id)}
                    >
                      編集を開く
                    </button>
                  )}
                  {/* プロジェクト名変更と削除*/}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      className="min-h-11 flex-1"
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
                      className="btn-danger min-h-11 flex-1 border-[#70424b] bg-[#311b23] text-[#ffb7b7]"
                      disabled={busy}
                      onClick={() => {
                        if (
                          !window.confirm("空のプロジェクトを削除しますか？")
                        ) {
                          return;
                        }

                        void remove(project.id, project.version)
                          .then(() => {
                            //削除後に詳細表示も閉じる
                            if (selectedId === project.id) {
                              setSelectedId(null);
                            }
                          })
                          .catch(() => {});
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
                  {selectedProject.error instanceof Error
                    ? selectedProject.error.message
                    : "詳細の取得に失敗しました"}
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

        {/*スマホは上段、PCは右側に作成フォームを配置*/}
        <form
          className="order-1 grid min-w-0 gap-3 rounded-xl border border-[color:var(--border)] bg-[#1a1c27] p-4 lg:order-2 lg:p-5"
          onSubmit={create}
        >
          <div className="text-[11px] font-extrabold tracking-[.14em] text-[#b4a1ff] uppercase">
            NEW PROJECT
          </div>

          <h3>新しいプロジェクト</h3>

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
            className="btn-primary min-h-11 border-[color:var(--accent)] bg-[color:var(--accent)] text-[#11131a]"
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
