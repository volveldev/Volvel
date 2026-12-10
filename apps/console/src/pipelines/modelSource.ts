/**
 * A model's file, as `volvel pull` writes it and a repository keeps it: `<path>.model.yaml`, with
 * the SQL as a `|` block. Written by the manifest's own writer, so the Source view shows the very
 * file that is committed. Loaded when the Source view is first opened: the YAML writer is not in
 * the console's first download.
 */
import { modelKind, modelPlace, renderResourceFiles, resourceFileName } from "@volvel/manifest";
import type { Marker } from "../editor/CodeEditor.tsx";
import { inSql, type ModelBody, type ModelIssue, settingOf } from "./model.ts";

/** The model's file: its name in the repository's resource folder, and its text. */
export function modelFile(
  path: string,
  body: ModelBody,
  options: { key?: string | undefined; title?: string | null | undefined } = {},
): { name: string; text: string } {
  const [file] = modelFiles(path, body, options);
  return { name: resourceFileName(modelKind.kind, path), text: file?.text ?? "" };
}

/**
 * Every file of the model, as `volvel pull` writes them (#679, the File tab): its
 * `<path>.model.yaml` first, and for a code model its `<path>.model.ts` beside it.
 */
export function modelFiles(
  path: string,
  body: ModelBody,
  options: { key?: string | undefined; title?: string | null | undefined } = {},
): { name: string; text: string }[] {
  return renderResourceFiles(
    [
      {
        kind: modelKind.kind,
        schemaVersion: modelKind.schemaVersion,
        path,
        ...(options.key ? { key: options.key } : {}),
        ...(options.title ? { title: options.title } : {}),
        ownership: "ui",
        body: body as unknown as Record<string, unknown>,
      } as Parameters<typeof renderResourceFiles>[0][number],
    ],
    [modelKind],
  )
    .map((file) => ({ name: file.path, text: file.content }))
    .sort((a, b) => Number(b.name.endsWith(".yaml")) - Number(a.name.endsWith(".yaml")));
}

/**
 * The problems as markers on the file's lines: one in the SQL on the line of the file that holds
 * that line of the SQL, after the block's indent; one about a setting on that setting's line.
 */
export function fileMarkers(name: string, text: string, problems: readonly ModelIssue[]): Marker[] {
  const found = modelPlace(name, text);
  const place = found && "place" in found ? found.place : undefined;
  return problems.map((problem) => {
    const message = problem.sentence ?? problem.message;
    if (place && inSql(problem) && problem.line !== undefined) {
      return {
        line: place.line + problem.line - 1,
        column: place.indent + (problem.column ?? 1),
        message,
        severity: "error" as const,
      };
    }
    const line = place?.fields[settingOf(problem)] ?? place?.fields[""] ?? 1;
    return { line, column: 1, message, severity: "error" as const };
  });
}
