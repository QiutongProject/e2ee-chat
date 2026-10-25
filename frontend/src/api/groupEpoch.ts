/**
 * Pure epoch decision for group-key rotation.
 *
 * Extracted so the production path and a lightweight Node test use the same
 * branch: a current-epoch owner envelope means the next distribution must
 * move to current + 1; otherwise the group still needs its initial key.
 */
export function chooseRotationEpoch(
  currentEpoch: number,
  hasOwnerEnvelope: boolean,
): number {
  return hasOwnerEnvelope ? currentEpoch + 1 : currentEpoch;
}
