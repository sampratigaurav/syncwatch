export const LOCAL_PROTOCOL = 1;

export const EVENTS = {
  // client → server
  JOIN_ROOM: 'join_room',
  FILE_SELECTION_STARTED: 'file_selection_started',
  HOST_FILE_CHANGED: 'host_file_changed',
  FILE_VERIFIED: 'file_verified',
  PLAYBACK_EVENT: 'playback_event',
  BUFFERING_STATE: 'buffering_state',
  CHAT_MESSAGE: 'chat_message',
  TYPING_START: 'typing_start',
  TYPING_STOP: 'typing_stop',
  PING: 'ping',
  SET_CONTROL_POLICY: 'set_control_policy',
  SET_MAGNET_LINK: 'set_magnet_link',
  TORRENT_HEALTH_UPDATE: 'torrent_health_update',

  // server → client
  RECONNECT_TOKEN: 'reconnect_token',
  CLIENT_UPDATE_REQUIRED: 'client_update_required',
  ROOM_STATE: 'room_state',
  PLAYBACK_BROADCAST: 'playback_broadcast',
  PARTICIPANT_UPDATE: 'participant_update',
  FILE_MISMATCH: 'file_mismatch',
  FILE_MATCH: 'file_match',
  CHAT_BROADCAST: 'chat_broadcast',
  FORCE_PAUSE: 'force_pause',
  RESUME_ALLOWED: 'resume_allowed',
  PONG: 'pong',
  HOST_LEFT: 'host_left',
  CONTROL_POLICY_UPDATE: 'control_policy_update',
  ROOM_NOT_FOUND: 'room_not_found',
  ROOM_CLOSED: 'room_closed',
  SUBTITLE_STATE_BROADCAST: 'subtitle_state_broadcast',
  WRONG_PASSWORD: 'wrong_password',
  ROOM_REQUIRES_PASSWORD: 'room_requires_password',
  LOAD_NEXT_EPISODE: 'load_next_episode',

  // WebRTC Voice Chat Signalling
  WEBRTC_OFFER: 'webrtc_offer',
  WEBRTC_ANSWER: 'webrtc_answer',
  WEBRTC_ICE_CANDIDATE: 'webrtc_ice_candidate',
  VOICE_JOIN: 'voice_join',
  VOICE_LEAVE: 'voice_leave',
  VOICE_STATE_UPDATE: 'voice_state_update',
  VOICE_MUTE_TOGGLE: 'voice_mute_toggle',
  VOICE_SPEAKING: 'voice_speaking',

  // Reactions
  SEND_REACTION: 'send_reaction',
  REACTION_BROADCAST: 'reaction_broadcast',
} as const;
