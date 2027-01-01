import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dropTicket, loadEdit, savedFile, saveEdit, sourceID, type Tickets } from "../src/media/save";
import type { SaveAPI } from "../src/api/saveClient";
import type { Detail, Source, Upload } from "../src/types/save";
import type { EditState, MediaInfo } from "../src/editor/types";
import { createHash } from "node:crypto";

const origin = "https://storage.example.test";
const bytes = new Uint8Array([1, 2, 3, 4]);
const hash = createHash("sha256").update(bytes).digest("hex");
const info: MediaInfo = { durationUs: 2_000_000, width: 720, height: 1280, rotation: 0, hasAudio: false, sizeBytes: 4, fpsNum: 30, fpsDen: 1, videoOriginUs: 0, audioOffsetUs: null, audioLayout: "", videoCodec: "h264", audioCodec: null, sampleAspectRatio: { num: 1, den: 1 } };
const ready: Source = { id: "2", original_name: "sample.mp4", state: "ready", size_bytes: 4, duration_us: 2_000_000, width: 720, height: 1280, rotation: 0, fps_num: 30, fps_den: 1, sar_num: 1, sar_den: 1, video_origin_us: 0, audio_offset_us: null, audio_layout: "", has_audio: false, sha256: hash, failure_code: null, delete_pending: false, upload_expires_at: null };
const project = { id: "1", name: "demo", version: "3", source_count: 1, clip_count: 1 };
const clip = { source_id: "2", start_us: 0, end_us: 2_000_000, crop_x: 5000, crop_y: 5000 };
const d: Detail = { project, sources: [ready], clips: [clip] };
const signal = () => new AbortController().signal;
const link = () => ({ url: origin + "/storage/v1/object/sign/videos/2?token=test", expires_at: new Date(Date.now() + 60_000).toISOString() });
const upload = (): Upload => ({ ...link(), url: origin + "/storage/v1/object/upload/sign/videos/2?token=test", method: "PUT", headers: [{ name: "Content-Type", value: "video/mp4" }, { name: "x-upsert", value: "false" }] });
function api() {
  return { reserve: vi.fn<SaveAPI["reserve"]>().mockResolvedValue({ source: ready, upload: null }), source: vi.fn<SaveAPI["source"]>().mockResolvedValue(ready), complete: vi.fn<SaveAPI["complete"]>().mockResolvedValue(ready), readURL: vi.fn<SaveAPI["readURL"]>().mockImplementation(async () => link()), save: vi.fn<SaveAPI["save"]>().mockResolvedValue({ project, clips: [clip] }) };
}
function edit(id = "local-1"): EditState {
  return { sources: [{ localId: id, file: new File([bytes], "sample.mp4", { type: "video/mp4" }), url: "blob:input", info }], clips: [{ id: "clip", sourceId: id, startUs: 0, endUs: 2_000_000, cropX: 5000, cropY: 5000 }], revision: 1, savedRevision: null };
}
const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubGlobal("location", { origin: "http://localhost:3000" });
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  fetchMock.mockReset().mockImplementation(async () => new Response(bytes));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });

it("署名URLから取得した動画を実際のSHA-256で検証し、認証情報を送信しない", async () => {
  const a = api();
  const f = await savedFile(a, "1", ready, origin, signal());
  expect(f.name).toBe("sample.mp4"); expect(f.type).toBe("video/mp4");
  expect(new Uint8Array(await f.arrayBuffer())).toEqual(bytes);
  expect(fetchMock).toHaveBeenCalledWith(new URL(link().url), expect.objectContaining({ credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer" }));
});
it.each([400, 401, 403, 404])("取得リンクが拒否された場合は一度だけ再発行する: %i", async status => {
  const a = api(); fetchMock.mockResolvedValueOnce(new Response(null, { status }));
  await expect(savedFile(a, "1", ready, origin, signal())).resolves.toMatchObject({ size: 4 });
  expect(a.readURL).toHaveBeenCalledTimes(2); expect(fetchMock).toHaveBeenCalledTimes(2);
});
it("期限切れURLには通信せず新しいリンクを取得する", async () => {
  const a = api(); a.readURL.mockResolvedValueOnce({ ...link(), expires_at: "2000-01-01T00:00:00Z" });
  await savedFile(a, "1", ready, origin, signal());
  expect(a.readURL).toHaveBeenCalledTimes(2); expect(fetchMock).toHaveBeenCalledOnce();
});
it.each(["https://evil.example.test/storage/v1/object/sign/a", "https://storage.example.test/wrong", "https://user@storage.example.test/storage/v1/object/sign/a", "https://storage.example.test/storage/v1/object/sign/a#secret"])("許可外の転送先を拒否: %s", async url => {
  const a = api(); a.readURL.mockResolvedValue({ ...link(), url });
  await expect(savedFile(a, "1", ready, origin, signal())).rejects.toThrow("転送先");
  expect(fetchMock).not.toHaveBeenCalled();
});
it.each([new Uint8Array([1, 2]), new Uint8Array([1, 2, 3, 4, 5]), new Uint8Array([4, 3, 2, 1])].map(data => ({ data })))("容量不足・超過・ハッシュ不一致を拒否 %#", async ({ data }) => {
  fetchMock.mockImplementation(async () => new Response(data));
  await expect(savedFile(api(), "1", ready, origin, signal())).rejects.toThrow(/容量|中身/);
});
it("再発行しても取得失敗なら処理を止める", async () => {
  const a = api(); fetchMock.mockImplementation(async () => new Response(null, { status: 403 }));
  await expect(savedFile(a, "1", ready, origin, signal())).rejects.toThrow("取得できません");
  expect(a.readURL).toHaveBeenCalledTimes(2);
});
it.each<Partial<Source>>([{ state: "invalid" }, { delete_pending: true }, { size_bytes: 0 }, { duration_us: null }, { rotation: 45 }, { fps_num: 31 }, { sar_den: 0 }, { has_audio: true }, { sha256: "wrong" }])("不正な検査情報は取得前に拒否 %#", async patch => {
  const a = api(); await expect(savedFile(a, "1", { ...ready, ...patch }, origin, signal())).rejects.toThrow("検査情報");
  expect(a.readURL).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
});
it("保存済み動画を復元し、検査待ち・削除予定の素材は取得しない", async () => {
  const a = api(); const revoke = vi.spyOn(URL, "revokeObjectURL");
  const result = await loadEdit(a, { ...d, sources: [ready, { ...ready, id: "3", state: "validating" }, { ...ready, id: "4", delete_pending: true }] }, origin, signal());
  expect(result.sources.map(s => s.localId)).toEqual(["db:2"]);
  expect(result.clips[0]).toMatchObject({ sourceId: "db:2", endUs: 2_000_000 }); expect(result.savedRevision).toBe(0);
  expect(a.readURL).toHaveBeenCalledOnce(); expect(revoke).not.toHaveBeenCalled();
  for (const s of result.sources) URL.revokeObjectURL(s.url);
});
it("復元できない場面が含まれる場合は作成済みURLを解放する", async () => {
  const create = vi.spyOn(URL, "createObjectURL"); const revoke = vi.spyOn(URL, "revokeObjectURL");
  await expect(loadEdit(api(), { ...d, clips: [{ ...clip, source_id: "999" }] }, origin, signal())).rejects.toThrow("場面を再現");
  expect(create).toHaveBeenCalledOnce(); expect(revoke).toHaveBeenCalledExactlyOnceWith(create.mock.results[0].value);
});
it("保存済み素材は再アップロードせず版番号付きで保存する", async () => {
  const a = api(); const s = signal(); const tickets: Tickets = new Map();
  await saveEdit(a, edit("db:2"), d, origin, tickets, s, vi.fn());
  expect(a.reserve).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
  expect(a.save).toHaveBeenCalledExactlyOnceWith("1", "3", [clip], s);
});
it("予約、到着確認、PUT、再確認、編集保存の順番を守る", async () => {
  const a = api(); const tickets: Tickets = new Map(); const reserved = { ...ready, state: "reserved" as const };
  a.reserve.mockResolvedValue({ source: reserved, upload: upload() }); a.complete.mockResolvedValueOnce(reserved);
  await saveEdit(a, edit(), d, origin, tickets, signal(), vi.fn());
  expect(a.complete).toHaveBeenCalledTimes(2); expect(fetchMock).toHaveBeenCalledOnce();
  expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "PUT", credentials: "omit", redirect: "error" });
  expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("x-upsert")).toBe("false");
  expect(a.reserve.mock.invocationCallOrder[0]).toBeLessThan(a.complete.mock.invocationCallOrder[0]);
  expect(a.complete.mock.invocationCallOrder[0]).toBeLessThan(fetchMock.mock.invocationCallOrder[0]);
  expect(fetchMock.mock.invocationCallOrder[0]).toBeLessThan(a.complete.mock.invocationCallOrder[1]);
  expect(a.complete.mock.invocationCallOrder[1]).toBeLessThan(a.save.mock.invocationCallOrder[0]);
  expect(sourceID("1", "local-1", tickets)).toBe("2");
  dropTicket("1", "local-1", tickets); expect(sourceID("1", "local-1", tickets)).toBeNull();
});
it("送信済みの予約を再利用し同じ素材を再送しない", async () => {
  const a = api(); const tickets: Tickets = new Map();
  await saveEdit(a, edit(), d, origin, tickets, signal(), vi.fn());
  await saveEdit(a, edit(), d, origin, tickets, signal(), vi.fn());
  expect(a.reserve).toHaveBeenCalledOnce(); expect(a.source).toHaveBeenCalledOnce(); expect(fetchMock).not.toHaveBeenCalled();
});
it.each(["invalid", "expired", "reserved"] as const)("未検証・失効素材では編集を保存しない: %s", async state => {
  const a = api(); const tickets: Tickets = new Map(); const rejected = { ...ready, state };
  a.reserve.mockResolvedValue({ source: rejected, upload: null }); a.complete.mockResolvedValue(rejected);
  await expect(saveEdit(a, edit(), d, origin, tickets, signal(), vi.fn())).rejects.toThrow();
  expect(a.save).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
  if (state === "expired") expect(tickets.size).toBe(0);
});
it("保存先のハッシュが異なる場合は編集を更新しない", async () => {
  const a = api(); a.reserve.mockResolvedValue({ source: { ...ready, sha256: "0".repeat(64) }, upload: null });
  await expect(saveEdit(a, edit(), d, origin, new Map(), signal(), vi.fn())).rejects.toThrow("一致しません");
  expect(a.save).not.toHaveBeenCalled();
});
it.each([[{ name: "Authorization", value: "Bearer secret" }], [{ name: "Content-Type", value: "text/html" }], [], [{ name: "Content-Type", value: "video/mp4" }, { name: "content-type", value: "video/mp4" }]].map(headers => ({ headers })))("不正なアップロードヘッダーを拒否 %#", async ({ headers }) => {
  const a = api(); const reserved = { ...ready, state: "reserved" as const };
  a.reserve.mockResolvedValue({ source: reserved, upload: { ...upload(), headers } }); a.complete.mockResolvedValue(reserved);
  await expect(saveEdit(a, edit(), d, origin, new Map(), signal(), vi.fn())).rejects.toThrow(/送信の設定|送信形式/);
  expect(fetchMock).not.toHaveBeenCalled(); expect(a.save).not.toHaveBeenCalled();
});
it("検査中は完了まで待ち、readyになってから保存する", async () => {
  vi.useFakeTimers(); vi.stubGlobal("window", { setTimeout, clearTimeout });
  const a = api(); a.reserve.mockResolvedValue({ source: { ...ready, state: "validating" }, upload: null });
  const pending = saveEdit(a, edit(), d, origin, new Map(), signal(), vi.fn());
  await vi.advanceTimersByTimeAsync(2499); expect(a.source).not.toHaveBeenCalled(); expect(a.save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1); await pending; expect(a.source).toHaveBeenCalledOnce(); expect(a.save).toHaveBeenCalledOnce();
});
it("検査待ちの中断で問い合わせと保存を停止する", async () => {
  vi.useFakeTimers(); vi.stubGlobal("window", { setTimeout, clearTimeout });
  const a = api(); const ac = new AbortController(); a.reserve.mockResolvedValue({ source: { ...ready, state: "validating" }, upload: null });
  const pending = saveEdit(a, edit(), d, origin, new Map(), ac.signal, vi.fn());
  const assertion = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(1); ac.abort(); await assertion;
  expect(a.source).not.toHaveBeenCalled(); expect(a.save).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
});

it("期限切れアップロードURLを使わず既に保存済みの素材を再利用する", async () => {
  const a = api(); const reserved = { ...ready, state: "reserved" as const };
  a.reserve.mockResolvedValue({ source: reserved, upload: { ...upload(), expires_at: "2000-01-01T00:00:00Z" } });
  await saveEdit(a, edit(), d, origin, new Map(), signal(), vi.fn());
  expect(a.complete).toHaveBeenCalledOnce(); expect(fetchMock).not.toHaveBeenCalled(); expect(a.save).toHaveBeenCalledOnce();
});
it("Cache-Controlの許可値だけを送信し、409でも完了APIで実データを確認する", async () => {
  const a = api(); const reserved = { ...ready, state: "reserved" as const }; const u = upload();
  a.reserve.mockResolvedValue({ source: reserved, upload: { ...u, headers: [...u.headers, { name: "Cache-Control", value: "max-age=0" }] } });
  a.complete.mockResolvedValueOnce(reserved).mockResolvedValueOnce(ready);
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 409 }));
  await saveEdit(a, edit(), d, origin, new Map(), signal(), vi.fn());
  expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("cache-control")).toBe("max-age=0"); expect(a.complete).toHaveBeenCalledTimes(2); expect(a.save).toHaveBeenCalledOnce();
});

it.each(["mono", "stereo"] as const)("保存済みの%s音声情報を復元する", async audio_layout => {
  const a = api();
  const result = await loadEdit(a, { ...d, sources: [{ ...ready, has_audio: true, audio_layout, audio_offset_us: 0 }] }, origin, signal());
  try {
    expect(result.sources[0].info).toMatchObject({ hasAudio: true, audioCodec: "aac", audioLayout: audio_layout, audioOffsetUs: 0 });
    expect(result.clips[0].sourceId).toBe("db:2");
    expect(a.readURL).toHaveBeenCalledOnce();
  } finally { for (const source of result.sources) URL.revokeObjectURL(source.url); }
});

it("期限が不正な読み取りリンクでは通信を実行しない", async () => {
  const a = api();
  a.readURL.mockResolvedValueOnce({ ...link(), expires_at: "invalid" });
  await expect(savedFile(a, "1", ready, origin, signal())).rejects.toThrow("動画リンクの期限を確認できません");
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each<Partial<Source>>([{ sha256: null }, { audio_offset_us: 0 }, { has_audio: true, audio_offset_us: 0, audio_layout: "5.1" }])("矛盾した検査情報を取得前に拒否する %#", async patch => {
  const a = api();
  await expect(savedFile(a, "1", { ...ready, ...patch }, origin, signal())).rejects.toThrow("検査情報");
  expect(a.readURL).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
});

it("アップロード先が503を返した場合は編集保存へ進まない", async () => {
  const a = api(); const reserved = { ...ready, state: "reserved" as const };
  a.reserve.mockResolvedValue({ source: reserved, upload: upload() });
  a.complete.mockResolvedValue(reserved);
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(saveEdit(a, edit(), d, origin, new Map(), signal(), vi.fn())).rejects.toThrow("送信結果を確認できません");
  expect(a.complete).toHaveBeenCalledOnce(); expect(fetchMock).toHaveBeenCalledOnce(); expect(a.save).not.toHaveBeenCalled();
});

it("PUT以外を指定したアップロードリンクには送信しない", async () => {
  const a = api(); const reserved = { ...ready, state: "reserved" as const };
  a.reserve.mockResolvedValue({ source: reserved, upload: { ...upload(), method: "POST" } });
  a.complete.mockResolvedValue(reserved);
  await expect(saveEdit(a, edit(), d, origin, new Map(), signal(), vi.fn())).rejects.toThrow("送信リンクの期限を確認してください");
  expect(fetchMock).not.toHaveBeenCalled(); expect(a.save).not.toHaveBeenCalled();
});

it("同一オリジンの開発用ストレージでは保存済み動画を取得できる", async () => {
  const a = api(); const localOrigin = "http://localhost:3000";
  const url = localOrigin + "/__local-storage/read/2?token=test";
  a.readURL.mockResolvedValue({ ...link(), url });
  await expect(savedFile(a, "1", ready, localOrigin, signal())).resolves.toMatchObject({ size: 4 });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(new URL(url), expect.objectContaining({ credentials: "omit", redirect: "error" }));
});

it("送信済みで検査完了の予約は有効なPUTリンクが残っていても再送しない", async () => {
  const a = api();
  a.reserve.mockResolvedValue({ source: { ...ready, state: "reserved" }, upload: upload() });
  a.complete.mockResolvedValueOnce(ready);
  const s = signal();
  await saveEdit(a, edit(), d, origin, new Map(), s, vi.fn());
  expect(a.complete).toHaveBeenCalledOnce();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(a.save).toHaveBeenCalledExactlyOnceWith("1", "3", [clip], s);
});

it("音声なしで音声レイアウトがnullなら空文字として復元する", async () => {
  const a = api();
  const loaded = await loadEdit(a, { ...d, sources: [{ ...ready, audio_layout: null }] }, origin, signal());
  try {
    expect(loaded.sources[0].info).toMatchObject({ hasAudio: false, audioLayout: "", audioCodec: null });
    expect(loaded.clips[0].sourceId).toBe("db:2");
  } finally { for (const source of loaded.sources) URL.revokeObjectURL(source.url); }
});

it("受信容量超過時にストリームのキャンセルまで失敗しても容量エラーを維持する", async () => {
  const cancel = vi.fn(() => Promise.reject(new Error("cancel failed")));
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(5)); },
    cancel,
  });
  fetchMock.mockResolvedValueOnce(new Response(stream));
  await expect(savedFile(api(), "1", ready, origin, signal())).rejects.toThrow("容量が一致しません");
  expect(cancel).toHaveBeenCalledOnce();
  expect(stream.locked).toBe(false);
});


it("素材の確認結果に有効なIDがなければ編集保存を送信しない", async () => {
  const a = api();
  // API境界の異常に対しても空のsource_idを送らないことを確認する。
  a.reserve.mockResolvedValueOnce({ source: { ...ready, id: "" }, upload: null });
  await expect(saveEdit(a, edit(), d, origin, new Map(), signal(), vi.fn()))
    .rejects.toThrow("場面の元動画を確認できません");
  expect(a.reserve).toHaveBeenCalledOnce();
  expect(a.save).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});
