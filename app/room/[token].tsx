import React from 'react'
import { useLocalSearchParams } from 'expo-router'
import RoomScreen from '../../src/components/room/RoomScreen'

/**
 * Public route (no login): /room/<token>
 *   i.… invite token — guest link; asks for a name (signed-in users with access skip that)
 *   m.… member token — issued to signed-in users by the app (opens straight in)
 */
export default function RoomRoute() {
  const { token } = useLocalSearchParams<{ token: string }>()
  // key: reset all room state if the route's token changes
  return <RoomScreen key={String(token)} token={String(token)} />
}
