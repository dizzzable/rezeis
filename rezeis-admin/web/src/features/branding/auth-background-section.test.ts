import { describe, expect, it } from 'vitest'

import { authBackgroundFromUrl, resolveAuthBackground } from './branding-form-schema'

describe('the entry-screen background slot', () => {
  it('names a clip by its extension and anything else a still', () => {
    expect(authBackgroundFromUrl('/uploads/branding/a1b2.mp4')).toEqual({ kind: 'video', url: '/uploads/branding/a1b2.mp4' })
    expect(authBackgroundFromUrl('https://cdn.example.com/loop.webm?v=2')).toEqual({
      kind: 'video',
      url: 'https://cdn.example.com/loop.webm?v=2',
    })
    expect(authBackgroundFromUrl('https://cdn.example.com/entry.jpg')).toEqual({ kind: 'image', url: 'https://cdn.example.com/entry.jpg' })
  })

  it('is empty again when the address is cleared', () => {
    expect(authBackgroundFromUrl(null)).toEqual({ kind: 'none', url: null })
    expect(authBackgroundFromUrl('   ')).toEqual({ kind: 'none', url: null })
  })

  it('reads a stored block back, and anything unusable as no background', () => {
    expect(resolveAuthBackground({ kind: 'video', url: '/uploads/branding/c.webm' })).toEqual({ kind: 'video', url: '/uploads/branding/c.webm' })
    expect(resolveAuthBackground(undefined)).toEqual({ kind: 'none', url: null })
    expect(resolveAuthBackground({ kind: 'image', url: '' })).toEqual({ kind: 'none', url: null })
    expect(resolveAuthBackground({ kind: 'gif', url: 'https://x.example/a.gif' })).toEqual({ kind: 'none', url: null })
  })
})
