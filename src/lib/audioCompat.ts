/**
 * Minimal expo-av–style wrapper around expo-audio.
 *
 * expo-av was removed in Expo SDK 55 and no longer compiles for iOS
 * (ExpoModulesCore/EXEventEmitter.h is gone). This keeps the small subset of the
 * `Audio` API the song screen uses (Sound, Recording, setAudioModeAsync,
 * requestPermissionsAsync) so call sites stay unchanged. Times are in
 * milliseconds like expo-av; expo-audio itself uses seconds.
 */
import { Platform } from 'react-native'
import {
  createAudioPlayer,
  setAudioModeAsync as setExpoAudioModeAsync,
  requestRecordingPermissionsAsync,
  AudioModule,
  RecordingPresets,
} from 'expo-audio'
import type { AudioPlayer, AudioRecorder, AudioStatus, RecordingOptions } from 'expo-audio'

export type AVPlaybackStatus =
  | {
      isLoaded: true
      isBuffering: boolean
      isPlaying: boolean
      positionMillis: number
      durationMillis?: number
      didJustFinish: boolean
    }
  | { isLoaded: false }

type StatusCallback = (status: AVPlaybackStatus) => void

function toAVStatus(s: AudioStatus): AVPlaybackStatus {
  if (!s.isLoaded) return { isLoaded: false }
  return {
    isLoaded: true,
    isBuffering: s.isBuffering,
    isPlaying: s.playing,
    positionMillis: Math.round((s.currentTime ?? 0) * 1000),
    durationMillis: s.duration ? Math.round(s.duration * 1000) : undefined,
    didJustFinish: s.didJustFinish,
  }
}

class Sound {
  private subscription: { remove: () => void } | null = null
  private released = false

  private constructor(private player: AudioPlayer, onStatus?: StatusCallback) {
    if (onStatus) {
      this.subscription = player.addListener('playbackStatusUpdate', (s: AudioStatus) => onStatus(toAVStatus(s)))
    }
  }

  static async createAsync(
    source: { uri: string },
    initialStatus?: { shouldPlay?: boolean },
    onStatus?: StatusCallback,
  ): Promise<{ sound: Sound }> {
    const player = createAudioPlayer({ uri: source.uri }, { updateInterval: 250 })
    const sound = new Sound(player, onStatus)
    if (initialStatus?.shouldPlay) player.play()
    return { sound }
  }

  async playAsync() {
    if (this.released) return
    // expo-audio stays parked at the end after finishing; restart from the top like expo-av
    const { currentTime, duration } = this.player
    if (duration > 0 && currentTime >= duration - 0.25) await this.player.seekTo(0)
    this.player.play()
  }

  async pauseAsync() {
    if (!this.released) this.player.pause()
  }

  async stopAsync() {
    if (this.released) return
    this.player.pause()
    await this.player.seekTo(0)
  }

  async setPositionAsync(millis: number) {
    if (!this.released) await this.player.seekTo(millis / 1000)
  }

  async unloadAsync() {
    if (this.released) return
    this.released = true
    this.subscription?.remove()
    this.subscription = null
    try {
      this.player.pause()
      this.player.remove()
    } catch {
      // already released
    }
  }
}

function platformRecordingOptions(options: RecordingOptions) {
  const common = {
    extension: options.extension,
    sampleRate: options.sampleRate,
    numberOfChannels: options.numberOfChannels,
    bitRate: options.bitRate,
    isMeteringEnabled: options.isMeteringEnabled ?? false,
  }
  const platform = Platform.OS === 'ios' ? options.ios : Platform.OS === 'android' ? options.android : options.web
  return { ...common, ...platform }
}

class Recording {
  private constructor(private recorder: AudioRecorder) {}

  static async createAsync(options: RecordingOptions = RecordingPresets.HIGH_QUALITY): Promise<{ recording: Recording }> {
    const recorder: AudioRecorder = new (AudioModule as any).AudioRecorder(platformRecordingOptions(options))
    await recorder.prepareToRecordAsync()
    recorder.record()
    return { recording: new Recording(recorder) }
  }

  async stopAndUnloadAsync() {
    await this.recorder.stop()
  }

  getURI(): string | null {
    return this.recorder.uri
  }
}

async function setAudioModeAsync(mode: { playsInSilentModeIOS?: boolean; allowsRecordingIOS?: boolean }) {
  await setExpoAudioModeAsync({
    ...(mode.playsInSilentModeIOS !== undefined ? { playsInSilentMode: mode.playsInSilentModeIOS } : {}),
    ...(mode.allowsRecordingIOS !== undefined ? { allowsRecording: mode.allowsRecordingIOS } : {}),
  })
}

export const Audio = {
  Sound,
  Recording,
  RecordingOptionsPresets: RecordingPresets,
  setAudioModeAsync,
  requestPermissionsAsync: requestRecordingPermissionsAsync,
}

// Instance types, so `useState<Audio.Sound | null>` keeps working
export declare namespace Audio {
  type Sound = SoundInstance
  type Recording = RecordingInstance
}
type SoundInstance = Sound
type RecordingInstance = Recording
