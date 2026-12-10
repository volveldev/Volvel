import { Button, Notice } from "@volvel/ui";
import { lazy, Suspense, useState } from "react";
import { Loading } from "../kit/LoadState.tsx";
import { useWide, WIDE } from "../kit/layout.tsx";
import { Pipelines } from "../screens/Pipelines.tsx";
import { PipelinesViewSwitch, usePipelinesView } from "./PipelinesView.tsx";

const Lineage = lazy(() => import("./Lineage.tsx").then((m) => ({ default: m.Lineage })));

/**
 * Build › Pipelines: the list (#675) or lineage (#677), as the address or the tenant's last
 * choice says (`usePipelinesView`). Lineage is drawn wider than a phone: there it opens as the
 * list, and says so, with lineage offered (§5: a list view for every graph).
 */
export function PipelinesScreen({
  root,
  link,
  tenantId,
  editable,
}: {
  root: string;
  link: string;
  tenantId: string;
  editable: boolean;
}) {
  const [view, setView] = usePipelinesView(tenantId);
  const phone = !useWide(WIDE.rail);
  const [anyway, setAnyway] = useState(false);
  if (view === "lineage" && (!phone || anyway))
    return (
      <Suspense fallback={<Loading what="the pipelines' lineage" />}>
        <Lineage root={root} link={link} editable={editable} view={view} onView={setView} />
      </Suspense>
    );
  // The switch says what is shown: on a phone asked for lineage, the list, with lineage a press
  // away.
  const viewSwitch = (
    <PipelinesViewSwitch
      value="list"
      onChange={(next) =>
        next === "lineage" && view === "lineage" ? setAnyway(true) : setView(next)
      }
    />
  );
  return (
    <>
      {view === "lineage" ? (
        <div className="px-4 pt-3" data-lineage-narrow="">
          <Notice
            tone="plain"
            action={
              <Button size="small" onClick={() => setAnyway(true)}>
                Show lineage
              </Button>
            }
          >
            Lineage is wider than this screen, so the pipelines are listed.
          </Notice>
        </div>
      ) : null}
      <Pipelines root={root} link={link} editable={editable} viewSwitch={viewSwitch} />
    </>
  );
}
