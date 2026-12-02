// Native-safe entry: API client only (no Yjs, so nothing heavy ends up in the iOS/Android bundle).
// Web-only pieces import './sync' and './persist' directly.
export * from './api'
