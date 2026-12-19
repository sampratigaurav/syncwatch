import { useEffect } from 'react';
import { io, Socket } from 'socket.io-client';
import { useRoomStore } from '../store/roomStore';
import { useShallow } from 'zustand/react/shallow';
import { EVENTS, LOCAL_PROTOCOL } from '../../../shared/socketEvents';
import type { Participant } from '../../../shared/types';
import { toast } from 'sonner';
import { SERVER_URL } from '../lib/config';
import { submitLocalFile } from './useFileVerify';
import { useSoundEffects } from './useSoundEffects';

export const socket: Socket = io(SERVER_URL, {
  autoConnect: false,
  reconnection: true,
  reconnectionAttempts: 5,
  reconnectionDelay: 2000,
  reconnectionDelayMax: 10000,
  timeout: 20000,
});

export const useSocket = (navigate?: (to: string) => void) => {
  const { 
    setIsConnected, setLatency, addChatMessage, setParticipants, 
    setPlayback, setRole, setConnectionStatus, setReconnectAttempt 
  } = useRoomStore(useShallow(state => ({
    setIsConnected: state.setIsConnected,
    setLatency: state.setLatency,
    addChatMessage: state.addChatMessage,
    setParticipants: state.setParticipants,
    setPlayback: state.setPlayback,
    setRole: state.setRole,
    setConnectionStatus: state.setConnectionStatus,
    setReconnectAttempt: state.setReconnectAttempt
  })));

  const { playJoinSound, playLeaveSound, playMessageSound } = useSoundEffects();

  useEffect(() => {
    // Track the last time we emitted JOIN_ROOM to prevent double-emit
    // from the connect + reconnect events firing in rapid succession.
    let lastJoinEmittedAt = 0;

    const emitJoinRoom = () => {
      const now = Date.now();
      // Debounce: ignore if we already emitted within the last 1 second
      if (now - lastJoinEmittedAt < 1000) return;
      lastJoinEmittedAt = now;
      const state = useRoomStore.getState();
      if (state.roomId && state.nickname) {
        socket.emit(EVENTS.JOIN_ROOM, { 
          roomId: state.roomId,
          localProtocol: LOCAL_PROTOCOL,
          nickname: state.nickname,
          password: state.roomPassword || undefined,
          reconnectToken: state.reconnectToken || undefined,
          avatarUrl: state.avatarUrl || undefined,
        });
      }
    };

    const onConnect = () => {
      setIsConnected(true);
      setConnectionStatus('connected');
      setReconnectAttempt(0);
      emitJoinRoom();
    };

    if (socket.connected) {
      onConnect();
    }

    socket.connect();

    socket.on('connect', onConnect);

    socket.on('disconnect', (reason) => {
      setIsConnected(false);
      if (reason === 'io server disconnect' || reason === 'io client disconnect') {
        setConnectionStatus('disconnected');
      } else {
        setConnectionStatus('reconnecting');
        toast.loading('Connection lost, reconnecting...', { id: 'reconnect' });
      }
    });

    socket.on('connect_error', () => {
      const state = useRoomStore.getState();
      if (state.connectionStatus !== 'reconnecting') {
        setConnectionStatus('failed');
      }
    });

    socket.on('reconnect_attempt', (attempt) => {
      setConnectionStatus('reconnecting');
      setReconnectAttempt(attempt);
    });

    socket.on('reconnect', () => {
      setConnectionStatus('connected');
      setReconnectAttempt(0);
      toast.dismiss('reconnect');
      toast.success('Reconnected successfully!');
      // NOTE: socket.io fires both 'reconnect' AND 'connect' on a successful reconnect.
      // emitJoinRoom() is debounced to prevent double-emitting JOIN_ROOM which would
      // consume the single-use reconnect token on the first call, then assign viewer
      // role on the second call (because the token is already gone).
      emitJoinRoom();
    });

    socket.on('reconnect_failed', () => {
      setConnectionStatus('failed');
    });

    socket.on(EVENTS.CLIENT_UPDATE_REQUIRED, () => {
      useRoomStore.getState().setErrorToast('A SyncWatch update is required. Close old tabs and reload this page.');
      toast.error('Please reload SyncWatch to join rooms.', { duration: Infinity });
    });

    socket.on(EVENTS.ROOM_NOT_FOUND, () => {
      setConnectionStatus('room_not_found');
    });

    socket.on(EVENTS.ROOM_REQUIRES_PASSWORD, () => {
      useRoomStore.getState().setErrorToast('Room requires a PIN.');
      if (navigate) navigate('/');
    });
    
    socket.on(EVENTS.WRONG_PASSWORD, () => {
      useRoomStore.getState().setErrorToast('Incorrect room PIN.');
      if (navigate) navigate('/');
    });

    socket.on(EVENTS.HOST_LEFT, () => {
      useRoomStore.getState().setErrorToast('The host has left the room.');
      if (navigate) navigate('/');
    });

    // Store the reconnect token issued by the server so we can present it on reconnection
    socket.on(EVENTS.RECONNECT_TOKEN, (data: { token: string }) => {
      if (data && typeof data.token === 'string') {
        useRoomStore.getState().setReconnectToken(data.token);
      }
    });

    socket.on(EVENTS.CHAT_BROADCAST, (msg) => {
      addChatMessage(msg);
      if (msg.senderId !== socket.id && msg.senderId !== 'system') {
        playMessageSound();
      }
    });

    const onParticipantUpdate = (participant: any) => {
      const roomId = useRoomStore.getState().roomId;
      setTimeout(() => {
        const state = useRoomStore.getState();
        if (!roomId || state.roomId !== roomId) return;
        const existing = state.participants.find(p => p.id === participant.id);
        
        if (participant.status === 'removed') {
          setParticipants(state.participants.filter(p => p.id !== participant.id));
          if (participant.id !== socket.id) {
            playLeaveSound();
            toast(`${participant.nickname} left`, { icon: '👋', id: `leave-${participant.id}` });
          }
        } else if (existing) {
          setParticipants(state.participants.map(p => p.id === participant.id ? participant : p));
        } else {
          setParticipants([...state.participants, participant]);
          if (participant.id !== socket.id) {
            playJoinSound();
            toast.success(`${participant.nickname} joined`, { id: `join-${participant.id}` });
          }
        }
      }, 0);
    };
    socket.on(EVENTS.PARTICIPANT_UPDATE, onParticipantUpdate);

    const onRoomState = (roomState: any) => {
       if (roomState.id !== useRoomStore.getState().roomId) return;
       setParticipants(roomState.magnetURI ? roomState.participants.map((p: Participant) => ({ ...p, status: 'disconnected', fileHash: null })) : roomState.participants);
       setPlayback(roomState.magnetURI ? { ...roomState.playback, isPlaying: false } : roomState.playback);
       useRoomStore.getState().setControlPolicy(roomState.controlPolicy, roomState.controllerIds);
       useRoomStore.getState().setRoomHasPassword(roomState.hasPassword);
       if (roomState.chatHistory) {
         useRoomStore.getState().setChatMessages(roomState.chatHistory);
       }
       // NOTE: Do NOT clear roomPassword here. It must survive reconnect cycles so it
       // can be re-sent with JOIN_ROOM if the socket drops and reconnects for a password room.
       // It is cleared in clearRoomState() when the user intentionally leaves.
       const me = roomState.participants.find((p: Participant) => p.id === socket.id);
       if (me) setRole(me.role);
       const state = useRoomStore.getState();
       const hostFile = !roomState.magnetURI && roomState.fileHash && !/^0+$/.test(roomState.fileHash) && roomState.fileSize > 0
         ? { hash: roomState.fileHash, size: roomState.fileSize } : null;
       useRoomStore.setState({ hostFile });
       if (state.localFileUrl && state.fileHash && state.localFileSize !== null) {
         if (!hostFile || me?.fileHash !== state.fileHash || (state.role === 'viewer' && state.fileHash !== hostFile.hash && state.manualMatch !== hostFile.hash) || me?.status !== 'ready') {
           state.setVerifyStatus('computing');
           submitLocalFile();
         } else {
           state.setVerifyStatus('verified');
         }
       } else if (!state.localFileUrl) {
         state.setVerifyStatus('idle');
         if (me?.status === 'ready' && !roomState.magnetURI) socket.emit(EVENTS.FILE_SELECTION_STARTED);
       }
    };
    socket.on(EVENTS.ROOM_STATE, onRoomState);

    socket.on(EVENTS.HOST_FILE_CHANGED, (hostFile: { hash: string; size: number } | null) => {
      const state = useRoomStore.getState();
      useRoomStore.setState({ hostFile, manualMatch: state.manualMatch === hostFile?.hash ? state.manualMatch : null });
      if (state.role === 'viewer' && state.localFileUrl && state.fileHash) {
        state.setVerifyStatus('computing');
        if (hostFile) submitLocalFile();
      }
    });

    const result = (matched: boolean, payload: { hash: string; size: number; hostHash?: string; waiting?: boolean }) => {
      const state = useRoomStore.getState();
      if (!payload || !state.localFileUrl || payload.hash !== state.fileHash || payload.size !== state.localFileSize) return;
      if (state.role === 'viewer' && payload.hostHash !== state.hostFile?.hash) return;
      state.setVerifyStatus(matched ? 'verified' : 'mismatch');
      state.setMismatchError(matched ? null : payload.waiting ? 'Waiting for the host to choose a file.' : 'The bytes differ. Choose the same copy, or confirm that your edit and timeline match.');
    };
    socket.on(EVENTS.FILE_MATCH, payload => result(true, payload));
    socket.on(EVENTS.FILE_MISMATCH, payload => result(false, payload));

    socket.on(EVENTS.CONTROL_POLICY_UPDATE, (payload: { policy: any, controllerIds: string[] }) => {
       useRoomStore.getState().setControlPolicy(payload.policy, payload.controllerIds);
    });

    socket.on(EVENTS.RECONNECT_TOKEN, (payload: { token: string }) => {
       useRoomStore.getState().setReconnectToken(payload.token);
    });

    const pingInterval = setInterval(() => {
      if (socket.connected) {
        socket.emit(EVENTS.PING, { sentAt: Date.now() });
      }
    }, 10000);

    const rttHistory: number[] = [];

    socket.on(EVENTS.PONG, (data: { sentAt: number }) => {
      const rtt = Date.now() - data.sentAt;
      rttHistory.push(rtt);
      if (rttHistory.length > 5) {
        rttHistory.shift();
      }
      const avgRtt = rttHistory.reduce((sum, val) => sum + val, 0) / rttHistory.length;
      setLatency(avgRtt);
    });

    return () => {
      clearInterval(pingInterval);
      socket.off('connect');
      socket.off('disconnect');
      socket.off('connect_error');
      socket.off('reconnect_attempt');
      socket.off('reconnect');
      socket.off('reconnect_failed');
      socket.off(EVENTS.CLIENT_UPDATE_REQUIRED);
      socket.off(EVENTS.ROOM_NOT_FOUND);
      socket.off(EVENTS.ROOM_REQUIRES_PASSWORD);
      socket.off(EVENTS.WRONG_PASSWORD);
      socket.off(EVENTS.RECONNECT_TOKEN);
      socket.off(EVENTS.CHAT_BROADCAST);
      socket.off(EVENTS.PARTICIPANT_UPDATE, onParticipantUpdate);
      socket.off(EVENTS.ROOM_STATE, onRoomState);
      socket.off(EVENTS.HOST_FILE_CHANGED);
      socket.off(EVENTS.FILE_MATCH);
      socket.off(EVENTS.FILE_MISMATCH);
      socket.off(EVENTS.CONTROL_POLICY_UPDATE);
      socket.off(EVENTS.PONG);
      socket.off(EVENTS.HOST_LEFT);
    };
  }, [setIsConnected, setLatency, addChatMessage, setParticipants, setPlayback, setRole, setConnectionStatus, setReconnectAttempt, navigate]);

  return socket;
};
