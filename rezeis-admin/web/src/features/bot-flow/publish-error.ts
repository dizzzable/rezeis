/**
 * The word for a refused publish.
 *
 * The toast used to say «at least one start screen required» on every failure —
 * a rule the server does not have: publishing needs any one screen and
 * explicitly does NOT require `isRoot` (`bot-flow.service.ts`), and the second
 * refusal is «this is not a draft any more». So the operator read a wrong cause
 * whenever the publish failed for another reason.
 */
export type PublishErrorKey =
  | 'botFlow.publishErrorNoScreens'
  | 'botFlow.publishErrorNotDraft'
  | 'botFlow.publishError'

/** `error.response.data.message` from the publish request, whatever its shape. */
export function publishServerMessage(error: unknown): string {
  if (error === null || typeof error !== 'object' || !('response' in error)) return ''
  const response = (error as { response?: { data?: unknown } }).response
  if (response === null || response === undefined) return ''
  const data = response.data
  if (data === null || typeof data !== 'object') return ''
  const message = (data as { message?: unknown }).message
  return typeof message === 'string' ? message : ''
}

/** The word to show for the server's refusal (its own messages are English). */
export function publishErrorKey(message: string): PublishErrorKey {
  if (message.includes('at least one screen')) return 'botFlow.publishErrorNoScreens'
  if (message.includes('Only draft flows')) return 'botFlow.publishErrorNotDraft'
  return 'botFlow.publishError'
}
