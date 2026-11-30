import { File } from 'expo-file-system'

/**
 * Native (iOS/Android) implementation. Supabase Storage uploads from React Native
 * must use an ArrayBuffer — Blob/FormData bodies upload as empty files.
 */
export async function readFileForUpload(uri: string): Promise<{ body: Blob | ArrayBuffer; size: number }> {
  const buffer = await new File(uri).arrayBuffer()
  if (!buffer || buffer.byteLength === 0) {
    throw new Error('Could not read the selected file. Please try again.')
  }
  return { body: buffer, size: buffer.byteLength }
}
