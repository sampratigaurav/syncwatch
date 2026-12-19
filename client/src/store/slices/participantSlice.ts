import type { StateCreator } from 'zustand';
import type { RoomStore } from '../roomStore';
import type { Participant, ParticipantRole } from '../../../../shared/types';

export interface ParticipantSlice {
  role: ParticipantRole | null;
  participants: Participant[];

  setRole: (role: ParticipantRole | null) => void;
  setParticipants: (p: Participant[]) => void;
}

export const createParticipantSlice: StateCreator<RoomStore, [], [], ParticipantSlice> = (set) => ({
  role: null,
  participants: [],

  setRole: (role) => set({ role }),
  setParticipants: (p) => set({ participants: p }),
});
