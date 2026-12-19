import { expect, it, vi } from 'vitest';
import { readVideoFolder } from '../lib/localVideoFolder';
const file = (name: string) => new File(['fixture'], name, { type: 'video/mp4' });
it('uses the first natural-sort video and ignores non-video entries', async () => {
  const ten = { kind: 'file' as const, name: 'Episode 10.mp4', getFile: vi.fn(async () => file('Episode 10.mp4')) };
  const two = { kind: 'file' as const, name: 'Episode 2.mp4', getFile: vi.fn(async () => file('Episode 2.mp4')) };
  const note = { kind: 'file' as const, name: 'notes.txt', getFile: vi.fn(async () => file('notes.txt')) };
  const result = await readVideoFolder({ async *values() { yield ten; yield note; yield two; } }, () => true);
  expect(result?.file.name).toBe(two.name);
  expect(result?.handles).toEqual([two, ten]);
  expect(ten.getFile).not.toHaveBeenCalled();
  expect(note.getFile).not.toHaveBeenCalled();
});
it('discards a slow folder selection after replacement or leave', async () => {
  let current = true;
  const pending = { kind: 'file' as const, name: 'a.mp4', getFile: async () => { current = false; return file('a.mp4'); } };
  expect(await readVideoFolder({ async *values() { yield pending; } }, () => current)).toBeNull();
});
