import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import useAuth from "../hooks/useAuth";
import useStore from "../store";
import { useEditStore } from "../store/edit";
import Account from "./Account";
import Auth from "./Auth";
import { Editor } from "../editor/Editor";
import useLocalEdit from "../hooks/useLocalEdit";
import ProjectMenu from "./ProjectMenu";
import Save from "./Save";
import { useSaveEdit } from "../hooks/useSaveEdit";
import Export from "./Export";
import { lastProject } from "../hooks/lastProject";
import Retirement from "./Retirement";

export default function Reel() {
  const [retiringOwner, setRetiringOwner] = useState<string | null>(null);
  const auth = useAuth();
  const stage = auth.config?.stage ?? 0;
  const canRead =
    stage >= 4 && auth.config?.reads === true && !!auth.config.storage_origin;
  const canSave = stage >= 4 && auth.config?.saves === true;
  const editing = useLocalEdit();
  const saving = useSaveEdit();
  const user = useStore((s) => s.user);
  const navigate = useNavigate();
  const location = useLocation();
  const path = location.pathname;
  const signup = path === "/signup";
  const login = path === "/login";
  const blocked = auth.busy || auth.checking;
  const restored = useRef(false);
  // 初回の認証復元後だけ、同じ利用者の最後のプロジェクトを開く。
  // ログイン・会員登録後や未保存のゲスト編集を自動的に上書きしない。
  useEffect(() => {
    if (auth.checking || auth.restoreError || stage === 0 || restored.current)
      return;
    restored.current = true;
    if (!canRead || !user || signup || login) return;
    const id = lastProject(user.id);
    if (!id) return;
    void Promise.resolve().then(() => {
      if (
        useStore.getState().user?.id === user.id &&
        useEditStore.getState().edit.sources.length === 0 &&
        !saving.active &&
        !editing.busy
      )
        return saving.open(id);
    });
  }, [
    auth.checking,
    auth.restoreError,
    stage,
    canRead,
    user,
    signup,
    login,
    saving,
    editing.busy,
  ]);
  const saved =
    saving.active !== null &&
    editing.edit.savedRevision !== null &&
    editing.edit.savedRevision === editing.edit.revision;
  return (
    <main className={`app-shell ${!signup && !login ? "studio-shell" : ""}`}>
      <Account
        busy={blocked || saving.busy}
        logout={auth.logout}
        onRetire={
          user && stage >= 6 ? () => setRetiringOwner(user.id) : undefined
        }
      />
      <div
        className={`app-content ${!signup && !login ? "studio-content" : ""}`}
      >
        <div
          role="status"
          className="feedback grid gap-[8px]"
          aria-live="polite"
        >
          {login && !user && location.state?.sessionExpired === true && (
            <p>ログイン状態を確認できません。もう一度ログインしてください。</p>
          )}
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
              className="auth-visual min-h-[375px] p-[30px] rounded-[18px] border border-[#d6d9de] grid place-items-center gap-[15px]"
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
        {!auth.checking && stage >= 6 && user && retiringOwner === user.id && (
          <Retirement
            onCancel={() => setRetiringOwner(null)}
            onComplete={() => {
              setRetiringOwner(null);
              navigate("/", { replace: true });
            }}
          />
        )}
        {!auth.checking &&
          !signup &&
          !login &&
          !(stage >= 6 && user && retiringOwner === user.id) && (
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
                  user && stage >= 3 ? (
                    <>
                      <ProjectMenu
                        active={saving.active}
                        blocked={blocked || editing.busy || saving.busy}
                        onOpen={
                          canRead
                            ? (id) => {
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
                              }
                            : undefined
                        }
                      />
                      {canSave && (
                        <Save save={saving} blocked={blocked || editing.busy} />
                      )}
                      {stage >= 5 && canRead && canSave && (
                        <Export
                          saving={saving}
                          disabled={blocked || editing.busy || saving.busy}
                        />
                      )}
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
