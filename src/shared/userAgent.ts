/**
 * `poe2-econ/<version> (<kind>)`, plus `; contact: <contact>` only when one is set.
 * Anything but printable ASCII is dropped from the contact: a non-Latin-1 character makes fetch reject the request.
 */
export function userAgentFor(version: string, contact: string, kind = 'personal desktop app'): string {
  const c = contact.replace(/[^ -~]/g, '').trim()
  return `poe2-econ/${version} (${kind})${c ? `; contact: ${c}` : ''}`
}
