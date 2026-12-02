/**
 * Native (iOS/Android) room screen: the room is a web page, shown in an in-app WebView so SongVault
 * users and guests get the exact same experience. The web version lives in RoomScreen.web.tsx.
 * Microphone access inside the WebView is granted (NSMicrophoneUsageDescription is already set), so the
 * page's own recorder works as the in-room work tape recorder.
 */
import React from 'react'
import { View, Text, TouchableOpacity, ActivityIndicator, StyleSheet } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import { WebView } from 'react-native-webview'
import { Ionicons } from '@expo/vector-icons'
import { Colors, Fonts, Spacing } from '../../utils/constants'
import { roomUrl } from '../../lib/room'

export default function RoomScreen({ token }: { token: string }) {
  const router = useRouter()
  const uri = `${roomUrl(token)}?embed=1`
  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right', 'bottom']}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          style={styles.back}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Ionicons name="chevron-back" size={22} color={Colors.textPrimary} />
          <Text style={styles.backText}>Back</Text>
        </TouchableOpacity>
        <Text style={styles.title}>Live room</Text>
        <View style={styles.back} />
      </View>
      <WebView
        key={token}
        source={{ uri }}
        style={styles.web}
        startInLoadingState
        renderLoading={() => (
          <View style={styles.loading}><ActivityIndicator color={Colors.primary} size="large" /></View>
        )}
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        mediaCapturePermissionGrantType="grant"
        allowsBackForwardNavigationGestures={false}
        // Only the room page itself; other links open outside the app.
        originWhitelist={['https://*']}
        setSupportMultipleWindows={false}
        containerStyle={{ backgroundColor: Colors.background }}
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.background },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: Spacing.sm, paddingVertical: Spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Colors.border, backgroundColor: Colors.surface,
  },
  back: { flexDirection: 'row', alignItems: 'center', minWidth: 72 },
  backText: { color: Colors.textPrimary, fontSize: Fonts.sizes.md },
  title: { color: Colors.textPrimary, fontSize: Fonts.sizes.lg, fontWeight: '700' },
  web: { flex: 1, backgroundColor: Colors.background },
  loading: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.background },
})
