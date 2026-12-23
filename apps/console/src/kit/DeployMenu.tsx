import { classesOf, Menu } from "@volvel/ui";
import { ChevronDown, Rocket } from "lucide-react";
import { useState } from "react";
import { api, useLoad } from "../api.ts";
import { ask, notify } from "../ask.tsx";
import { navigate, useUrlParam } from "../router.tsx";
import { readDeployed, readDraft } from "./draftApi.ts";
import { type DeploysDraft, DeployUnknown, type Live } from "./draftSave.ts";
import { type RefusalItem, splitRefusal } from "./flowRefusal.ts";
import { RefusalList } from "./RefusalList.tsx";

interface WorkspaceRef {
  id: string;
  name: string;
  type: "dev" | "production";
  linkedWorkspaceId?: string | null;
}

/** Why nothing was deployed: how many or which, and the way to the first. */
interface Refused {
  count: string;
  goToFirst?: () => void;
}

/** Where a workspace promotes to, when it promotes anywhere. */
export function usePromotesTo(root: string): WorkspaceRef | undefined {
  const tenantRoot = root.split("/workspaces/")[0] as string;
  const here = useLoad<WorkspaceRef>(root);
  const all = useLoad<{ items: WorkspaceRef[] }>(
    here.data?.linkedWorkspaceId ? `${tenantRoot}/workspaces` : null,
  );
  return all.data?.items.find((one) => one.id === here.data?.linkedWorkspaceId);
}

/** The address of the release screen's promote step, carrying the run a fix came from. */
export function promoteStep(link: string, fromRun: string | undefined) {
  return `${link}/release?step=promote${fromRun ? `&fromRun=${encodeURIComponent(fromRun)}` : ""}`;
}

/**
 * Says that a deploy failed. When it is not known whether it went through, it offers to look again:
 * the editor's `found` says what came of it.
 */
export function sayDeployFailed(error: unknown, draft: DeploysDraft | undefined) {
  if (!draft || !(error instanceof DeployUnknown)) {
    notify.error(error);
    return;
  }
  notify.error(error, {
    action: {
      label: "Check again",
      onClick: () =>
        void draft.checkAgain().then((known) => {
          if (!known) sayDeployFailed(error, draft);
        }),
    },
  });
}

/** Says that a look at the draft found it still there, after the answer of its deploy was lost. */
export function sayNotDeployed(path: string) {
  notify.error(new Error(`${path} was not deployed. The draft is still here. Deploy it again.`));
}

/**
 * Deploy from where the change was made: this change alone, after the same
 * checks a full deploy makes, or every draft from the release screen. A deploy
 * reaches only this dev workspace, so it is not asked about twice. Success
 * offers the next step: promoting it.
 */
export function DeployMenu({
  root,
  link,
  path,
  draft,
  disabled = false,
  primary = false,
  onDeployed,
  onRefused,
  unfinished,
}: {
  root: string;
  link: string;
  path: string;
  /**
   * The save of the editor it is in, which has to know that the deploy takes its draft. Said as
   * `undefined` on a screen that shows a draft and does not edit it.
   */
  draft: DeploysDraft | undefined;
  disabled?: boolean;
  /** Drawn as the screen's main action, filled: where Deploy is the one main action of an editor. */
  primary?: boolean;
  onDeployed: () => void;
  /**
   * An editor that lists a flow's problems takes the refusal's entries about flows (a type error
   * in a step's field) into them, and says how many and how to go to the first. What it does not
   * take is shown as for any other screen.
   */
  onRefused?: (errors: RefusalItem[]) => Refused | undefined;
  /** What only the editor knows is not finished, as it is not in the draft: nothing is deployed. */
  unfinished?: () => Refused | undefined;
}) {
  const [busy, setBusy] = useState(false);
  const target = usePromotesTo(root);
  // A fix made from a failed run carries that run, so the promotion can offer to run it again.
  const [fromRun] = useUrlParam("fromRun");

  const sayNotFinished = ({ count, goToFirst }: Refused) =>
    notify.error(
      new Error(`Not deployed: ${count}.`),
      goToFirst ? { action: { label: "Go to the first", onClick: goToFirst } } : {},
    );

  type Preview = {
    possible: boolean;
    refusal: { detail: string; errors: RefusalItem[] } | null;
  };
  /** The checks a full deploy makes, when they refuse it. */
  const check = async () => {
    const preview = await api.get<Preview>(
      `${root}/changes/preview?paths=${encodeURIComponent(path)}`,
    );
    return preview.possible ? undefined : { refused: preview };
  };
  const deploy = async () => ({
    version: (
      await api.post<{ bundleVersion: number }>(`${root}/changes/deploy`, { paths: [path] })
    ).bundleVersion,
  });
  /** `version` is not known when the answer of the deploy was lost. */
  const afterDeploy = (version?: number) => {
    onDeployed();
    notify.success(
      version === undefined ? `Deployed ${path}.` : `Deployed ${path} as version ${version}.`,
      target
        ? {
            action: {
              label: `Promote to ${target.name}`,
              onClick: () => navigate(promoteStep(link, fromRun)),
            },
          }
        : undefined,
    );
  };

  const sayRefused = async (preview: Preview) => {
    const errors = preview.refusal?.errors ?? [];
    const taken = onRefused?.(splitRefusal(errors).flows.length > 0 ? errors : []);
    if (taken) {
      const rest = splitRefusal(errors).rest;
      if (rest.length === 0) {
        sayNotFinished(taken);
        return;
      }
    }
    // What it names is a list, each with where to set it up: one line of toast cannot hold it.
    const review = await ask.confirm({
      title: `${path} cannot be deployed alone`,
      text: (
        <>
          <p className="m-0">{preview.refusal?.detail ?? "It cannot be deployed."}</p>
          <RefusalList errors={preview.refusal?.errors ?? []} />
        </>
      ),
      action: "Review all drafts",
      cancel: "Close",
    });
    if (review)
      navigate(`${link}/release${fromRun ? `?fromRun=${encodeURIComponent(fromRun)}` : ""}`);
  };

  const deployThis = async () => {
    const held = unfinished?.();
    if (held) return sayNotFinished(held);
    setBusy(true);
    try {
      const outcome = draft
        ? await draft.deploying({
            check,
            read: () => readDraft(root, path),
            live: () => readDeployed<Live>(root, path, undefined),
            deploy,
            found: (deployed) => (deployed ? afterDeploy() : sayNotDeployed(path)),
          })
        : ((await check()) ?? (await deploy()));
      // Not the draft on the screen: the editor's own notice says so.
      if (!outcome) return;
      if (outcome === "deployed") afterDeploy();
      else if ("refused" in outcome) await sayRefused(outcome.refused);
      else afterDeploy(outcome.version);
    } catch (error) {
      sayDeployFailed(error, draft);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Menu
      label={
        <span className="flex items-center gap-1.5">
          <Rocket aria-hidden="true" size={14} /> Deploy
          <ChevronDown aria-hidden="true" size={14} />
        </span>
      }
      ariaLabel="Deploy"
      align="end"
      triggerClassName={`${
        primary
          ? classesOf("primary", "regular")
          : "flex h-8 items-center rounded-control border border-line-control px-3 text-meta hover:bg-surface"
      } ${disabled || busy ? "pointer-events-none opacity-50" : ""}`}
      items={[
        { label: "This change only", onSelect: () => void deployThis() },
        {
          label: "Review all drafts",
          onSelect: () =>
            navigate(`${link}/release${fromRun ? `?fromRun=${encodeURIComponent(fromRun)}` : ""}`),
        },
      ]}
    />
  );
}
