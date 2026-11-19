// An optional field for a DTO built as an object literal: `{ ...optional('key', value) }` adds
// `key: value` when value is defined and nothing when it is undefined, so the field is left out of
// the JSON rather than written. The field keeps its place in the literal, and so its place in the
// JSON, which the Java service's Jackson output fixes.
export function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  // Cast kept: TypeScript widens a computed key to `string`; the object has exactly the key `key`.
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}
