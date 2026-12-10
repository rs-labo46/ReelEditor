// @vitest-environment jsdom
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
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
