import { useWindowDimensions } from 'react-native'
import type { Edge } from 'react-native-safe-area-context'

/**
 * Safe-area edges for screens that sit above the bottom tab bar.
 * The tab bar already pads itself for the home indicator, so the screen
 * must not add a second bottom inset (that leaves a dead gap above the tabs on iPhone).
 * No-op on web (insets are 0 there).
 */
export const TAB_SCREEN_EDGES: Edge[] = ['top', 'left', 'right']

/** Phone-width breakpoint. Desktop web is unaffected. */
export const COMPACT_MAX_WIDTH = 600

export function useIsCompact() {
  const { width } = useWindowDimensions()
  return width < COMPACT_MAX_WIDTH
}
