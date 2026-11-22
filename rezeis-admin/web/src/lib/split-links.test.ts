import { describe, expect, it } from 'vitest'

import { splitLinks } from './split-links'

describe('splitLinks', () => {
  it('makes the links a customer sends into links, and leaves the rest as text', () => {
    expect(splitLinks('Не открывается https://sub.example.com/abc, а t.me/bot работает.')).toEqual([
      { text: 'Не открывается ' },
      { text: 'https://sub.example.com/abc', href: 'https://sub.example.com/abc' },
      { text: ', а ' },
      { text: 't.me/bot', href: 'https://t.me/bot' },
      { text: ' работает.' },
    ])
  })

  it('leaves a message with no link as one piece of text', () => {
    expect(splitLinks('Спасибо!')).toEqual([{ text: 'Спасибо!' }])
  })
})
