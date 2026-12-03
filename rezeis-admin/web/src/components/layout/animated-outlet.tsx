import { useContext } from 'react'
import { UNSAFE_LocationContext, useOutlet } from 'react-router'

import { PageTransition } from '@/lib/motion'

/** The shell's scroller (`admin-shell.tsx`): the page scrolls inside it, not the window. */
const MAIN_CONTENT_ID = 'admin-main-content'

/**
 * The routed page, changed the way the motion board changes a section: the page
 * that was open leaves upwards, then the one just opened arrives from below
 * (`PageTransition`, 160 + 240 ms).
 *
 * KEYED BY PATHNAME. A section, a user card, another user's card — each is a new
 * page and gets the transition. A query string or a hash is not: paging through
 * a list, filtering it, switching a hub's tab (`#appearance`) leave the same
 * page mounted, as they always did. The pathname is also what each page's error
 * boundary is keyed by (`RouteErrorBoundary` in `router.tsx`), so the transition
 * remounts nothing that was not remounted before.
 *
 * THE LEAVING PAGE KEEPS ITS OWN LOCATION. For those 160 ms it is still on
 * screen, and React would re-render it under the router's NEW location: its
 * error boundary — keyed by `useLocation().pathname` — would remount the whole
 * page mid-fade, a hub reading its tab from the hash would flip to the default
 * tab, a list reading its filters from the query would drop them and fetch the
 * unfiltered list for a page nobody is looking at. So each page is handed its
 * outlet together with the location it was rendered for, and AnimatePresence
 * renders a leaving page from that last element (`PageTransition`). React Router
 * exposes the context only as `UNSAFE_LocationContext`; it is the context
 * `<Routes location>` itself provides, which the data router has no prop for.
 *
 * THE NEW PAGE OPENS AT ITS TOP. The page scrolls inside `<main>`, which stays
 * mounted, so a section opened from far down the last one used to open just as
 * far down. The reset happens when the old page is gone and before the new one
 * mounts, so neither of them is seen jumping.
 */
export function AnimatedOutlet() {
  const outlet = useOutlet()
  const location = useContext(UNSAFE_LocationContext)

  return (
    <PageTransition keyId={location.location.pathname} onExitComplete={scrollMainToTop}>
      <UNSAFE_LocationContext.Provider value={location}>{outlet}</UNSAFE_LocationContext.Provider>
    </PageTransition>
  )
}

function scrollMainToTop(): void {
  const main = document.getElementById(MAIN_CONTENT_ID)
  if (main !== null) main.scrollTop = 0
}
