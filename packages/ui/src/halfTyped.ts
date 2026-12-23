/**
 * What a number or date field puts on its box while it holds what it cannot read, such as "5e". It
 * says so itself and passes nothing on, so its form still has the value from before.
 */
export const HALF_TYPED = "data-half-typed";

/** The field of a form that holds half a value, if there is one. */
export const halfTypedIn = (form: HTMLElement | null | undefined) =>
  form?.querySelector<HTMLElement>(`[${HALF_TYPED}]`) ?? undefined;

/**
 * For a form's submit: when a field in it holds half a value, goes to that field and answers `true`.
 * The form is not sent: neither the value from before nor an empty one is what the person typed.
 */
export function stopAtHalfTyped(form: HTMLElement | null | undefined): boolean {
  const box = halfTypedIn(form);
  box?.focus();
  return box !== undefined;
}
