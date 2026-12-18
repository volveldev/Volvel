/**
 * Names in a flow come from its author: a step may be called `constructor`, an expression may read
 * `trigger.valueOf`, a schema may list a property `__proto__`. A plain object answers those names
 * with what every object inherits, so a lookup by such a name reads only what the object holds
 * itself, and a write makes it the object's own.
 */

/** The value the record holds under `key` itself, never one it inherits. */
export const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** Whether the record holds `key` itself. */
export const hasOwn = (record: object, key: string): boolean => Object.hasOwn(record, key);

/** Sets `key` on the record as its own value, also when `key` is `__proto__`. */
export function put<T>(record: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}
