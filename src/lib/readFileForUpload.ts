/**
 * Read a local file URI into a body suitable for supabase.storage.upload().
 *
 * Web implementation: fetch the (blob:/data:/http) URI into a Blob.
 * The native implementation lives in readFileForUpload.native.ts — on iOS/Android,
 * uploading a Blob from fetch(uri) produces 0-byte objects in Supabase Storage,
 * so native reads the file into an ArrayBuffer instead.
 */
export async function readFileForUpload(uri: string): Promise<{ body: Blob | ArrayBuffer; size: number }> {
  const response = await fetch(uri)
  if (!response.ok) throw new Error('Could not read the selected file. Please try again.')
  const blob = await response.blob()
  return { body: blob, size: blob.size }
}
