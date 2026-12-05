import { useEffect, useRef } from "react"
import { useBlocker } from "react-router"

import { useBrowserUnloadGuard, usePanelCloseGuard } from "@/components/patterns/context-panel-guard"

export function useObjectPanelNavigation({
  selectionParam, modeParam, open, dirty, saving, onClose, onDiscard,
}: {
  selectionParam: string
  modeParam?: string
  open: boolean
  dirty: boolean
  saving: boolean
  onClose: () => void
  onDiscard?: () => void
}) {
  const bypass = useRef(false)
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (bypass.current || !open || (!dirty && !saving)) return false
    const current = new URLSearchParams(currentLocation.search)
    const next = new URLSearchParams(nextLocation.search)
    return currentLocation.pathname !== nextLocation.pathname
      || current.get(selectionParam) !== next.get(selectionParam)
      || (modeParam !== undefined && current.get(modeParam) !== next.get(modeParam))
  })
  const guard = usePanelCloseGuard({
    dirty,
    saving,
    onClose: () => {
      if (dirty) onDiscard?.()
      if (blocker.state === "blocked") {
        blocker.proceed()
        return
      }
      bypass.current = true
      try { onClose() } finally { bypass.current = false }
    },
    onContinue: () => { if (blocker.state === "blocked") blocker.reset() },
    onReject: () => { if (blocker.state === "blocked") blocker.reset() },
  })
  const { requestClose } = guard
  useEffect(() => {
    if (blocker.state === "blocked") requestClose("route-change")
  }, [blocker.state, requestClose])
  // Submitted forms preserve their drafts across the existing MFA redirect.
  useBrowserUnloadGuard(open && dirty && !saving)
  return guard
}
