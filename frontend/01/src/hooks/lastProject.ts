//タブ内で最後に開いたプロジェクトIDだけを保存する。
//動画・編集内容・認証情報は保存しない。実データはAPIから取得する。
const prefix = "reeleditor-last-project:";
const valid = (id: string) => /^[1-9][0-9]*$/.test(id);

export function rememberProject(userId: string, projectId: string): void {
  if (!valid(userId) || !valid(projectId)) return;
  try {
    sessionStorage.setItem(prefix + userId, projectId);
  } catch {
    //タブの記憶機能が利用できなくても、保存APIの成功は取り消さない。
  }
}

export function lastProject(userId: string): string | null {
  if (!valid(userId)) return null;
  try {
    const id = sessionStorage.getItem(prefix + userId);
    return id && valid(id) ? id : null;
  } catch {
    return null;
  }
}

export function forgetProject(userId: string, projectId: string): void {
  try {
    if (lastProject(userId) === projectId)
      sessionStorage.removeItem(prefix + userId);
  } catch {
    //次回は手動で開き直せる。
  }
}
