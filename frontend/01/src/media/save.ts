import type { SaveAPI } from "../api/saveClient";
import type { ClipInput, Detail, Link, Source, Upload } from "../types/save";
import { MAX_BYTES, checkEdit, validClip } from "../editor/edit.ts";
import type { EditState, LocalSource, MediaInfo } from "../editor/types";

type Ticket = { key: string; sid?: string; upload?: Upload };
export type Tickets = Map<string, Ticket>;
const keyOf = (pid: string, id: string) => pid + "-" + id;
function savedID(id: string): string | null {
  return id.startsWith("db:") ? id.slice(3) : null;
}
export function sourceID(
  pid: string,
  id: string,
  tickets: Tickets,
): string | null {
  return savedID(id) ?? tickets.get(keyOf(pid, id))?.sid ?? null;
}
export function dropTicket(pid: string, id: string, tickets: Tickets) {
  tickets.delete(keyOf(pid, id));
}

function linkURL(raw: string, origin: string, upload: boolean): URL {
  const u = new URL(raw);
  const local =
    u.origin === location.origin && u.pathname.startsWith("/__local-storage/");
  const remote =
    u.protocol === "https:" &&
    u.pathname.startsWith(
      upload ? "/storage/v1/object/upload/sign/" : "/storage/v1/object/sign/",
    );
  if (
    u.origin !== origin ||
    u.username ||
    u.password ||
    u.hash ||
    (!local && !remote)
  )
    throw new Error("動画の転送先を確認できません");
  return u;
}
function expires(l: Link): number {
  const n = Date.parse(l.expires_at);
  if (!Number.isFinite(n)) throw new Error("動画リンクの期限を確認できません");
  return n;
}
async function put(u: Upload, file: File, origin: string, signal: AbortSignal) {
  if (u.method !== "PUT" || expires(u) <= Date.now())
    throw new Error("送信リンクの期限を確認してください");
  const headers = new Headers();
  for (const { name, value } of u.headers) {
    const n = name.toLowerCase();
    if (
      headers.has(n) ||
      !(
        (n === "content-type" && value === "video/mp4") ||
        (n === "cache-control" && value === "max-age=0") ||
        (n === "x-upsert" && value === "false")
      )
    )
      throw new Error("送信の設定を確認できません");
    headers.set(n, value);
  }
  if (headers.get("content-type") !== "video/mp4")
    throw new Error("送信形式を確認できません");
  const res = await fetch(linkURL(u.url, origin, true), {
    method: "PUT",
    headers,
    body: file,
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
  });
  await res.body?.cancel();
  if (!res.ok && res.status !== 409)
    throw new Error("送信結果を確認できません。元動画の状態を確認してください");
}
async function digest(bytes: ArrayBuffer): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}
function info(s: Source): MediaInfo {
  const {
    size_bytes: size,
    duration_us: d,
    width: w,
    height: h,
    rotation: r,
    has_audio: a,
    fps_num: fn,
    fps_den: fd,
    sar_num: sn,
    sar_den: sd,
    video_origin_us: o,
    audio_offset_us: off,
    audio_layout: l,
  } = s;
  if (
    s.state !== "ready" ||
    s.delete_pending ||
    size === null ||
    size < 1 ||
    size > MAX_BYTES ||
    d === null ||
    d < 1 ||
    d > 60_000_000 ||
    w === null ||
    h === null ||
    w < 1 ||
    h < 1 ||
    Math.min(w, h) > 1080 ||
    Math.max(w, h) > 1920 ||
    r === null ||
    ![0, 90, 180, 270].includes(r) ||
    fn === null ||
    fd === null ||
    fn < 1 ||
    fd < 1 ||
    fn > 30 * fd ||
    sn === null ||
    sd === null ||
    sn < 1 ||
    sd < 1 ||
    sn > 8 * sd ||
    sd > 8 * sn ||
    o === null ||
    a === null ||
    (a && (off === null || (l !== "mono" && l !== "stereo"))) ||
    (!a && off !== null) ||
    !s.sha256 ||
    !/^[0-9a-f]{64}$/.test(s.sha256)
  ) {
    throw new Error("保存した動画の検査情報が正しくありません");
  }
  return {
    sizeBytes: size,
    durationUs: d,
    width: w,
    height: h,
    rotation: r,
    hasAudio: a,
    fpsNum: fn,
    fpsDen: fd,
    videoOriginUs: o,
    audioOffsetUs: off,
    audioLayout: l ?? "",
    videoCodec: "h264",
    audioCodec: a ? "aac" : null,
    sampleAspectRatio: { num: sn, den: sd },
  };
}
async function get(
  l: Link,
  origin: string,
  signal: AbortSignal,
): Promise<Response | null> {
  if (expires(l) <= Date.now()) return null;
  return fetch(linkURL(l.url, origin, false), {
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal,
  });
}
export async function savedFile(
  api: SaveAPI,
  pid: string,
  s: Source,
  origin: string,
  signal: AbortSignal,
): Promise<File> {
  const m = info(s),
    timed = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  let r = await get(await api.readURL(pid, s.id, timed), origin, timed);
  if (!r || [400, 401, 403, 404].includes(r.status)) {
    await r?.body?.cancel();
    r = await get(await api.readURL(pid, s.id, timed), origin, timed);
  }
  if (!r?.ok || !r.body) throw new Error("保存した動画を取得できませんでした");
  const bytes = new Uint8Array(m.sizeBytes),
    reader = r.body.getReader();
  let at = 0;
  try {
    for (;;) {
      const x = await reader.read();
      if (x.done) break;
      if (at + x.value.length > bytes.length)
        throw new Error("保存した動画の容量が一致しません");
      bytes.set(x.value, at);
      at += x.value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (at !== bytes.length || (await digest(bytes.buffer)) !== s.sha256)
    throw new Error("保存した動画の中身が一致しません");
  signal.throwIfAborted();
  return new File([bytes], s.original_name, { type: "video/mp4" });
}
function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      window.clearTimeout(t);
      signal.removeEventListener("abort", stop);
    };
    const stop = () => {
      done();
      reject(signal.reason);
    };
    const t = window.setTimeout(() => {
      done();
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}
export async function saveEdit(
  api: SaveAPI,
  e: EditState,
  d: Detail,
  origin: string,
  tickets: Tickets,
  signal: AbortSignal,
  note: (s: string) => void,
) {
  checkEdit(e, true);
  const pid = d.project.id,
    ids = new Map<string, string>();
  for (const local of e.sources) {
    const saved = savedID(local.localId);
    if (saved) {
      ids.set(local.localId, saved);
      continue;
    }
    const key = keyOf(pid, local.localId);
    const ticket = tickets.get(key) ?? { key: crypto.randomUUID() };
    tickets.set(key, ticket);
    note(local.file.name + " を確認しています");
    let s: Source;
    if (ticket.sid) {
      s = await api.source(pid, ticket.sid, signal);
    } else {
      const r = await api.reserve(pid, ticket.key, local.file.name, signal);
      s = r.source;
      ticket.sid = s.id;
      ticket.upload = r.upload ?? undefined;
    }
    if (s.state === "reserved" && !s.delete_pending) {
      //再試行の前に状況を確認すること。PUT応答が失われた場合でも、データが既に保存されている可能性があるため
      if (
        !ticket.upload ||
        !ticket.sid ||
        expires(ticket.upload) <= Date.now()
      ) {
        s = await api.complete(pid, s.id, signal);
      } else {
        const known = await api.complete(pid, s.id, signal);
        if (known.state === "reserved") {
          await put(ticket.upload, local.file, origin, signal);
          s = await api.complete(pid, s.id, signal);
        } else {
          s = known;
        }
      }
    }
    for (
      let i = 0;
      i < 24 && s.state === "validating" && !s.delete_pending;
      i++
    ) {
      ticket.upload = undefined;
      await pause(2500, signal);
      s = await api.source(pid, s.id, signal);
    }
    if (s.state === "expired") {
      tickets.delete(key);
      throw new Error("元動画の予約が失効しました。もう一度保存してください");
    }
    if (s.state === "invalid" || s.delete_pending)
      throw new Error(
        "この元動画を保存できません。動画の状態を確認してください",
      );
    if (s.state !== "ready")
      throw new Error(
        "動画は到着または検査待ちです。時間をおいて状態を確認してください",
      );
    ticket.upload = undefined;
    if (
      s.size_bytes !== local.file.size ||
      s.sha256 !== (await digest(await local.file.arrayBuffer()))
    )
      throw new Error("保存先の動画と端末の動画が一致しません");
    ids.set(local.localId, s.id);
  }
  const clips: ClipInput[] = e.clips.map((c) => {
    const id = ids.get(c.sourceId);
    if (!id) throw new Error("場面の元動画を確認できません");
    return {
      source_id: id,
      start_us: c.startUs,
      end_us: c.endUs,
      crop_x: c.cropX,
      crop_y: c.cropY,
    };
  });
  note("編集内容を保存しています");
  return api.save(pid, d.project.version, clips, signal);
}
export async function loadEdit(
  api: SaveAPI,
  d: Detail,
  origin: string,
  signal: AbortSignal,
): Promise<EditState> {
  const sources: LocalSource[] = [];
  try {
    for (const s of d.sources.filter(
      (x) => x.state === "ready" && !x.delete_pending,
    )) {
      const file = await savedFile(api, d.project.id, s, origin, signal);
      sources.push({
        localId: "db:" + s.id,
        file,
        info: info(s),
        url: URL.createObjectURL(file),
      });
    }
    const clips = d.clips.map((c) => ({
      id: crypto.randomUUID(),
      sourceId: "db:" + c.source_id,
      startUs: c.start_us,
      endUs: c.end_us,
      cropX: c.crop_x,
      cropY: c.crop_y,
    }));
    if (
      clips.some(
        (c) =>
          !validClip(
            c,
            sources.find((x) => x.localId === c.sourceId),
          ),
      )
    )
      throw new Error("保存した場面を再現できません");
    return { sources, clips, revision: 0, savedRevision: 0 };
  } catch (e) {
    for (const x of sources) URL.revokeObjectURL(x.url);
    throw e;
  }
}
