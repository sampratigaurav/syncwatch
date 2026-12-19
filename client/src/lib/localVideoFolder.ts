type LocalVideoHandle = { kind: 'file'; name: string; getFile: () => Promise<File> };
type DirectoryEntry = LocalVideoHandle | { kind: 'directory'; name: string };
export type LocalVideoDirectory = { values: () => AsyncIterable<DirectoryEntry> };

export async function readVideoFolder(directory: LocalVideoDirectory, current: () => boolean) {
  const handles: LocalVideoHandle[] = [];
  for await (const entry of directory.values()) {
    if (!current()) return null;
    if (entry.kind === 'file' && /\.(mp4|mkv|webm)$/i.test(entry.name)) handles.push(entry);
  }
  if (!current()) return null;
  if (!handles.length) throw new Error('No video files found in the selected folder.');
  handles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  const file = await handles[0].getFile();
  return current() ? { handles, file } : null;
}
