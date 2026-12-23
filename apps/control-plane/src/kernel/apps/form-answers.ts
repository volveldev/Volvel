import { FORM_RESERVED_NAMES, type FormTrigger } from "@volvel/manifest";

/** An answer as the person knows it: the question where it is known, and what they wrote. */
export interface FormAnswer {
  name: string;
  label: string;
  value: string;
}

/** Whether the field shows this value when the form is drawn with it. */
function shows(field: FormTrigger["fields"][number], value: string): boolean {
  switch (field.type) {
    case "select":
      return (field.options ?? []).includes(value);
    case "number":
      return Number.isFinite(Number(value));
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
    case "checkbox":
      return ["yes", "on", "true", "1"].includes(value);
    default:
      return true;
  }
}

/**
 * The answers that the form, as it is now, has no place for: a deploy took the field away, gave it
 * another name, or made it another kind of field. They are shown to the person, never dropped
 * without a word. Without a `form`, all of them. `before` is the form they were written in, when it
 * is known, for its labels.
 */
export function answersWithoutField(
  sent: Record<string, string | undefined>,
  form?: FormTrigger,
  before = form,
): FormAnswer[] {
  const fields = new Map(form?.fields.map((field) => [field.name, field]));
  const labels = new Map(before?.fields.map((field) => [field.name, field.label]));
  return Object.entries(sent).flatMap(([name, raw]) => {
    const value = (raw ?? "").trim();
    const field = fields.get(name);
    if (value === "" || FORM_RESERVED_NAMES.includes(name) || (field && shows(field, value)))
      return [];
    return [{ name, label: labels.get(name) ?? name, value }];
  });
}
