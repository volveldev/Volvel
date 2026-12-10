import { Button, SideSheet } from "@volvel/ui";
import { Workflow } from "lucide-react";
import { useState } from "react";
import { Panel, SectionLabel } from "../kit/layout.tsx";
import {
  DerivedNote,
  DerivedTag,
  ImpactPreview,
  type ImpactTable,
  MODEL_STATUSES,
  ModelStatusPill,
  WriteModeSentence,
} from "../kit/pipelines.tsx";

/**
 * What a run of `sales/daily_revenue` and what reads it would change, as the kit sheet shows it:
 * a long path, a table rebuilt from scratch, one nothing reads, and readers in a draft.
 */
const SAMPLE: ImpactTable[] = [
  {
    path: "sales/daily_revenue",
    builtBy: "sales/daily_revenue",
    rows: 1204,
    fromScratch: true,
    readers: [
      { kind: "model", path: "sales/weekly_revenue_by_region", how: "reads it in its SELECT" },
      { kind: "dashboard", path: "sales/overview", how: "a chart reads it" },
      { kind: "query", path: "sales/revenue_last_30_days", how: "names it in its SQL" },
      { kind: "app", path: "back-office", how: "a table on Revenue reads it", draft: true },
    ],
  },
  {
    path: "sales/weekly_revenue_by_region",
    builtBy: "sales/weekly_revenue_by_region",
    rows: 1_240_512,
    readers: [
      {
        kind: "model",
        path: "inventory/reorder_suggestions_by_warehouse_and_supplier_weekly",
        how: "reads it in its SELECT",
      },
    ],
  },
  {
    path: "inventory/reorder_suggestions_by_warehouse_and_supplier_weekly",
    builtBy: "inventory/reorder_suggestions_by_warehouse_and_supplier_weekly",
    rows: 86,
    fromScratch: true,
    readers: [],
  },
];

/**
 * The pipelines' shared pieces on the kit sheet (#402): a model's statuses with what readers see,
 * the Derived tag and its read-only sentence, the write-mode sentences, and the impact preview
 * with its states, in a panel and in a sheet as a phone shows it.
 */
export function PipelineSamples() {
  const [sheet, setSheet] = useState(false);
  return (
    <section className="flex flex-col gap-3">
      <SectionLabel>Models and derived tables</SectionLabel>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel className="flex min-w-0 flex-col gap-3 p-4">
          <span className="text-meta text-ink-subtle">
            A model's status, and what readers of its table see now
          </span>
          <ul aria-label="Model statuses" className="m-0 flex list-none flex-col gap-2 p-0">
            {MODEL_STATUSES.map((status) => (
              <li key={status}>
                <ModelStatusPill status={status} explain />
              </li>
            ))}
            <li>
              <ModelStatusPill status="failed" built={false} explain />
            </li>
          </ul>
        </Panel>
        <div className="flex min-w-0 flex-col gap-4">
          <Panel className="flex min-w-0 flex-col gap-3 p-4">
            <span className="text-meta text-ink-subtle">
              A derived table, where its rows would be changed
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium">sales/daily_revenue</span>
              <DerivedTag />
            </span>
            <p className="m-0 text-body-sm text-ink-muted">
              <DerivedNote builtBy="sales/daily_revenue" />
            </p>
          </Panel>
          <Panel className="flex min-w-0 flex-col gap-3 p-4">
            <span className="text-meta text-ink-subtle">How a model updates its table</span>
            <ul aria-label="How it updates" className="m-0 flex list-none flex-col gap-2 p-0">
              <li>
                <WriteModeSentence mode="replace" last={{ inserted: 1204, deleted: 1198 }} />
              </li>
              <li>
                <WriteModeSentence
                  mode="merge"
                  keys={["day"]}
                  last={{ inserted: 32, updated: 118 }}
                />
              </li>
              <li>
                <WriteModeSentence
                  mode="merge"
                  keys={["day", "region"]}
                  last={{ inserted: 0, updated: 0 }}
                />
              </li>
              <li>
                <WriteModeSentence mode="append" last={{ inserted: 40 }} />
              </li>
              <li>
                <WriteModeSentence mode="append" last={null} ran={false} />
              </li>
              <li>
                <WriteModeSentence
                  mode="merge"
                  keys={["order_id"]}
                  reads={{ by: "changed_at" }}
                  last={{ inserted: 12, updated: 3 }}
                />
              </li>
              <li>
                <WriteModeSentence
                  mode="replace"
                  reads={{ by: "day", lookback: "2 days" }}
                  stored="month"
                />
              </li>
              <li>
                <WriteModeSentence
                  mode="history"
                  keys={["code"]}
                  last={{ inserted: 11, updated: 0, closed: 10, gone: 1 }}
                />
              </li>
              {/* An extract's (#527): what it copies of its source table. */}
              <li>
                <WriteModeSentence mode="replace" copies ran={false} />
              </li>
              <li>
                <WriteModeSentence
                  mode="merge"
                  keys={["visit_id"]}
                  reads={{ by: "changed_at", lookback: "2 days" }}
                  copies
                  last={{ inserted: 12, updated: 3 }}
                />
              </li>
            </ul>
          </Panel>
        </div>
        <Panel className="flex min-w-0 flex-col gap-3 p-4 lg:col-span-2">
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-meta text-ink-subtle">
              What a run of sales/daily_revenue and the models after it changes
            </span>
            <Button size="small" onClick={() => setSheet(true)}>
              Open in a sheet
            </Button>
          </span>
          <ImpactPreview action="run_downstream" tables={SAMPLE} />
        </Panel>
        <Panel className="flex min-w-0 flex-col gap-3 p-4">
          <span className="text-meta text-ink-subtle">When nothing changes</span>
          <ImpactPreview action="deploy" tables={[]} />
        </Panel>
        <Panel className="flex min-w-0 flex-col gap-3 p-4">
          <span className="text-meta text-ink-subtle">When it cannot be worked out</span>
          <ImpactPreview
            action="save"
            tables={undefined}
            error="The control plane did not answer."
            onRetry={() => {}}
          />
        </Panel>
      </div>
      <SideSheet
        open={sheet}
        onClose={() => setSheet(false)}
        title="Run with what reads it"
        description="sales/daily_revenue"
        icon={<Workflow size={16} />}
      >
        <ImpactPreview action="run_downstream" tables={SAMPLE} />
      </SideSheet>
    </section>
  );
}
