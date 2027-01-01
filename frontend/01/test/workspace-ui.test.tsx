// @vitest-environment jsdom
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ProjectMenu from "../src/components/ProjectMenu";
import Export from "../src/components/Export";
import { Editor } from "../src/editor/Editor";
import { EMPTY } from "../src/editor/edit";
import type { EditState } from "../src/editor/types";
import type { useSaveEdit } from "../src/hooks/useSaveEdit";
import useStore from "../src/store";
import { useEditStore } from "../src/store/edit";
import * as projects from "../src/api/projectClient";
import { getConfig } from "../src/api/authClient";
import { detail } from "../src/api/saveClient";
import { ApiError } from "../src/api/errors";
import { render as renderMP4 } from "../src/media/render";

vi.mock("../src/editor/Preview", () => ({
  Preview: () => <div>プレビュー</div>,
}));
vi.mock("../src/api/projectClient", () => ({
  list: vi.fn(),
  detail: vi.fn(),
  create: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("../src/api/authClient", () => ({ getConfig: vi.fn() }));
vi.mock("../src/api/saveClient", () => ({ detail: vi.fn() }));
vi.mock("../src/media/render", () => ({ render: vi.fn() }));

const project = {
  id: "1",
  name: "旅行リール",
  version: "1",
  source_count: 1,
  clip_count: 1,
};
const active = { id: "1", name: "旅行リール", version: "1", owner: "1" };
const clients: QueryClient[] = [];
const originalShowModal = Object.getOwnPropertyDescriptor(
  HTMLDialogElement.prototype,
  "showModal",
);
const originalClose = Object.getOwnPropertyDescriptor(
  HTMLDialogElement.prototype,
  "close",
);
const revokeURL = vi.fn();

function renderExport() {
  const client = new QueryClient();
  clients.push(client);
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <Export saving={saving()} disabled={false} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

function saving(): ReturnType<typeof useSaveEdit> {
  return {
    active,
    busy: false,
    note: "",
    error: "",
    open: vi.fn(),
    save: vi.fn(),
    cancel: vi.fn(),
    onDeleted: vi.fn(),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  // jsdomには実ブラウザのshowModal/closeがないため、開閉状態だけを代替する。
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    },
  });
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, { revokeObjectURL: revokeURL }),
  );
  useStore
    .getState()
    .setUser({ id: "1", name: "利用者", email: "one@example.com" });
  vi.mocked(projects.list).mockResolvedValue({
    projects: [project],
    used_slots: 1,
    deleting_count: 0,
    limit: 2,
  });
  vi.mocked(getConfig).mockResolvedValue({
    stage: 5,
    min_password: 8,
    storage_origin: "https://example.com",
    saves: true,
    reads: true,
  });
  vi.mocked(detail).mockResolvedValue({ project, sources: [], clips: [] });
});

afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  useEditStore.getState().resetEdit();
  useStore.getState().setUser(null);
  if (originalShowModal)
    Object.defineProperty(
      HTMLDialogElement.prototype,
      "showModal",
      originalShowModal,
    );
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  if (originalClose)
    Object.defineProperty(HTMLDialogElement.prototype, "close", originalClose);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function savedEdit(): EditState {
  return {
    revision: 1,
    savedRevision: 1,
    sources: [
      {
        localId: "s1",
        file: new File(["video"], "source.mp4", { type: "video/mp4" }),
        url: "blob:source",
        info: {
          durationUs: 2_000_000,
          width: 720,
          height: 1280,
          rotation: 0,
          hasAudio: false,
          sizeBytes: 5,
          fpsNum: 30,
          fpsDen: 1,
          videoOriginUs: 0,
          audioOffsetUs: null,
          audioLayout: "none",
          videoCodec: "h264",
          audioCodec: null,
          sampleAspectRatio: { num: 1, den: 1 },
        },
      },
    ],
    clips: [
      {
        id: "c1",
        sourceId: "s1",
        startUs: 0,
        endUs: 2_000_000,
        cropX: 5000,
        cropY: 5000,
      },
    ],
  };
}

describe("TOP画面の編集メニュー", () => {
  it("動画追加の入力欄は1か所だけで、操作を編集メニューへ配置する", () => {
    const { container } = render(
      <Editor
        edit={EMPTY}
        apply={vi.fn()}
        files={vi.fn()}
        blocked={false}
        isSaved={false}
        actions={<button>MP4を書き出す</button>}
      />,
    );
    expect(container.querySelectorAll('input[type="file"]')).toHaveLength(1);
    const menu = screen.getByRole("group", { name: "編集メニュー" });
    expect(
      within(menu).getByRole("button", { name: "MP4を書き出す" }),
    ).toBeTruthy();
  });

  it("プロジェクト選択を中止したら管理画面を閉じず、許可したら閉じる", async () => {
    const onOpen = vi.fn<(id: string) => boolean>().mockReturnValue(false);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    const { container } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ProjectMenu active={null} blocked={false} onOpen={onOpen} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const dialog = container.querySelector("dialog");
    expect(dialog?.open).toBe(false);
    expect(screen.getByText("プロジェクト未選択")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "プロジェクト管理を開く" }),
    );
    expect(dialog?.open).toBe(true);
    const open = await screen.findByRole("button", { name: "編集を開く" });
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledWith("1");
    expect(dialog?.open).toBe(true);
    onOpen.mockReturnValue(true);
    fireEvent.click(open);
    expect(dialog?.open).toBe(false);
  });

  it("未保存の編集内容ではMP4を書き出せない", () => {
    const { container } = renderExport();
    expect(
      screen.getByRole("button", { name: "MP4を書き出す" }),
    ).toHaveProperty("disabled", true);
    expect(container.querySelector("dialog")?.open).toBe(false);
    expect(renderMP4).not.toHaveBeenCalled();
  });

  it("保存済み動画をボタンから書き出し、結果を閉じるとObject URLを解放する", async () => {
    const edit = savedEdit();
    useEditStore.getState().replaceEdit(edit);
    let finish: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    vi.mocked(renderMP4).mockImplementation(
      async (_plan, _name, _signal, note, progress) => {
        note("場面をつないでいます");
        progress?.(50);
        progress?.(25); // 古い通知で逆戻りしない
        await pending;
        return {
          blob: new Blob(["mp4"]),
          url: "blob:result",
          filename: "reel.mp4",
          sizeBytes: 3,
          durationUs: 2_000_000,
          width: 720,
          height: 1280,
          fps: 30,
          hasAudio: false,
        };
      },
    );
    const { container } = renderExport();
    fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
    expect(container.querySelector("dialog")?.open).toBe(true);
    await waitFor(() =>
      expect(
        screen.getByRole("progressbar").getAttribute("aria-valuenow"),
      ).toBe("50"),
    );
    expect(
      screen.queryByRole("button", { name: "MP4をダウンロード" }),
    ).toBeNull();
    finish();
    expect(
      await screen.findByRole("button", { name: "MP4をダウンロード" }),
    ).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "100",
    );
    expect(renderMP4).toHaveBeenCalledOnce();
    expect(detail).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "結果を閉じる" }));
    await waitFor(() => expect(revokeURL).toHaveBeenCalledWith("blob:result"));
    expect(container.querySelector("dialog")?.open).toBe(false);
  });
  it("設定ではゲージと処理中の文言を消してエラーだけを表示する", async () => {
    useEditStore.getState().replaceEdit(savedEdit());
    vi.mocked(getConfig).mockResolvedValue({
      stage: 4,
      min_password: 8,
      storage_origin: "https://example.com",
      saves: true,
      reads: true,
    });
    renderExport();
    fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "書き出し機能はまだ利用できません",
    );
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByText("書き出し条件を確認しています…")).toBeNull();
    expect(renderMP4).not.toHaveBeenCalled();
  });
});

function exportedFile() {
  return { blob: new Blob(["mp4"]), url: "blob:round4-output", filename: "round4.mp4", sizeBytes: 3, durationUs: 2_000_000, width: 720, height: 1280, fps: 30, hasAudio: false };
}
it("ダウンロード直前に版番号を再検査してからファイルを渡す", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  vi.mocked(renderMP4).mockResolvedValue(exportedFile());
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { expect(this.download).toBe("round4.mp4"); expect(this.href).toBe("blob:round4-output"); });
  renderExport(); fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  fireEvent.click(await screen.findByRole("button", { name: "MP4をダウンロード" }));
  await screen.findByText("ダウンロードを開始しました");
  expect(detail).toHaveBeenCalledTimes(3); expect(click).toHaveBeenCalledOnce();
  expect(vi.mocked(detail).mock.calls).toEqual([["1", "1"], ["1", "1"], ["1", "1"]]);
});
it("書き出し後にサーバーの版番号が変わった場合はダウンロードしない", async () => {
  useEditStore.getState().replaceEdit(savedEdit()); vi.mocked(renderMP4).mockResolvedValue(exportedFile());
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  renderExport(); fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  const download = await screen.findByRole("button", { name: "MP4をダウンロード" });
  vi.mocked(detail).mockResolvedValueOnce({ project: { ...project, version: "2" }, sources: [], clips: [] });
  fireEvent.click(download); expect((await screen.findByRole("alert")).textContent).toContain("保存内容が更新されています");
  expect(click).not.toHaveBeenCalled(); expect(revokeURL).toHaveBeenCalledWith("blob:round4-output");
  expect(screen.queryByRole("button", { name: "MP4をダウンロード" })).toBeNull();
});
it("完成直後の版番号不一致ではファイルURLを解放する", async () => {
  useEditStore.getState().replaceEdit(savedEdit()); vi.mocked(renderMP4).mockResolvedValue(exportedFile());
  vi.mocked(detail).mockResolvedValueOnce({ project, sources: [], clips: [] }).mockResolvedValueOnce({ project: { ...project, version: "2" }, sources: [], clips: [] });
  renderExport(); fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  expect((await screen.findByRole("alert")).textContent).toContain("保存内容が更新されています");
  expect(revokeURL).toHaveBeenCalledWith("blob:round4-output"); expect(screen.queryByRole("button", { name: "MP4をダウンロード" })).toBeNull();
});
it("書き出し中断後は完成動画を公開しない", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  vi.mocked(renderMP4).mockImplementation(async (_plan, _name, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
  }));
  renderExport(); fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  await waitFor(() => expect(renderMP4).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "書き出しを中断" }));
  expect((await screen.findByRole("alert")).textContent).toBe("書き出しを中断しました");
  expect(screen.queryByRole("button", { name: "MP4をダウンロード" })).toBeNull();
  expect(screen.queryByRole("progressbar")).toBeNull();
});
it("書き出し前に別利用者に切り替わった場合はレンダリングしない", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  vi.mocked(detail).mockImplementationOnce(async () => { useStore.getState().setUser({ id: "2", name: "別利用者", email: "two@example.com" }); return { project, sources: [], clips: [] }; });
  renderExport(); fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  expect((await screen.findByRole("alert")).textContent).toBe("ログイン状態が変わりました");
  expect(renderMP4).not.toHaveBeenCalled(); expect(screen.queryByRole("button", { name: "MP4をダウンロード" })).toBeNull();
});

it("書き出し中に編集番号が変わった場合は完成動画を破棄する", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  vi.mocked(renderMP4).mockImplementationOnce(async () => {
    const now = useEditStore.getState().edit; useEditStore.getState().replaceEdit({ ...now, revision: now.revision + 1 }); return exportedFile();
  });
  renderExport(); fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  expect((await screen.findByRole("alert")).textContent).toBe("書き出し中に編集内容が変わりました");
  expect(revokeURL).toHaveBeenCalledWith("blob:round4-output"); expect(screen.queryByRole("button", { name: "MP4をダウンロード" })).toBeNull();
});
it("書き出し処理の通信失敗後は再試行できる", async () => {
  useEditStore.getState().replaceEdit(savedEdit()); vi.mocked(renderMP4).mockRejectedValueOnce(new Error("変換失敗")).mockResolvedValueOnce(exportedFile());
  renderExport(); const start = screen.getByRole("button", { name: "MP4を書き出す" }); fireEvent.click(start);
  expect((await screen.findByRole("alert")).textContent).toBe("変換失敗"); await waitFor(() => expect(start).toHaveProperty("disabled", false));
  // ダイアログを閉じてから再試行する。
  const dialog = document.querySelector("dialog"); dialog?.close();
  fireEvent.click(start); expect(await screen.findByRole("button", { name: "MP4をダウンロード" })).toBeTruthy(); expect(renderMP4).toHaveBeenCalledTimes(2);
});
it("ダウンロードの最終確認中に編集が進んだらファイルを渡さない", async () => {
  useEditStore.getState().replaceEdit(savedEdit()); vi.mocked(renderMP4).mockResolvedValue(exportedFile());
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  renderExport(); fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" })); const download = await screen.findByRole("button", { name: "MP4をダウンロード" });
  vi.mocked(detail).mockImplementationOnce(async () => { const now = useEditStore.getState().edit; useEditStore.getState().replaceEdit({ ...now, revision: now.revision + 1 }); return { project, sources: [], clips: [] }; });
  fireEvent.click(download); expect((await screen.findByRole("alert")).textContent).toBe("保存後に動画をダウンロードしてください"); expect(click).not.toHaveBeenCalled(); expect(revokeURL).toHaveBeenCalledWith("blob:round4-output");
});

it("設定取得中にログアウトしたらプロジェクト詳細や書き出しに進まない", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  vi.mocked(getConfig).mockImplementationOnce(async () => {
    useStore.getState().setUser(null);
    return { stage: 5, min_password: 8, storage_origin: "https://example.com", saves: true, reads: true };
  });
  renderExport();
  fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  expect((await screen.findByRole("alert")).textContent).toBe("ログイン状態が変わりました");
  expect(detail).not.toHaveBeenCalled();
  expect(renderMP4).not.toHaveBeenCalled();
});

it("再編集未公開の管理画面では詳細・名前変更・削除・作成は利用でき、編集を開く操作だけ表示しない", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ProjectMenu active={null} blocked={false} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "プロジェクト管理を開く" }));
  expect(await screen.findByRole("button", { name: "詳細を見る" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "名前変更" })).toHaveProperty("disabled", false);
  expect(screen.getByRole("button", { name: "削除" })).toHaveProperty("disabled", false);
  fireEvent.change(screen.getByRole("textbox", { name: "プロジェクト名" }), { target: { value: "新規リール" } });
  expect(screen.getByRole("button", { name: /作成する/ })).toHaveProperty("disabled", false);
  expect(screen.queryByRole("button", { name: "編集を開く" })).toBeNull();
});

// 実APIと同じエラーを受けたとき、変換・結果公開・ダウンロードを中止する。
it.each([
  [409, "EXPORT_NOT_READY"],
  [409, "VERSION_CONFLICT"],
  [401, "AUTH_REQUIRED"],
  [404, "NOT_FOUND"],
  [503, "UNAVAILABLE"],
] as const)("書き出し開始前のAPIエラー %i %s を処理する", async (status, code) => {
  useEditStore.getState().replaceEdit(savedEdit());
  vi.mocked(detail).mockRejectedValueOnce(new ApiError({ kind: "HTTP_ERROR", status, code }, "書き出し確認失敗"));
  renderExport();
  fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  expect((await screen.findByRole("alert")).textContent).toBe("書き出し確認失敗");
  expect(detail).toHaveBeenCalledExactlyOnceWith("1", "1");
  expect(renderMP4).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "MP4をダウンロード" })).toBeNull();
});

it("変換後のAPIが版競合を返したら生成済みURLを破棄する", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  vi.mocked(renderMP4).mockResolvedValueOnce(exportedFile());
  vi.mocked(detail).mockResolvedValueOnce({ project, sources: [], clips: [] })
    .mockRejectedValueOnce(new ApiError({ kind: "HTTP_ERROR", status: 409, code: "VERSION_CONFLICT" }, "保存版が変更されました"));
  renderExport();
  fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  expect((await screen.findByRole("alert")).textContent).toBe("保存版が変更されました");
  expect(detail).toHaveBeenCalledTimes(2);
  expect(revokeURL).toHaveBeenCalledWith("blob:round4-output");
  expect(screen.queryByRole("button", { name: "MP4をダウンロード" })).toBeNull();
});

it("ダウンロード直前にAPIが版競合を返したらファイルを渡さない", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  vi.mocked(renderMP4).mockResolvedValueOnce(exportedFile());
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  renderExport();
  fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  const download = await screen.findByRole("button", { name: "MP4をダウンロード" });
  vi.mocked(detail).mockRejectedValueOnce(new ApiError({ kind: "HTTP_ERROR", status: 409, code: "VERSION_CONFLICT" }, "保存版が変更されました"));
  fireEvent.click(download);
  expect((await screen.findByRole("alert")).textContent).toBe("保存版が変更されました");
  expect(detail).toHaveBeenCalledTimes(3);
  expect(click).not.toHaveBeenCalled();
  expect(revokeURL).toHaveBeenCalledWith("blob:round4-output");
});

it("完成後にローカル編集が変わったら古いMP4をダウンロードしない", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  vi.mocked(renderMP4).mockResolvedValueOnce(exportedFile());
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  renderExport();
  fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  const download = await screen.findByRole("button", { name: "MP4をダウンロード" });
  expect(screen.getByLabelText("完成したMP4")).toBeTruthy();
  act(() => useEditStore.getState().replaceEdit({ ...savedEdit(), revision: 2 }));
  // 編集が変わると旧版のダウンロードボタンとプレビューはDOMから除去される。
  expect(download.isConnected).toBe(false);
  expect(screen.queryByRole("button", { name: "MP4をダウンロード" })).toBeNull();
  expect(screen.queryByLabelText("完成したMP4")).toBeNull();
  expect(screen.getByRole("button", { name: "MP4を書き出す" })).toHaveProperty("disabled", true);
  expect(detail).toHaveBeenCalledTimes(2);
  expect(click).not.toHaveBeenCalled();
  // 非表示になった完成動画のURLはダイアログを閉じた時点で解放する。
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  await waitFor(() => expect(revokeURL).toHaveBeenCalledWith("blob:round4-output"));
  expect(document.querySelector("dialog")?.open).toBe(false);
  expect(detail).toHaveBeenCalledTimes(2);
  expect(click).not.toHaveBeenCalled();
});

it("書き出し中断後に届く進捗・メッセージは画面へ反映しない", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  let notify: (() => void) | undefined;
  let finish: (() => void) | undefined;
  vi.mocked(renderMP4).mockImplementationOnce(async (_p, _n, _s, note, progress) => {
    progress?.(25);
    return new Promise(resolve => {
      notify = () => { note("古い通知"); progress?.(99); };
      finish = () => resolve(exportedFile());
    });
  });
  renderExport();
  fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  await waitFor(() => expect(notify).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: "書き出しを中断" }));
  act(() => notify?.());
  expect(screen.queryByText("古い通知")).toBeNull();
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
  await act(async () => { finish?.(); });
  await waitFor(() => expect(revokeURL).toHaveBeenCalledWith("blob:round4-output"));
  expect(screen.queryByRole("button", { name: "MP4をダウンロード" })).toBeNull();
});

it("書き出し進捗の非数値を無視する", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  let finish: (() => void) | undefined;
  vi.mocked(renderMP4).mockImplementationOnce(async (_p, _n, _s, _note, progress) => {
    progress?.(25);
    progress?.(Number.NaN);
    return new Promise(resolve => { finish = () => resolve(exportedFile()); });
  });
  renderExport();
  fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  await waitFor(() => expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25"));
  await act(async () => finish?.());
  expect(await screen.findByRole("button", { name: "MP4をダウンロード" })).toBeTruthy();
});

it("ダウンロード確認中に画面を離れたらファイルを渡さない", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  vi.mocked(renderMP4).mockResolvedValueOnce(exportedFile());
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const ui = renderExport();
  fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  const download = await screen.findByRole("button", { name: "MP4をダウンロード" });
  let finish: () => void = () => {};
  vi.mocked(detail).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ project, sources: [], clips: [] });
  }));
  fireEvent.click(download);
  await waitFor(() => expect(detail).toHaveBeenCalledTimes(3));
  ui.unmount();
  expect(revokeURL).toHaveBeenCalledWith("blob:round4-output");
  await act(async () => { finish(); });
  expect(click).not.toHaveBeenCalled();
});

it("変換処理中に画面を離れたら遅延して生成されたMP4を解放する", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  let finish: () => void = () => {};
  vi.mocked(renderMP4).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(exportedFile());
  }));
  const ui = renderExport();
  fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  await waitFor(() => expect(renderMP4).toHaveBeenCalledOnce());
  ui.unmount();
  await act(async () => { finish(); });
  expect(revokeURL).toHaveBeenCalledWith("blob:round4-output");
  expect(detail).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "MP4をダウンロード" })).toBeNull();
});

it("書き出し開始ボタンを連続操作しても動画変換を二重に開始しない", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  let finish: () => void = () => {};
  vi.mocked(renderMP4).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(exportedFile());
  }));
  renderExport();
  const button = screen.getByRole("button", { name: "MP4を書き出す" });
  // Reactの表示更新前に連続して操作が届いた場合にも、処理を1回だけ開始する。
  act(() => { fireEvent.click(button); fireEvent.click(button); });
  await waitFor(() => expect(renderMP4).toHaveBeenCalledOnce());
  expect(getConfig).toHaveBeenCalledOnce();
  expect(button).toHaveProperty("disabled", true);
  await act(async () => { finish(); });
  expect(await screen.findByRole("button", { name: "MP4をダウンロード" })).toBeTruthy();
  expect(detail).toHaveBeenCalledTimes(2);
  expect(renderMP4).toHaveBeenCalledOnce();
});


it("ダウンロードを連続操作しても確認APIとファイル取得を二重に実行しない", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  vi.mocked(renderMP4).mockResolvedValueOnce(exportedFile());
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  renderExport();
  fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  const download = await screen.findByRole("button", { name: "MP4をダウンロード" });
  let finish: () => void = () => {};
  vi.mocked(detail).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ project, sources: [], clips: [] });
  }));
  // Reactがdisabledを反映する前に、同じ操作が2回届くケース。
  act(() => { fireEvent.click(download); fireEvent.click(download); });
  expect(detail).toHaveBeenCalledTimes(3);
  expect(click).not.toHaveBeenCalled();
  expect(download).toHaveProperty("disabled", true);
  await act(async () => { finish(); });
  expect(click).toHaveBeenCalledOnce();
  expect(detail).toHaveBeenCalledTimes(3);
  expect(download).toHaveProperty("disabled", false);
  // 完了後はロックが解除され、利用者による明示的な再取得を許可する。
  fireEvent.click(download);
  await waitFor(() => expect(click).toHaveBeenCalledTimes(2));
  expect(detail).toHaveBeenCalledTimes(4);
});

it("画面更新前に編集番号が変わっても古い完成動画の取得を拒否する", async () => {
  useEditStore.getState().replaceEdit(savedEdit());
  vi.mocked(renderMP4).mockResolvedValueOnce(exportedFile());
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  renderExport();
  fireEvent.click(screen.getByRole("button", { name: "MP4を書き出す" }));
  const download = await screen.findByRole("button", { name: "MP4をダウンロード" });
  // 編集状態の更新とクリックを同じ更新バッチ内で行い、古い表示からの要求を検証する。
  act(() => {
    useEditStore.getState().replaceEdit({ ...savedEdit(), revision: 2 });
    fireEvent.click(download);
  });
  expect(screen.queryByRole("button", { name: "MP4をダウンロード" })).toBeNull();
  expect(screen.queryByLabelText("完成したMP4")).toBeNull();
  expect(detail).toHaveBeenCalledTimes(2);
  expect(click).not.toHaveBeenCalled();
  // 更新が先に反映された場合も取得不可。ダイアログを閉じればURLは必ず解放される。
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(revokeURL).toHaveBeenCalledWith("blob:round4-output");
});
