// Experimental rooms are available by default, with an explicit deployment opt-out.
export const isRoomV2Enabled = (value: string | undefined): boolean => value !== 'false';
