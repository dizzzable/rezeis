import { Fragment, type JSX } from 'react'

import { splitLinks } from '@/lib/split-links'

export function LinkifiedText({ text }: { readonly text: string }): JSX.Element {
  return (
    <>
      {splitLinks(text).map((segment, index) =>
        segment.href === undefined ? (
          <Fragment key={index}>{segment.text}</Fragment>
        ) : (
          <a
            key={index}
            href={segment.href}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all underline underline-offset-2"
          >
            {segment.text}
          </a>
        ),
      )}
    </>
  )
}
