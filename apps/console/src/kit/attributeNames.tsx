import { SuggestField, type Suggestions, type SuggestWords } from "@volvel/ui";
import { useCallback } from "react";
import { api, useLoad } from "../api.ts";
import { counted } from "./format.ts";

/** An attribute name end users carry, with how many carry it (`GET …/attribute-names`). */
export interface AttributeName {
  name: string;
  count: number;
  /** `email`, set once a person's address is proved. */
  builtIn?: true;
}

/** What the list of attribute names says: it counts people, not rows. */
const WORDS: SuggestWords = {
  unit: ["person", "people"],
  reading: "Reading the attribute names…",
  failed: "The attribute names could not be read. Type a name.",
  empty: "No one has an attribute yet. Type a name.",
  noMatch: (term) => `No one has “${term}” yet. It is kept as typed.`,
};

// Named first, so the list reads as names; the address it holds is said in the docs.
const BUILT_IN = "email (built in)";

/**
 * The attribute names a tenant's people carry, read once for every field that names one (the
 * cache is shared by path). `path` is the tenant's `end-users/attribute-names`, or a workspace's
 * `attribute-names` for a row rule: each asks what its own screen already needs.
 */
export function useAttributeNames(path: string | null) {
  const read = useLoad<{ items: AttributeName[] }>(path);
  const known = read.data?.items;
  return {
    /** Undefined while the names are read, or when they could not be. */
    known,
    failed: read.error !== undefined && known === undefined,
    /** The name as carried, or undefined when no one carries it (or the names are not read yet). */
    find: (name: string) => known?.find((one) => one.name === name.trim()),
  };
}

/**
 * The field where a person's attribute is named, so one attribute is spelt one way everywhere: it
 * lists the names people carry, with how many carry each, before anything is typed, and typing
 * narrows them. A name no one carries is kept as typed. Used by a row rule's Attribute and by a
 * person's Attributes (`builtIn`: false there, since `email` cannot be set by hand).
 */
export function AttributeNameField({
  path,
  id,
  label,
  value,
  onChange,
  error,
  builtIn = true,
  placeholder = "customer_id",
  required,
}: {
  path: string;
  id: string;
  label: string;
  value: string;
  onChange: (name: string) => void;
  error?: string | undefined;
  /** Whether the built-in `email` is offered. */
  builtIn?: boolean;
  placeholder?: string;
  /** As other fields: false marks it optional where the form marks those. */
  required?: boolean;
}) {
  const load = useCallback(async (): Promise<Suggestions> => {
    const read = await api.get<{ items: AttributeName[] }>(path);
    return {
      values: read.items
        .filter((one) => builtIn || !one.builtIn)
        .map((one) => ({
          value: one.name,
          count: one.count,
          ...(one.builtIn ? { label: BUILT_IN } : {}),
        })),
      more: false,
    };
  }, [path, builtIn]);
  return (
    <SuggestField
      id={id}
      label={label}
      value={value}
      onChange={onChange}
      load={load}
      popup
      words={WORDS}
      placeholder={placeholder}
      error={error}
      {...(required !== undefined ? { required } : {})}
    />
  );
}

/**
 * What a rule's attribute name means for who it lets in, in words: how many people carry it, or
 * that no one does yet, so a misspelt name (`clientid`) is seen before it is saved. Nothing while
 * the names are read or before a name is typed.
 */
export function attributeReach(
  names: ReturnType<typeof useAttributeNames>,
  name: string,
): { tone: "quiet" | "warn"; text: string } | undefined {
  const typed = name.trim();
  if (typed === "") return undefined;
  if (names.failed)
    return {
      tone: "quiet",
      text: "The attribute names people have could not be read, so this one is not checked.",
    };
  if (names.known === undefined) return undefined;
  const found = names.find(typed);
  if (!found || found.count === 0)
    return {
      tone: "warn",
      text: `No one has the attribute ${typed} yet. The rule lets no one in by it until someone does.`,
    };
  return {
    tone: "quiet",
    text: `${counted(found.count, "person", "people")} ${found.count === 1 ? "has" : "have"} ${typed}.`,
  };
}
