// java.util.UUID.fromString, which Spring uses to convert @PathVariable and @RequestHeader UUIDs and
// which the Java service and its audit library call on correlation and client ids. It is more
// lenient than the canonical form: five dash-separated hex groups of any length up to 36 characters
// in all, each with an optional "+" ("1-1-1-1-1" is 00000001-0001-0001-0001-000000000001). Request
// bodies are different: Jackson's UUID deserializer takes the canonical form only (UUID_PATTERN).

export type UuidResult = { uuid: string } | { error: string };

const GROUP_MASKS = [0xffffffffn, 0xffffn, 0xffffn, 0xffffn, 0xffffffffffffn];
const GROUP_WIDTHS = [8, 4, 4, 4, 12];
const LONG_MAX = 2n ** 63n - 1n;

// The canonical lower-case form, or the message of the IllegalArgumentException Java throws.
export function parseJavaUuid(name: string): UuidResult {
  if (name.length > 36) return { error: 'UUID string too large' };
  const dashes: number[] = [];
  for (let from = 0; dashes.length < 5;) {
    const dash = name.indexOf('-', from);
    if (dash < 0) break;
    dashes.push(dash);
    from = dash + 1;
  }
  if (dashes.length !== 4) return { error: `Invalid UUID string: ${name}` };
  const bounds = [0, ...dashes.map((d) => d + 1)];
  const ends = [...dashes, name.length];
  const groups: string[] = [];
  for (let i = 0; i < 5; i++) {
    const value = parseHexLong(name.slice(bounds[i], ends[i]));
    if (typeof value === 'string') return { error: value };
    groups.push((value & GROUP_MASKS[i]!).toString(16).padStart(GROUP_WIDTHS[i]!, '0'));
  }
  return { uuid: groups.join('-') };
}

export function javaUuid(name: string): string | undefined {
  const result = parseJavaUuid(name);
  return 'uuid' in result ? result.uuid : undefined;
}

// Long.parseLong(text, 16) for a group that cannot contain "-": the value, or the
// NumberFormatException message.
function parseHexLong(text: string): bigint | string {
  if (text === '') return 'For input string: "" under radix 16';
  const error = (index: number) => `Error at index ${index} in: "${text}"`;
  let i = 0;
  if (text[0]! < '0') {
    if (text[0] !== '+') return error(0);
    i = 1;
    if (text.length === 1) return error(1);
  }
  let value = 0n;
  for (; i < text.length; i++) {
    const digit = parseInt(text[i]!, 16);
    if (Number.isNaN(digit)) return error(i);
    value = value * 16n + BigInt(digit);
    if (value > LONG_MAX) return error(i);
  }
  return value;
}
