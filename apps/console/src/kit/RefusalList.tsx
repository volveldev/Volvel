import { Link } from "../router.tsx";
import { CodeWords } from "./CodeWords.tsx";
import { objectHref } from "./objects.tsx";
import { inWords } from "./refusalWords.ts";
import { Mono } from "./status.tsx";

/** What a refused deploy or promotion names: a path and a sentence. */
export interface RefusalEntry {
  path: string;
  message: string;
  /** For a problem with a model: the model's path, whose editor it is fixed in. */
  model?: string | undefined;
}

/**
 * Where what a refusal names is set up. The refusal's paths say what each one
 * is: `/connections/x`, `/secrets/x`, `/variables/x`, `/sources/x`.
 */
export function setUpAddress(link: string, entry: RefusalEntry): string | undefined {
  const [, kind, ...rest] = entry.path.split("/");
  const path = rest.join("/");
  if (!kind || !path) return undefined;
  switch (kind) {
    case "connections":
      return `${link}/connections?setup=${encodeURIComponent(path)}`;
    case "variables":
      return `${link}/variables?setup=${encodeURIComponent(path)}`;
    case "secrets":
      return `${link}/secrets?setup=${encodeURIComponent(path)}`;
    case "sources":
      return `${link}/sources?setup=${encodeURIComponent(path)}`;
    default:
      return undefined;
  }
}

/**
 * The list of what a refusal names, one place for every screen that shows one.
 * With `link`, the console address of the workspace the missing things are set
 * up in, each entry that can be set up there says where.
 */
export function RefusalList({ errors, link }: { errors: RefusalEntry[]; link?: string }) {
  if (errors.length === 0) return null;
  return (
    <ul className="mt-2 mb-0 pl-5">
      {errors.map((one) => {
        const address = link ? setUpAddress(link, one) : undefined;
        return (
          <li key={`${one.path} ${one.message}`}>
            <Mono>{one.path}</Mono> <CodeWords>{inWords(one.message)}</CodeWords>
            {link && one.model ? (
              <>
                {" "}
                <Link to={objectHref(link, "model", one.model)} className="text-action">
                  Open the model
                </Link>
              </>
            ) : null}
            {address ? (
              <>
                {" "}
                <Link to={address} className="text-action">
                  Set up
                </Link>
              </>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
