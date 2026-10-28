import { domainToASCII } from 'node:url';

// Hibernate Validator 9.1's @Email (AbstractEmailValidator and DomainNameUtil): the string splits at
// its last '@'; the local part is dot-separated atoms or quoted strings of at most 64 characters, and
// the domain is hostname labels or a bracketed IPv4 or IPv6 address, at most 255 characters in ASCII.
// The 'u' flag makes \u0080-￿ a code point range, so characters beyond the BMP fail as in Java.

const LOCAL_ATOM = String.raw`[a-z0-9!#$%&'*+/=?^_${'`'}{|}~\u0080-￿-]`;
const QUOTED_ATOM = String.raw`(?:[a-z0-9!#$%&'*.(),<>\[\]:;  @+/=?^_${'`'}{|}~\u0080-￿-]|\\\\|\\")`;
const LOCAL_WORD = `(?:${LOCAL_ATOM}+|"${QUOTED_ATOM}+")`;
const LOCAL_PART = new RegExp(String.raw`^${LOCAL_WORD}(?:\.${LOCAL_WORD})*$`, 'iu');

const DOMAIN_CHAR = String.raw`[a-z\u0080-￿0-9!#$%&'*+/=?^_${'`'}{|}~]`;
const DOMAIN_LABEL = `${DOMAIN_CHAR}+(?:-+${DOMAIN_CHAR}+)*`;
const DOMAIN = String.raw`${DOMAIN_LABEL}(?:\.${DOMAIN_LABEL})*`;
const IP_V4 = String.raw`[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}`;
const IP_V6 = String.raw`(?:(?:[0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,7}:|(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,5}(?::[0-9a-fA-F]{1,4}){1,2}|(?:[0-9a-fA-F]{1,4}:){1,4}(?::[0-9a-fA-F]{1,4}){1,3}|(?:[0-9a-fA-F]{1,4}:){1,3}(?::[0-9a-fA-F]{1,4}){1,4}|(?:[0-9a-fA-F]{1,4}:){1,2}(?::[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:(?:(?::[0-9a-fA-F]{1,4}){1,6})|:(?:(?::[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(?::[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(?:ffff(:0{1,4}){0,1}:){0,1}(?:(?:25[0-5]|(?:2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(?:25[0-5]|(?:2[0-4]|1{0,1}[0-9]){0,1}[0-9])|(?:[0-9a-fA-F]{1,4}:){1,4}:(?:(?:25[0-5]|(?:2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(?:25[0-5]|(?:2[0-4]|1{0,1}[0-9]){0,1}[0-9]))`;
const EMAIL_DOMAIN = new RegExp(String.raw`^(?:${DOMAIN}|\[${IP_V4}\]|\[IPv6:${IP_V6}\])$`, 'iu');

const MAX_LOCAL_PART_LENGTH = 64;
const MAX_DOMAIN_LENGTH = 255;
const MAX_LABEL_LENGTH = 63;

export function isValidEmail(value: string): boolean {
  if (value.length === 0) return true;
  const at = value.lastIndexOf('@');
  if (at < 0) return false;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length > MAX_LOCAL_PART_LENGTH || !LOCAL_PART.test(local)) return false;
  return isValidEmailDomain(domain);
}

function isValidEmailDomain(domain: string): boolean {
  // IDN.toASCII drops a trailing dot, so Hibernate rejects it first.
  if (domain.endsWith('.')) return false;
  // IDN.toASCII leaves ASCII alone (it allows characters WHATWG's domainToASCII refuses) and fails
  // on a label over 63 characters.
  const ascii = [...domain].every((char) => char.charCodeAt(0) < 0x80) ? domain : domainToASCII(domain);
  if (ascii === '' && domain !== '') return false;
  if (ascii.length > MAX_DOMAIN_LENGTH || ascii.split('.').some((label) => label.length > MAX_LABEL_LENGTH)) {
    return false;
  }
  return EMAIL_DOMAIN.test(domain);
}
