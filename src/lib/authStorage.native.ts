// Native session storage — Supabase's documented "LargeSecureStore" pattern.
// SecureStore (iOS Keychain) is meant for values under 2048 bytes and a Supabase session
// can be larger, so the session is AES-256-CTR encrypted into AsyncStorage and only the
// random 256-bit key is kept in SecureStore.
// https://supabase.com/docs/guides/auth/quickstarts/react-native
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import * as Crypto from 'expo-crypto'
import * as aesjs from 'aes-js'

async function encrypt(key: string, value: string): Promise<string> {
  const encryptionKey = Crypto.getRandomBytes(256 / 8)
  const cipher = new aesjs.ModeOfOperation.ctr(encryptionKey, new aesjs.Counter(1))
  const encryptedBytes = cipher.encrypt(aesjs.utils.utf8.toBytes(value))
  await SecureStore.setItemAsync(key, aesjs.utils.hex.fromBytes(encryptionKey))
  return aesjs.utils.hex.fromBytes(encryptedBytes)
}

async function decrypt(key: string, value: string): Promise<string | null> {
  const encryptionKeyHex = await SecureStore.getItemAsync(key)
  if (!encryptionKeyHex) return null
  const cipher = new aesjs.ModeOfOperation.ctr(
    aesjs.utils.hex.toBytes(encryptionKeyHex),
    new aesjs.Counter(1),
  )
  return aesjs.utils.utf8.fromBytes(cipher.decrypt(aesjs.utils.hex.toBytes(value)))
}

export const authStorage = {
  async getItem(key: string): Promise<string | null> {
    const encrypted = await AsyncStorage.getItem(key)
    if (encrypted) {
      try {
        return await decrypt(key, encrypted)
      } catch {
        return null
      }
    }
    // Migration from builds <= 4, which stored the session JSON directly in SecureStore.
    // The new scheme stores a 64-char hex key there, so JSON means a legacy session.
    // It's rewritten in the new format the next time Supabase saves the session.
    const legacy = await SecureStore.getItemAsync(key)
    return legacy && legacy.startsWith('{') ? legacy : null
  },
  async setItem(key: string, value: string): Promise<void> {
    const encrypted = await encrypt(key, value)
    await AsyncStorage.setItem(key, encrypted)
  },
  async removeItem(key: string): Promise<void> {
    await AsyncStorage.removeItem(key)
    await SecureStore.deleteItemAsync(key)
  },
}
