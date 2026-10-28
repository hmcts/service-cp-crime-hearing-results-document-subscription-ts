// java.time.Instant as it appears in JSON. The Java service parses incoming timestamps into Instant
// and Jackson writes them back with DateTimeFormatter.ISO_INSTANT: UTC with a "Z", and 0, 3, 6 or 9
// fraction digits. Doing the same here keeps request handling, callbacks and queue messages
// byte-for-byte compatible with the Java service. Date alone would drop anything below milliseconds.

const ISO_DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})$/i;

// Returns the ISO_INSTANT form of an ISO-8601 date-time with an offset, or undefined if the value
// is not one (Jackson rejects those with a 400).
export function toInstantString(value: string): string | undefined {
  const match = ISO_DATE_TIME.exec(value);
  if (!match) return undefined;
  const [, date, hours, minutes, seconds = '00', fraction = '', offset] = match;
  const whole = new Date(`${date}T${hours}:${minutes}:${seconds}${offset!.toUpperCase()}`);
  if (Number.isNaN(whole.getTime())) return undefined;
  const base = whole.toISOString().slice(0, 19);
  return `${base}${formatFraction(fraction)}Z`;
}

// The current time as ISO_INSTANT with millisecond precision.
export function instantString(date: Date): string {
  const base = date.toISOString().slice(0, 19);
  return `${base}${formatFraction(String(date.getUTCMilliseconds()).padStart(3, '0'))}Z`;
}

function formatFraction(digits: string): string {
  const trimmed = digits.replace(/0+$/, '');
  if (trimmed.length === 0) return '';
  const groupLength = Math.ceil(trimmed.length / 3) * 3;
  return `.${trimmed.padEnd(groupLength, '0')}`;
}
