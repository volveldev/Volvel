import { EmptyState, SelectField } from "@volvel/ui";
import { useState } from "react";
import { useLoad } from "../api.ts";
import { CodeEditor } from "../editor/CodeEditor.tsx";
import { ErrorState } from "../kit/LoadState.tsx";

/**
 * The TypeScript a repository script or code model was built from, read-only, when its bundle
 * carries it. The file that defines it comes first. The script editor and the model editor show it.
 */
export function RepositorySource({ root, path }: { root: string; path: string }) {
  const source = useLoad<{
    available: boolean;
    file: string | null;
    line: number | null;
    files: { path: string; content: string }[];
  }>(`${root}/script-source/${path}`);
  const [chosen, setChosen] = useState<string>();
  if (source.error) return <ErrorState error={source.error} onRetry={source.reload} />;
  if (!source.data) return <p className="text-ink-muted">Loading the source…</p>;
  if (!source.data.available)
    return (
      <EmptyState title="The source is in the repository">
        The bundle that runs here was built without its TypeScript. Deploy it again with a newer CLI
        to read it here.
      </EmptyState>
    );
  const file = chosen ?? source.data.file ?? source.data.files[0]?.path;
  const content = source.data.files.find((one) => one.path === file)?.content ?? "";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="w-72 max-w-full">
          <SelectField
            label="File"
            name="file"
            value={file ?? ""}
            options={source.data.files.map((one) => ({ value: one.path, label: one.path }))}
            onChange={setChosen}
          />
        </div>
        {source.data.file === file && source.data.line ? (
          <span className="text-meta text-ink-muted">Defined at line {source.data.line}</span>
        ) : null}
      </div>
      <CodeEditor
        label={`Source of ${file ?? path}`}
        path={`repository/${file ?? "source.ts"}`}
        language="typescript"
        value={content}
        readOnly
        height="34rem"
        onChange={() => {}}
        revealLine={source.data.file === file ? (source.data.line ?? undefined) : undefined}
      />
    </div>
  );
}
