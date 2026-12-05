import type { Project } from "../types/project";
import { nat, record, str } from "./parse";

// API応答をProjectへ変換
export function parseProject(x: unknown): Project {
  const v = record(x);
  return {
    id: str(v.id),
    name: str(v.name),
    version: str(v.version),
    source_count: nat(v.source_count),
    clip_count: nat(v.clip_count),
  };
}
