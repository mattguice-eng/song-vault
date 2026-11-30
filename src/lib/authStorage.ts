// Web: Supabase session lives in localStorage (unchanged behavior).
// Native uses authStorage.native.ts (LargeSecureStore).
export const authStorage = {
  getItem: (key: string) => localStorage.getItem(key),
  setItem: (key: string, value: string) => localStorage.setItem(key, value),
  removeItem: (key: string) => localStorage.removeItem(key),
}
