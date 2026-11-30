import { createClient } from '@supabase/supabase-js'
import { authStorage } from './authStorage'
import { AppState, Platform } from 'react-native'

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    // Native: LargeSecureStore (encrypted AsyncStorage + key in SecureStore); web: localStorage
    storage: authStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: Platform.OS === 'web',
  },
})

/**
 * Retry a Supabase operation once if it fails with an auth error (JWT expired).
 * This handles the edge case where auto-refresh hasn't completed yet.
 */
export async function withAuthRetry<R extends { error: any }>(
  operation: () => PromiseLike<R>
): Promise<R> {
  // Accepts a Supabase query builder directly (builders are thenables, not Promises),
  // and preserves the builder's result type (data, count, ...).
  const result = await operation()
  if (result.error && (
    result.error.message?.includes('JWT') ||
    result.error.message?.includes('token') ||
    result.error.code === 'PGRST301' ||
    result.error.status === 401
  )) {
    // Try refreshing the session and retry once
    const { error: refreshError } = await supabase.auth.refreshSession()
    if (!refreshError) {
      return operation()
    }
  }
  return result
}

// On native, the JS timer that auto-refreshes the session is suspended while the app is
// backgrounded, so the access token can be expired when the user comes back. Supabase's
// recommended React Native setup: only run auto-refresh while the app is in the foreground.
// (This is the main cause of the "JWT expired" errors withAuthRetry papers over.)
if (Platform.OS !== 'web') {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      supabase.auth.startAutoRefresh()
    } else {
      supabase.auth.stopAutoRefresh()
    }
  })
}
