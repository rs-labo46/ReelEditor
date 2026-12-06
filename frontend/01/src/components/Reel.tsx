import { useLocation, useNavigate } from "react-router-dom";
import useAuth from "../hooks/useAuth";
import useStore from "../store";
import Account from "./Account";
import Auth from "./Auth";
import { Editor } from "../editor/Editor";
import useLocalEdit from "../hooks/useLocalEdit";
import ProjectMenu from "./ProjectMenu";
import Save from "./Save";
import { useSaveEdit } from "../hooks/useSaveEdit";
import Export from "./Export";

export default function Reel() {
  const auth = useAuth();
  const editing = useLocalEdit();
  const saving = useSaveEdit();
  const user = useStore((s) => s.user);
  const navigate = useNavigate();
  const path = useLocation().pathname;
  const signup = path === "/signup";
  const login = path === "/login";
  const blocked = auth.busy || auth.checking;
  const saved =
    saving.active !== null &&
    editing.edit.savedRevision !== null &&
    editing.edit.savedRevision === editing.edit.revision;
  return (
    <main className={`app-shell ${!signup && !login ? "studio-shell" : ""}`}>
      <Account busy={blocked || saving.busy} logout={auth.logout} />
      <div
        className={`app-content ${!signup && !login ? "studio-content" : ""}`}
      >
        <div
          role="status"
          className="feedback grid gap-[8px]"
          aria-live="polite"
        >
          {auth.checking && <p>認証状態を確認中…</p>}
          {auth.notice && (signup || login || auth.checking) && (
            <p>{auth.notice}</p>
          )}
          {auth.error && (
            <p className="error" role="alert">
              {auth.error}
            </p>
          )}
        </div>
        {!auth.checking && auth.restoreError && (
          <button
            type="button"
            onClick={() => {
              void auth.retry();
            }}
          >
            状態を再確認
          </button>
        )}
        {!auth.checking && !user && (signup || login) && (
          <div className="auth-layout max-w-[1040px] grid grid-cols-[minmax(320px,1fr)_minmax(270px,.85fr)] items-center gap-[28px] my-[34px] mx-auto">
            <Auth
              signup={signup}
              blocked={blocked}
              minPassword={auth.minPassword}
              onSignup={auth.signUp}
              onLogin={auth.login}
              onSuccess={() => navigate("/", { replace: true })}
            />
            <aside
              className="auth-visual min-h-[375px] p-[30px] rounded-[18px] border border-[#393149] grid place-items-center gap-[15px]"
              aria-hidden="true"
            >
              <div className="mini-phone">
                <span className="mini-overlay">
                  YOUR STORY
                  <br />
                  9:16 / MP4
                </span>
              </div>
              <p>編集した内容は、ログインしてもこのタブで保持されます。</p>
            </aside>
          </div>
        )}
        {!auth.checking && !signup && !login && (
          <>
            {editing.error && (
              <p className="error" role="alert">
                {editing.error}
              </p>
            )}
            {editing.busy && (
              <p className="note">
                動画検査中…{" "}
                <button
                  className="btn-quiet bg-transparent border-[color:var(--border)] text-[color:var(--muted)]"
                  type="button"
                  onClick={editing.cancel}
                >
                  動画検査を中断
                </button>
              </p>
            )}
            <Editor
              edit={editing.edit}
              apply={editing.apply}
              files={editing.addFiles}
              blocked={editing.busy || saving.busy || blocked}
              isSaved={saved}
              actions={
                user ? (
                  <>
                    <ProjectMenu
                      active={saving.active}
                      blocked={blocked || editing.busy || saving.busy}
                      onOpen={(id) => {
                        if (blocked || editing.busy || saving.busy)
                          return false;
                        if (
                          editing.edit.sources.length > 0 &&
                          editing.edit.revision !==
                            editing.edit.savedRevision &&
                          !window.confirm(
                            "未保存の編集を破棄してプロジェクトを開きますか？",
                          )
                        )
                          return false;
                        void saving.open(id);
                        return true;
                      }}
                    />
                    <Save save={saving} blocked={blocked || editing.busy} />
                    <Export
                      saving={saving}
                      disabled={blocked || editing.busy || saving.busy}
                    />
                  </>
                ) : undefined
              }
              feedback={
                user ? (
                  <>
                    {(saving.note || auth.notice) && (
                      <p role="status" className="studio-message">
                        {saving.note || auth.notice}
                      </p>
                    )}
                    {saving.error && (
                      <p role="alert" className="studio-message studio-error">
                        {saving.error}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="studio-message">
                    {auth.notice && `${auth.notice}。`}
                    ゲストの編集は未保存です。再読み込みすると失われます。
                  </p>
                )
              }
            />
          </>
        )}
      </div>
    </main>
  );
}
