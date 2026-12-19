import { useCallback, useEffect, useRef } from 'react';
import { useRoomStore } from '../store/roomStore';
import { socket } from './useSocket';
import { EVENTS } from '../../../shared/socketEvents';
import { localFileIdentity } from '../lib/localFileIdentity';

export function submitLocalFile() {
  const state = useRoomStore.getState();
  if (!socket.connected || !state.roomId || !state.localFileUrl || !state.fileHash || state.localFileSize === null) return;
  socket.emit(EVENTS.FILE_VERIFIED, {
    hash: state.fileHash, size: state.localFileSize, name: state.fileName || 'video',
    ...(state.manualMatch && state.hostFile?.hash === state.manualMatch ? { confirmHostHash: state.manualMatch } : {}),
  });
}

export const useFileVerify = () => {
  const mismatchError = useRoomStore(state => state.mismatchError);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);

  const verifyFile = useCallback(async (file: File) => {
    const state = useRoomStore.getState();
    if (!state.roomId || !state.role) return;
    const request = ++generation.current;
    const roomId = state.roomId;
    const url = URL.createObjectURL(file);
    state.setLocalFileUrl(url);
    state.setFileDetails(null, file.name);
    state.setVerifyStatus('computing');
    state.setMismatchError(null);
    if (socket.connected) socket.emit(EVENTS.FILE_SELECTION_STARTED);
    const current = () => generation.current === request && useRoomStore.getState().roomId === roomId && useRoomStore.getState().localFileUrl === url;
    try {
      const hash = await localFileIdentity(file, current);
      if (!hash || !current()) return;
      useRoomStore.setState({ fileHash: hash, localFileSize: file.size });
      submitLocalFile();
    } catch {
      if (!current()) return;
      state.setLocalFileUrl(null);
      state.setVerifyStatus('mismatch');
      state.setMismatchError('Unable to read this video. Choose a nonempty file in a secure browser tab.');
    }
  }, []);

  const forceAccept = useCallback(() => {
    const state = useRoomStore.getState();
    if (state.role !== 'viewer' || !state.hostFile || !state.fileHash || !state.localFileUrl || state.localFileSize === null) return;
    state.setVerifyStatus('computing');
    useRoomStore.setState({ manualMatch: state.hostFile.hash });
    submitLocalFile();
  }, []);

  return { verifyFile, mismatchError, forceAccept };
};
