import { SegmentedControl } from "@volvel/ui";
import { usePreference } from "../prefs.ts";
import { useUrlParam } from "../router.tsx";

/**
 * Build › Pipelines has two views of the same pipelines (#675, #677): the list, and lineage, every
 * pipeline as a lane with the tables it reads. Which one shows is in the address
 * (`/pipelines?view=lineage`), and the last one chosen is kept per tenant, so a bare
 * `/pipelines` opens it again (POLISH-006; F10). The list and lineage both put this switch in
 * their heading.
 */

export type PipelinesViewName = "list" | "lineage";

/** The setting that keeps the last view chosen in a tenant (`routes/preferences.ts`). */
export const pipelinesViewKey = (tenantId: string) => `pipelines.view:${tenantId}`;

/** The view shown, and a way to choose one: in the address, and kept for the tenant. */
export function usePipelinesView(
  tenantId: string,
): [PipelinesViewName, (next: PipelinesViewName) => void] {
  const [param, setParam] = useUrlParam<PipelinesViewName>("view", undefined, { push: true });
  const [kept, keep] = usePreference<PipelinesViewName>(pipelinesViewKey(tenantId), "list");
  const view: PipelinesViewName =
    param === "lineage" || param === "list" ? param : kept === "lineage" ? "lineage" : "list";
  return [
    view,
    (next) => {
      keep(next === "list" ? undefined : next);
      setParam(next);
    },
  ];
}

/** `List | Lineage`: the kit's segmented control, as the list (#675) first drew it. */
export function PipelinesViewSwitch({
  value,
  onChange,
}: {
  value: PipelinesViewName;
  onChange: (next: PipelinesViewName) => void;
}) {
  return (
    <SegmentedControl<PipelinesViewName>
      label="View"
      value={value}
      options={[
        { value: "list", label: "List" },
        { value: "lineage", label: "Lineage" },
      ]}
      onChange={onChange}
    />
  );
}
