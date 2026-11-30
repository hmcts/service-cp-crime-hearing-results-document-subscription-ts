// java.time.Instant as it appears in JSON. The Java service parses incoming timestamps into Instant
// with Jackson's InstantDeserializer and writes them back with DateTimeFormatter.ISO_INSTANT: UTC
// with a "Z", and 0, 3, 6 or 9 fraction digits. Doing the same here keeps request handling,
// callbacks and queue messages byte-for-byte compatible with the Java service. Date alone would
// drop anything below milliseconds and roll impossible dates over (30 February becomes 1 March).
//
// Deliberate difference from Java (MS05 review): only ISO-8601 strings are accepted. Jackson also
// reads epoch seconds, as a JSON number or a numeric string ("1705314600", "1705314600.5"), and a
// number too large for a long is a 400 with its own message.

// A value that is not an ISO-8601 instant.
export class InstantParseError extends Error {}

const SECONDS_PER_DAY = 86_400n;
// Instant.MIN and Instant.MAX.
const MIN_SECOND = -31_557_014_167_219_200n;
const MAX_SECOND = 31_556_889_864_403_199n;

interface Instant {
  seconds: bigint;
  nanos: number;
}

// A JSON value as an ISO_INSTANT string. Returns undefined for null and for an empty or blank
// string, which Jackson also turns into null.
export function instantFromJson(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new InstantParseError('not a string');
  const text = javaTrim(value);
  if (text === '') return undefined;
  const instant = parseIsoInstant(replaceZeroOffsetAsZ(text));
  if (!instant) throw new InstantParseError('not an ISO-8601 instant');
  return format(instant);
}

// The current time as ISO_INSTANT with millisecond precision.
export function instantString(date: Date): string {
  const base = date.toISOString().slice(0, 19);
  return `${base}${formatFraction(String(date.getUTCMilliseconds()).padStart(3, '0'))}Z`;
}

// A Postgres `timestamp` (no time zone) as Hibernate maps it to an Instant: the value is UTC, and
// the fraction (up to microseconds) is kept.
export function timestampToInstant(value: string): string {
  const [date, time = '00:00:00'] = value.split(' ');
  const [whole, fraction = ''] = time.split('.');
  return `${date}T${whole}${formatFraction(fraction)}Z`;
}

// String.trim(): strips every character up to and including the space from both ends.
function javaTrim(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) <= 0x20) start++;
  while (end > start && value.charCodeAt(end - 1) <= 0x20) end--;
  return value.slice(start, end);
}

function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && a < 0n !== b < 0n ? q - 1n : q;
}

function replaceZeroOffsetAsZ(text: string): string {
  const plus = text.lastIndexOf('+');
  if (plus < 0) return text;
  const offset = text.slice(plus + 1);
  return offset === '00' || offset === '0000' || offset === '00:00' ? `${text.slice(0, plus)}Z` : text;
}

const ISO_INSTANT =
  /^([+-]?)(\d{4,10})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{0,9}))?(?:(Z)|([+-])(\d{2}):(\d{2})(?::(\d{2}))?)$/i;

// DateTimeFormatter.ISO_INSTANT's parser (case-insensitive, offsets accepted): a strict calendar,
// 24:00:00 as midnight of the next day, and 23:59:60 read as 23:59:59.
function parseIsoInstant(text: string): Instant | undefined {
  const match = ISO_INSTANT.exec(text);
  if (!match) return undefined;
  const [, sign, yearDigits, mo, d, h, mi, s, fraction = '', zulu, offsetSign, oh, om, os = '00'] = match;
  // The year has at least 4 digits; more than 4 need a sign, exactly 4 may not have "+", and "-0000" is refused.
  if (yearDigits!.length > 4 ? sign === '' : sign === '+') return undefined;
  const year = Number(`${sign}${yearDigits}`);
  if (sign === '-' && year === 0) return undefined;
  const [month, day, minute, nano] = [Number(mo), Number(d), Number(mi), Number(fraction.padEnd(9, '0'))];
  let [hour, second] = [Number(h), Number(s)];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return undefined;
  }
  let extraDays = 0;
  if (hour === 24 && minute === 0 && second === 0 && nano === 0) {
    hour = 0;
    extraDays = 1;
  } else if (hour === 23 && minute === 59 && second === 60) {
    second = 59;
  }
  if (hour > 23 || minute > 59 || second > 59) return undefined;

  let offsetSeconds = 0;
  if (!zulu) {
    const [ohours, ominutes, oseconds] = [Number(oh), Number(om), Number(os)];
    if (ominutes > 59 || oseconds > 59) return undefined;
    offsetSeconds = ohours * 3600 + ominutes * 60 + oseconds;
    if (offsetSeconds > 18 * 3600) return undefined;
    if (offsetSign === '-') offsetSeconds = -offsetSeconds;
  }

  // Any year with up to 10 digits, as long as the instant is in Instant's range.
  const epochDay = daysFromCivil(year, month, day) + extraDays;
  const seconds =
    BigInt(epochDay) * SECONDS_PER_DAY + BigInt(hour * 3600 + minute * 60 + second) - BigInt(offsetSeconds);
  if (seconds < MIN_SECOND || seconds > MAX_SECOND) return undefined;
  return { seconds, nanos: nano };
}

function format({ seconds, nanos }: Instant): string {
  const epochDay = floorDiv(seconds, SECONDS_PER_DAY);
  const secondOfDay = Number(seconds - epochDay * SECONDS_PER_DAY);
  const { year, month, day } = civilFromDays(Number(epochDay));
  const yearText =
    year > 9999 ? `+${year}` : year < 0 ? `-${String(-year).padStart(4, '0')}` : String(year).padStart(4, '0');
  const two = (n: number) => String(n).padStart(2, '0');
  const time = `${two(Math.floor(secondOfDay / 3600))}:${two(Math.floor(secondOfDay / 60) % 60)}:${two(secondOfDay % 60)}`;
  return `${yearText}-${two(month)}-${two(day)}T${time}${formatFraction(String(nanos).padStart(9, '0'))}Z`;
}

function formatFraction(digits: string): string {
  const trimmed = digits.replace(/0+$/, '');
  if (trimmed.length === 0) return '';
  const groupLength = Math.ceil(trimmed.length / 3) * 3;
  return `.${trimmed.padEnd(groupLength, '0')}`;
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  return month === 2 ? (isLeapYear(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
}

// Days since 1970-01-01 in the proleptic Gregorian calendar (Howard Hinnant's algorithm).
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146_097 + dayOfEra - 719_468;
}

function civilFromDays(days: number): { year: number; month: number; day: number } {
  const z = days + 719_468;
  const era = Math.floor(z / 146_097);
  const dayOfEra = z - era * 146_097;
  const yearOfEra = Math.floor(
    (dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36_524) - Math.floor(dayOfEra / 146_096)) / 365,
  );
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const mp = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return { year: yearOfEra + era * 400 + (month <= 2 ? 1 : 0), month, day };
}
