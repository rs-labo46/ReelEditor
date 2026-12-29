export type Project = {
  id: string;
  name: string;
  version: string;
  source_count: number;
  clip_count: number;
};

export type ProjectList = {
  projects: Project[];
  used_slots: number;
  deleting_count: number;
  limit: number;
};

export type CreateProjectInput = { name: string; create_key: string };
export type RenameProjectInput = { name: string; version: string };
export type DeleteProjectInput = { version: string; delete_contents?: boolean };
