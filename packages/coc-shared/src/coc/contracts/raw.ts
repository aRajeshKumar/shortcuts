/**
 * `GET /api/raw`: the one route serving file bytes a browser loads by URL.
 * The query names the file the way FileService does: `root` is the root kind,
 * `id` the root id, `name` the root name (a named notes root, or an artifact
 * id), `path` the file. `path` goes last so a URL kept in Markdown ends with
 * it.
 */

/** Root kinds `/api/raw` serves. */
export type RawRootKind = 'repo' | 'notes' | 'project-files' | 'artifact' | 'capture';

export interface RawFileRef {
  root: RawRootKind;
  /** Repo (workspace) id, project id for `project-files`, or the id of a simulator's picture or film. */
  id: string;
  /** Named notes root, or the artifact id. */
  name?: string;
  path?: string;
  /** Serve as an attachment. */
  download?: boolean;
  /** `html`: an opted-in local HTML file, sandboxed (repo roots). */
  as?: 'html';
}

/** Path (under the API base, e.g. `/api`) of a file's raw bytes. */
export function rawFilePath(ref: RawFileRef): string {
  const params = [`root=${ref.root}`, `id=${encodeURIComponent(ref.id)}`];
  if (ref.name) params.push(`name=${encodeURIComponent(ref.name)}`);
  if (ref.download) params.push('download=1');
  if (ref.as) params.push(`as=${ref.as}`);
  if (ref.path !== undefined) params.push(`path=${encodeURIComponent(ref.path)}`);
  return `/raw?${params.join('&')}`;
}
