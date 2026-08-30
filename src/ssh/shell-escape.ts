/** Quote one token for a POSIX shell using the same semantics as forca. */
export function shellEscape(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}
