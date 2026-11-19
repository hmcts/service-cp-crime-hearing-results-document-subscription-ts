// Small helpers on the raw request shared by the hooks and the error handlers.

export function pathOf(url: string): string {
  const query = url.indexOf('?');
  return query === -1 ? url : url.slice(0, query);
}

export function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

// Strips CR and LF so a request path cannot forge log lines (CWE-117).
export function sanitize(value: string): string {
  return value.replace(/[\r\n]/g, ' ');
}
