// shared/types.ts

export type ParticipantRole = 'host' | 'viewer'
export type ParticipantStatus = 'ready' | 'buffering' | 'disconnected'

export interface Participant {
  id: string
  nickname: string
  role: ParticipantRole
  status: ParticipantStatus
  fileHash: string | null
  fileSize?: number | null
  latencyMs: number
  joinedAt: number
  avatarUrl?: string
}

export interface PlaybackState {
  isPlaying: boolean
  currentTime: number
  lastUpdatedAt: number
  hostId: string
  lastActionBy?: string
  lastActionNickname?: string
  playbackRate?: number
}

export type ControlPolicy = 'host_only' | 'everyone' | 'selected'

export interface SubtitleState {
  isEnabled: boolean
  trackIndex: number
}

export interface VoiceParticipant {
  id: string
  nickname: string
  isMuted: boolean
  isSpeaking: boolean
  avatarUrl?: string
}

export interface RoomState {
  id: string
  createdAt: number
  playback: PlaybackState
  subtitleState: SubtitleState
  hasPassword: boolean
  password: string | null
  passwordSalt: string | null
  participants: Map<string, Participant>
  chatHistory: ChatMessage[]
  fileHash: string | null
  fileName: string | null
  fileSize: number | null
  magnetURI: string | null
  controlPolicy: ControlPolicy
  controllerIds: string[]
  voiceParticipants: VoiceParticipant[]
}

export interface SetControlPolicyPayload {
  policy: ControlPolicy
  controllerIds: string[]
}

export interface ChatMessage {
  id: string
  senderId: string
  senderNickname: string
  text: string
  timestamp: number
  avatarUrl?: string
}

export type PlaybackAction = 'play' | 'pause' | 'seek' | 'sync_check' | 'subtitle_toggle' | 'subtitle_track_change' | 'playback_rate_change'

export interface PlaybackEvent {
  action: PlaybackAction
  currentTime: number
  timestamp: number
  lastActionBy?: string
  lastActionNickname?: string
  subtitleState?: SubtitleState
  playbackRate?: number
}

export interface FileVerifyPayload {
  hash: string
  name: string
  size: number
  duration?: number
}

export interface ReactionPayload {
  emoji: string
  senderId: string
  senderNickname: string
  id: string
}

// Phase 1 contracts are additive. Keep legacy RoomState and PlaybackEvent unchanged.
export * from './roomProtocol';
