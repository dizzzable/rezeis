/**
 * The order of AI instructions on «AI-Support».
 *
 * The server sorts instructions by `orderIndex` — the ticket assistant reads
 * them in that order, and the first ones survive when the prompt is cut at its
 * size limit — but the form never sent the field, so every instruction made
 * here kept 0 and the list had no order the operator chose.
 *
 * Pure, so the arithmetic is tested without a page (`ai-support-page.test.tsx`).
 */

export interface OrderedInstruction {
  readonly id: string
  readonly orderIndex: number
}

/** One PATCH the move needs. */
export interface OrderPatch {
  readonly id: string
  readonly orderIndex: number
}

/** The `orderIndex` a new instruction gets: after the last one. */
export function nextInstructionOrderIndex(list: readonly OrderedInstruction[]): number {
  return list.reduce((max, item) => Math.max(max, item.orderIndex), 0) + 1
}

/**
 * The PATCHes that move one instruction a step up (-1) or down (+1).
 *
 * Swapping the two neighbours' numbers is not enough: entries made before this
 * fix all share 0, and swapping 0 with 0 moves nothing. So the list — in the
 * order the server returned it, which is the order shown — is renumbered
 * 1..n after the move, and only the entries whose number changes are sent.
 * Nothing to send at either end of the list or for an unknown id.
 */
export function planInstructionMove(
  list: readonly OrderedInstruction[],
  id: string,
  direction: -1 | 1,
): OrderPatch[] {
  const from = list.findIndex((item) => item.id === id)
  const to = from + direction
  if (from < 0 || to < 0 || to >= list.length) return []
  const moved = [...list]
  const [item] = moved.splice(from, 1)
  moved.splice(to, 0, item)
  const patches: OrderPatch[] = []
  moved.forEach((entry, index) => {
    const orderIndex = index + 1
    if (entry.orderIndex !== orderIndex) patches.push({ id: entry.id, orderIndex })
  })
  return patches
}
