// UUIDs from path ids, the X-Correlation-Id header, the token's azp claim and request bodies: the
// canonical 8-4-4-4-12 hex form only, returned in lower case.
//
// Deliberate difference from Java (MS05 review): Spring and the audit library convert path ids and
// headers with java.util.UUID.fromString, which also accepts five dash-separated hex groups of other
// lengths ("1-1-1-1-1" is read as 00000001-0001-0001-0001-000000000001). Request bodies were
// already canonical-only in both (Jackson's UUID deserializer).

const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function canonicalUuid(text: string): string | undefined {
  return CANONICAL_UUID.test(text) ? text.toLowerCase() : undefined;
}
