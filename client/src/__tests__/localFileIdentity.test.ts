// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { localFileIdentity } from '../lib/localFileIdentity';

describe('full-file local identity', () => {
  it('matches identical complete content and detects a change after the first chunk', async () => {
    const first = new Uint8Array(4 * 1024 * 1024);
    const a = new Blob([first, 'a']);
    const b = new Blob([first, 'b']);
    const hash = await localFileIdentity(a, () => true);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await localFileIdentity(a, () => true)).toBe(hash);
    expect(await localFileIdentity(b, () => true)).not.toBe(hash);
  });
  it('cancels and rejects empty files', async () => {
    expect(await localFileIdentity(new Blob(['owned']), () => false)).toBeNull();
    await expect(localFileIdentity(new Blob([]), () => true)).rejects.toThrow('Empty');
  });
});
