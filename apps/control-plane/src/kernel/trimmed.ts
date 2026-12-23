/** The word in a schema that says: remove the spaces around this text, then check it. */
export const TRIMMED = "x-trimmed";

/** Teaches it to the check of a request (Ajv). */
export const trimmedKeyword = {
  keyword: TRIMMED,
  type: "string" as const,
  schemaType: "boolean" as const,
  modifying: true,
  // The length is checked after it.
  before: "maxLength",
  errors: false,
  validate(
    _on: boolean,
    text: string,
    _schema: unknown,
    at?: { parentData?: Record<string | number, unknown>; parentDataProperty?: string | number },
  ) {
    if (at?.parentData && at.parentDataProperty !== undefined) {
      at.parentData[at.parentDataProperty] = text.trim();
    }
    return true;
  },
};
