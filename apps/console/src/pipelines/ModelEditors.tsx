/**
 * Where the rail's sentences open (#679), until each gets its own editor: How it updates has its
 * popover (#680, `HowItUpdates.tsx`), When it runs (#681) opens a sheet beside the rail, and
 * Columns (#682), Tests (#683) and Access (#684) are tabs under the SQL. Each holds the part of the settings it names, and ends with
 * the keys of the file it writes (decision 5), so no setting is out of reach meanwhile
 * (POLISH-015). Each is its own component, which its issue replaces.
 */
import { Button, SideSheet } from "@volvel/ui";
import type { ComponentProps, ReactNode } from "react";
import { ModelSettings, type SettingsPart } from "./ModelSettings.tsx";

/** The settings every editor of a part is given: what the editor holds of the model. */
export type SettingsProps = Omit<ComponentProps<typeof ModelSettings>, "only">;

/** "Writes writeMode · mergeKey": the footer of an editor, naming the keys it writes. */
export function WritesKeys({ keys }: { keys: readonly string[] }) {
  return (
    <p className="m-0 font-mono text-code-sm text-ink-subtle" data-writes-keys="">
      Writes {keys.join(" · ")}
    </p>
  );
}

/** The keys each part writes, as the file has them. */
export const PART_KEYS: Record<
  Exclude<SettingsPart, "about">,
  (kind: { code: boolean; extract: boolean }) => string[]
> = {
  lineage: () => ["reads"],
  updates: ({ code, extract }) => [
    "writeMode",
    "mergeKey",
    "history",
    ...(code ? [] : ["incremental"]),
    ...(code || extract ? [] : ["partition", "keep"]),
  ],
  runs: ({ code }) => [
    "triggers",
    "freshness",
    ...(code ? ["worker", "timeoutSeconds", "memoryMb", "retries", "uses"] : []),
  ],
  columns: () => ["columns", "display", "indexes", "tests"],
  tests: () => ["tests"],
  access: () => ["rules"],
};

/**
 * A part of the settings in a sheet beside the rail, opened by a sentence's pencil. Esc and Done
 * close it, and the focus goes back to the pencil.
 */
export function SettingsSheet({
  open,
  onClose,
  title,
  part,
  settings,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  part: "lineage";
  settings: SettingsProps;
}) {
  const kind = { code: settings.code !== undefined, extract: settings.extract !== undefined };
  return (
    <SideSheet
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <span className="flex flex-wrap items-center justify-between gap-2">
          <WritesKeys keys={PART_KEYS[part](kind)} />
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </span>
      }
    >
      <div data-settings-part={part}>
        <ModelSettings {...settings} only={[part]} />
      </div>
    </SideSheet>
  );
}

/** A tab under the SQL that holds a part of the settings: Access. Columns are `ModelColumns.tsx` (#682), Tests `ModelTests.tsx` (#683). */
export function SettingsTab({
  part,
  settings,
  before,
}: {
  part: "access";
  settings: SettingsProps;
  before?: ReactNode;
}) {
  const kind = { code: settings.code !== undefined, extract: settings.extract !== undefined };
  return (
    <div className="flex max-w-4xl flex-col gap-4 px-3 py-3" data-settings-part={part}>
      {before}
      <ModelSettings {...settings} only={[part]} />
      <WritesKeys keys={PART_KEYS[part](kind)} />
    </div>
  );
}
