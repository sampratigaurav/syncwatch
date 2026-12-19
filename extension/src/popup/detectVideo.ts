/** Recover an already-open tab using the exact script paths in the built manifest. */
export async function detectVideo(tabId: number): Promise<boolean> {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: 'PING' })
    if (response?.pong) return true
  } catch { /* The tab predates installation or extension reload. */ }
  const scripts = (chrome.runtime.getManifest().content_scripts ?? []) as Array<{ world?: 'MAIN' | 'ISOLATED'; js?: string[] }>
  for (const world of ['MAIN', 'ISOLATED'] as const) {
    const files = scripts.filter(script => (script.world ?? 'ISOLATED') === world).flatMap(script => script.js ?? [])
    if (!files.length) throw new Error('The extension build is missing its YouTube scripts.')
    await chrome.scripting.executeScript({ target: { tabId }, world, files })
  }
  const response = await chrome.tabs.sendMessage(tabId, { type: 'PING' })
  return response?.pong === true
}
