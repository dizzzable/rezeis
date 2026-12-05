import { describe, expect, it } from 'vitest'

import { publishErrorKey, publishServerMessage } from './publish-error'

/**
 * The publish toast used to name one cause on every failure — «at least one
 * start screen» — a rule the server does not have. Now the server's own refusal
 * picks the word, and the generic one promises nothing.
 */
describe('publish error copy', () => {
  it('names the two refusals the server really has', () => {
    expect(publishErrorKey('Flow must have at least one screen')).toBe(
      'botFlow.publishErrorNoScreens',
    )
    expect(publishErrorKey('Only draft flows can be published')).toBe(
      'botFlow.publishErrorNotDraft',
    )
  })

  it('falls back to a message with no promised reason', () => {
    for (const message of ['', 'Something else entirely', 'internal error']) {
      expect(publishErrorKey(message)).toBe('botFlow.publishError')
    }
  })

  it('reads the message out of the axios error shape, and nothing out of other shapes', () => {
    expect(
      publishServerMessage({ response: { data: { message: 'Flow must have at least one screen' } } }),
    ).toBe('Flow must have at least one screen')
    // class-validator answers an array; the first line is the one that matters.
    expect(publishServerMessage({ response: { data: { message: ['Only draft flows can be published'] } } })).toBe('')
    expect(publishServerMessage(null)).toBe('')
    expect(publishServerMessage(new Error('boom'))).toBe('')
  })
})
