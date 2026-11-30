import { useEffect, useState } from "react";
import { plainEditorOnly } from "./plain.ts";

export type MonacoModules = {
  monaco: typeof import("./monaco.ts");
  cel: typeof import("./cel.ts");
};

let loading: Promise<MonacoModules> | undefined;

/** Monaco and the CEL language, loaded once and only when asked for, so the first script stays small. */
export function loadMonaco(): Promise<MonacoModules> {
  loading ??= Promise.all([import("./monaco.ts"), import("./cel.ts")]).then(([monaco, cel]) => ({
    monaco,
    cel,
  }));
  loading.catch(() => {
    loading = undefined;
  });
  return loading;
}

/**
 * Where the editor stands: `loading` until Monaco is there, `plain` where it is never wanted (unit
 * tests) or could not load, and the modules once they are. A field shows its text box in the first
 * two, so what is typed still saves.
 */
export function useMonaco(wanted = true): "loading" | "plain" | MonacoModules {
  const [state, setState] = useState<"loading" | "plain" | MonacoModules>(
    plainEditorOnly() ? "plain" : "loading",
  );
  useEffect(() => {
    if (!wanted || plainEditorOnly()) return;
    let gone = false;
    loadMonaco().then(
      (modules) => {
        if (!gone) setState(modules);
      },
      () => {
        if (!gone) setState("plain");
      },
    );
    return () => {
      gone = true;
    };
  }, [wanted]);
  return state;
}
