package com.agaric.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.util.Log
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.IOException

/**
 * The folder *Import folder* and *Import Obsidian vault* read: the system's
 * folder picker, then the files of the folder picked there. wry's
 * `RustWebChromeClient` answers a web page's folder input with the picker for
 * files, whose files carry no path.
 *
 * The Rust side is `src-tauri/src/commands/folder_import.rs`. A picked folder is
 * reached by document ids, not paths, so [listFolder] keeps each file's document
 * by its path for [copyFile]; one folder is imported at a time.
 *
 * The repo has no Kotlin test harness: CI's `android-build` compiles this, and
 * `scripts/android-e2e-folder-import.mjs` imports a folder on an emulator.
 */
@TauriPlugin
class FolderImportPlugin(private val activity: Activity) : Plugin(activity) {
  /** The documents of the folder listed last, by their path below it. */
  @Volatile private var documents = emptyMap<String, Uri>()

  /** Resolves `{ folder }`, absent when the user picked none. */
  @Command
  fun pickFolder(invoke: Invoke) {
    startActivityForResult(invoke, Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), "folderPicked")
  }

  @ActivityCallback
  fun folderPicked(invoke: Invoke, result: ActivityResult) {
    invoke.resolve(JSObject().apply { result.data?.data?.let { put("folder", it.toString()) } })
  }

  /** Resolves `{ files: [{ path, size_bytes }] }`, every file below `{ folder }`. */
  @Command
  fun listFolder(invoke: Invoke) {
    val tree = Uri.parse(invoke.getArgs().getString("folder"))
    inBackground(invoke) {
      val found = mutableMapOf<String, Uri>()
      val files = JSArray()
      val folders = ArrayDeque(listOf("" to DocumentsContract.getTreeDocumentId(tree)))
      while (folders.isNotEmpty()) {
        val (above, id) = folders.removeFirst()
        val rows = activity.contentResolver.query(
          DocumentsContract.buildChildDocumentsUriUsingTree(tree, id),
          arrayOf(
            Document.COLUMN_DOCUMENT_ID,
            Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE,
            Document.COLUMN_SIZE,
          ),
          null,
          null,
          null,
        ) ?: throw IOException("the folder '$above' did not open")
        rows.use {
          while (it.moveToNext()) {
            val path = above + it.getString(1)
            if (it.getString(2) == Document.MIME_TYPE_DIR) {
              folders.add("$path/" to it.getString(0))
            } else {
              found[path] = DocumentsContract.buildDocumentUriUsingTree(tree, it.getString(0))
              files.put(JSObject().put("path", path).put("size_bytes", it.getLong(3)))
            }
          }
        }
      }
      documents = found
      JSObject().put("files", files)
    }
  }

  /**
   * Resolves `{ copy }`, the path of a copy of the file at `{ path }` in the folder listed last,
   * which the caller removes. The bytes do not go in the answer, a JSON string the JVM would hold
   * several times over.
   */
  @Command
  fun copyFile(invoke: Invoke) {
    val path = invoke.getArgs().getString("path")
    inBackground(invoke) {
      val stream = documents[path]?.let { activity.contentResolver.openInputStream(it) }
        ?: throw IOException("$path is no file of the folder")
      val copy = File.createTempFile("import-", null, activity.cacheDir)
      try {
        stream.use { from -> copy.outputStream().use { from.copyTo(it) } }
      } catch (e: Exception) {
        copy.delete()
        throw e
      }
      JSObject().put("copy", copy.path)
    }
  }

  /** Answers [invoke] with what [work] returns, off the caller's thread. */
  private fun inBackground(invoke: Invoke, work: () -> JSObject) {
    Thread {
      try {
        invoke.resolve(work())
      } catch (e: Exception) {
        Log.w(TAG, "could not read the picked folder", e)
        invoke.reject(e.message ?: e.toString())
      }
    }.start()
  }

  private companion object {
    const val TAG = "AgaricFolderImport"
  }
}
