/**
 * `poe2-econ/<version> (personal desktop app)`, plus `; contact: <contact>` only when the user set one.
 * Anything but printable ASCII is dropped: a non-Latin-1 character makes fetch reject the whole request.
 */
export function userAgentFor(version: string, contact: string): string {
  const c = contact.replace(/[^ -~]/g, '').trim()
  return `poe2-econ/${version} (personal desktop app)${c ? `; contact: ${c}` : ''}`
}
