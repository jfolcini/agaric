import type { Editor } from '@tiptap/react'

/**
 * Forget `editor`'s own undo and redo steps.
 *
 * We reset the History plugin's internal state directly via setMeta,
 * which avoids state.reconfigure() — reconfigure creates a new plugins
 * array reference that causes ProseMirror's updatePluginViews to destroy
 * and recreate ALL plugin views (including Suggestion views), breaking
 * suggestion popups (slash commands, tag picker, etc.) and adding
 * unnecessary overhead on every block switch.
 */
export function clearHistory(editor: Editor): void {
  // Plugin.key is @internal in ProseMirror's types but always present at runtime
  const histPlugin = editor.state.plugins.find((p) =>
    (p as unknown as { key: string }).key.startsWith('history$'),
  )
  if (!histPlugin?.spec.state?.init) return
  const freshHistory = histPlugin.spec.state.init({}, editor.state)
  const { tr } = editor.state
  tr.setMeta(histPlugin, { historyState: freshHistory })
  tr.setMeta('addToHistory', false)
  editor.view.dispatch(tr)
}
