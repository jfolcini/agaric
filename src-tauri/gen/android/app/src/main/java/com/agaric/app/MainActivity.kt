package com.agaric.app

import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Icon
import android.os.Bundle
import android.os.Process
import android.util.Log
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.util.concurrent.atomic.AtomicReference

/**
 * Keeps the webview out of the status and navigation bars, and keeps the
 * strip behind them painted in the app's OWN theme colour.
 *
 * WHY THIS EXISTS
 * ---------------
 * `enableEdgeToEdge()` makes the activity draw behind the system bars, and from
 * `targetSdk = 36` (Android 15+) the platform enforces that anyway — so removing
 * the call would not buy anything back. Left alone, the webview is laid out at
 * the full display size and the app paints its own header underneath the system
 * clock. That is not only a cosmetic overlap: the status bar window sits ABOVE
 * the app window in the z-order and eats touches in its strip, so the header's
 * leading control — the nav hamburger, which lands at y≈21..139px against a
 * 132px status bar inset on a Pixel 8 — cannot be tapped at all (#4301).
 *
 * WHAT WE DO
 * ----------
 * Pad the webview's parent (the activity's content frame) by the system-bar
 * insets, which shrinks the MATCH_PARENT webview inside it. The webview then
 * never overlaps a system bar, in either pixels or touch region.
 *
 * The web layer needs no cooperation for the inset itself: `index.css` keeps
 * reading `env(safe-area-inset-*)`, which stays 0 here because the webview no
 * longer intersects a system bar or the display cutout. iOS and desktop are
 * untouched.
 *
 * THE KEYBOARD (#6790)
 * --------------------
 * The bottom padding is the larger of the navigation bar and the on-screen
 * keyboard, so the webview ends at the keyboard's top and the page's layout
 * viewport shrinks with it, as `adjustResize` did before edge-to-edge. The
 * ime() inset is not forwarded to the webview: there it would shrink only the
 * visual viewport, leaving a short window panned over the full-height layout,
 * and the top of a long page a second swipe away. WebView ignores the
 * `interactive-widget` viewport key, so this is the only way to the
 * `resizes-content` behaviour.
 *
 * KEEPING THE STRIP ON-THEME: THE `ThemeBridge` (#4433)
 * -------------------------------------------------------
 * Padding (rather than resizing) `host` means anything painted on `host`
 * itself — not just the webview — shows through the padding, i.e. behind the
 * system bars. Left unpainted, that strip falls back to the Android theme's
 * DayNight `windowBackground`, resolved once at activity creation and never
 * revisited: the `<activity>` declares `android:configChanges="…|uiMode"`, so
 * a uiMode change is delivered to the running activity instead of recreating
 * it, and nothing re-resolves `windowBackground` in response. Worse, the
 * app's theme is a WEB-layer preference the native side never sees at all —
 * `src/hooks/useTheme.ts` offers seven (light, dark, auto, solarized-light,
 * solarized-dark, dracula, one-dark-pro), settable independently of the OS —
 * so `windowBackground` can neither match a custom theme nor track a live OS
 * switch.
 *
 * [ThemeBridge] closes this by letting the web layer paint `host` itself.
 * `useTheme.ts` calls `AgaricThemeBridge.applyBackground(r, g, b, isDark)`
 * (via `src/lib/platform/android-theme-bridge.ts`) every time the resolved
 * theme changes — including a live OS switch while the preference is
 * `'auto'` — and the bridge repaints [contentHost] and re-tints the system
 * bar icons (`isAppearanceLightStatusBars`/`NavigationBars`, so the icons
 * stay legible against whichever colour just landed) on every call, not only
 * once at activity creation.
 *
 * Before the page has painted, the window, the web view and the strip have the ground the
 * web layer kept for this start with `keepGrounds` (#8268), one for the phone in
 * light and one for it in dark; the first start of all has `R.color.page`.
 *
 * This is a WEB -> NATIVE call, the opposite direction from the mechanism
 * that failed in #4301 (see below), and does not share its failure mode:
 * `addJavascriptInterface` binds an object to the WEBVIEW INSTANCE, not to
 * any one document, and Tauri's own IPC on Android already uses the exact
 * same primitive for every `invoke()` call — so there is no "pushed before
 * the real document loaded" race to have.
 *
 * WHY NOT PUSH THE INSETS INTO CSS
 * --------------------------------
 * The previous fix injected the insets as `--safe-area-*` custom properties via
 * `evaluateJavascript`, and could not work: wry calls `setWebView` (which is
 * what invokes `onWebViewCreate` below) BEFORE it calls `loadUrl`, so the first
 * push always landed on the pre-navigation document and was wiped by the app's
 * own document — while the "did anything change?" cache it kept to avoid
 * redundant pushes then suppressed every later re-application, because the
 * insets themselves never changed. A native layout inset has no document to
 * outlive. (This is about the INSETS specifically; [ThemeBridge] above pushes
 * a COLOUR, in the other direction, through a different mechanism.)
 *
 * WHAT ANOTHER APP OR A SHORTCUT ASKS FOR: THE `ShareBridge` (#6555, #7613)
 * --------------------------------------------------------------------------
 * The manifest puts Agaric in the share sheet for `text/plain` (`ACTION_SEND`)
 * and in the menu over selected text (`ACTION_PROCESS_TEXT`), both through
 * [TextEntryActivity], which passes the intent on; the shortcuts
 * behind the app's icon and [QuickCaptureTileService] start the activity with
 * an action of our own. The intent arrives in [onCreate] when it starts the app, in [onNewIntent] when
 * the app is running (`launchMode="singleTask"`). Both keep what it brought in
 * [pendingSharedText] or [pendingAction], and the web layer takes it through
 * `AgaricShareBridge` once it has started and each time the page becomes
 * visible (`src/hooks/useAndroidShareTarget.ts`), then opens what was asked
 * for. It is pulled, never pushed, for the reason above: an intent that starts
 * the app arrives before the document exists.
 *
 * The shortcuts are set here in code, not in a `shortcuts.xml`: Android starts
 * those with `FLAG_ACTIVITY_CLEAR_TASK`, which destroys the running app and
 * what is being typed in it.
 *
 * BACK AT THE ROOT: THE `BackBridge`
 * ----------------------------------
 * Tauri's `AppPlugin` hands every Back to the web layer once
 * `src/hooks/useAndroidBackButton.ts` has registered its listener. With
 * nothing left to go back to, the web layer calls
 * `AgaricBackBridge.moveTaskToBack()`, and the app leaves the screen with its
 * process still running; that file says why it does not exit.
 *
 * STARTING AGAIN: THE `RestartBridge`
 * -----------------------------------
 * A snapshot restore is applied when the process starts, so the app has to end
 * and come back. Tauri's own restart runs the current executable again, which
 * here is the system's `app_process`: the app only closed. `relaunchApp`
 * (`src/lib/relaunch-app.ts`) calls `AgaricRestartBridge.restart()` instead.
 */
class MainActivity : TauriActivity() {
  companion object {
    /** Logcat tag for the inset plumbing: `adb logcat -s AgaricInsets`. */
    private const val TAG = "AgaricInsets"

    /** An intent action of ours is this and the name the web layer knows it by. */
    const val ACTION_PREFIX = "com.agaric.app.action."

    /** The preferences file of [ThemeBridge.keepGrounds], and its two keys. */
    private const val GROUNDS = "grounds"
    private const val LIGHT = "light"
    private const val DARK = "dark"
  }

  /**
   * The activity's content frame — resolved by [onWebViewCreate]'s inset
   * listener the first time insets are dispatched — and the paint target for
   * [ThemeBridge.applyBackground]. Null until the webview is attached; a
   * background push that arrives first is cached in [pendingBackgroundColor]
   * and applied as soon as this is set.
   */
  private var contentHost: ViewGroup? = null

  /** The webview, for [ShareBridge.showKeyboard]. */
  private var attachedWebView: WebView? = null

  /**
   * The last colour [paintStrip] received, applied to [contentHost] once the
   * webview's first inset dispatch has resolved it.
   */
  private var pendingBackgroundColor: Int? = null

  /**
   * Text another app shared that the web layer has not taken yet. Set on the
   * UI thread, taken on the WebView's JavaScript-interface thread.
   */
  private val pendingSharedText = AtomicReference<String?>(null)

  /** The name of the shortcut the web layer has not opened yet; threads as above. */
  private val pendingAction = AtomicReference<String?>(null)

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // On screen from the end of Android's start screen until there is a webview.
    window.setBackgroundDrawable(ColorDrawable(keptGround()))
    // An activity Android recreates is handed the intent that first started
    // it: without this check an old share or shortcut would open again.
    if (savedInstanceState == null) keepRequest(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    keepRequest(intent)
  }

  private fun keepRequest(intent: Intent?) {
    val action = intent?.action ?: return
    // Reopening the app from Recents redelivers the intent that started it.
    if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return
    when {
      action == Intent.ACTION_SEND -> keepText(intent, Intent.EXTRA_TEXT)
      action == Intent.ACTION_PROCESS_TEXT -> keepText(intent, Intent.EXTRA_PROCESS_TEXT)
      action.startsWith(ACTION_PREFIX) -> pendingAction.set(action.removePrefix(ACTION_PREFIX))
    }
  }

  /** `getStringExtra` would return null for styled text, which is no `String`. */
  private fun keepText(intent: Intent, extra: String) {
    intent.getCharSequenceExtra(extra)?.let { pendingSharedText.set(it.toString()) }
  }

  override fun onWebViewCreate(webView: WebView) {
    attachedWebView = webView
    // A webview is white until its page paints, over the window's own ground.
    val ground = keptGround()
    webView.setBackgroundColor(ground)
    paintStrip(ground, Color.luminance(ground) < 0.5f)
    // By default no font goes under 8 px before Android's text size multiplies it, so at the
    // largest one `PhoneNavBar` could not keep its names small enough for their cells.
    webView.settings.minimumFontSize = 1
    webView.settings.minimumLogicalFontSize = 1
    // Registered once per webview creation. `addJavascriptInterface` binds
    // `ThemeBridge` to THIS webview instance, so it survives every later
    // navigation — see the class doc's "WEB -> NATIVE call" note.
    webView.addJavascriptInterface(ThemeBridge(), "AgaricThemeBridge")
    webView.addJavascriptInterface(ShareBridge(), "AgaricShareBridge")
    webView.addJavascriptInterface(BackBridge(), "AgaricBackBridge")
    webView.addJavascriptInterface(RestartBridge(), "AgaricRestartBridge")

    // The listener is attached to the webview rather than to its parent
    // because `setContentView` has not run yet — at this point the webview has
    // no parent. Insets are only ever dispatched to an ATTACHED view, so by the
    // time this runs the parent lookup below is resolved.
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      // systemBars() covers the status and navigation bars; displayCutout() is
      // unioned in so a notch taller than the status bar still clears.
      val padded = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      val safe = insets.getInsets(padded)
      // The keyboard's inset already counts the navigation bar under it.
      val bottom = maxOf(safe.bottom, insets.getInsets(WindowInsetsCompat.Type.ime()).bottom)
      // There is deliberately NO `?: view` fallback here. Padding the WEBVIEW
      // insets the web content but leaves the webview itself occupying the bar
      // strip, so the status bar window keeps swallowing touches over the
      // header — precisely the half of #4301 that made the hamburger
      // untappable. That half-fix looks correct in a screenshot and is still
      // broken to a finger, so a missing parent must be loud, not papered over.
      //
      // It should be unreachable: insets are only dispatched to ATTACHED views,
      // and an attached view has a parent. We log rather than throw because
      // this runs in a user's app — a crash here would be a worse bug than the
      // one it reports. So: the error lands in `adb logcat`, and the un-inset
      // bounds that follow fail assertion 1 of scripts/android-e2e-safe-area.mjs
      // (`android-launch-smoke.yml` runs it nightly and at release).
      val host = view.parent as? ViewGroup
      if (host == null) {
        Log.e(
          TAG,
          "window insets dispatched to a webview with no ViewGroup parent " +
            "(parent=${view.parent}); refusing to pad the webview itself — " +
            "see #4301. The app will draw under the system bars.",
        )
        return@setOnApplyWindowInsetsListener insets
      }
      contentHost = host
      pendingBackgroundColor?.let { host.setBackgroundColor(it) }
      // `host` is the activity's content frame, and it is SHARED: anything else
      // added to it is inset by the same padding. That includes a
      // `WebChromeClient` fullscreen video surface — QR pairing has no native
      // camera view to worry about; it scans through the webview's own
      // `getUserMedia` (see `src/components/peers/QrScanner.tsx`), so that
      // preview is inset along WITH the webview, not as a sibling of it.
      // Correct for ordinary content, wrong for anything that wants the whole
      // display — so if a fullscreen video view ever looks letterboxed by
      // exactly the status/navigation bar heights, this is why, and the fix is
      // to inset the webview's own frame rather than the shared parent, not to
      // drop the padding.
      //
      // Padding triggers a re-layout, which re-dispatches these same insets, so
      // the equality check is what terminates the loop — not an optimisation.
      if (
        host.paddingLeft != safe.left ||
        host.paddingTop != safe.top ||
        host.paddingRight != safe.right ||
        host.paddingBottom != bottom
      ) {
        host.setPadding(safe.left, safe.top, safe.right, bottom)
      }
      // This listener replaces the webview's own `onApplyWindowInsets`. Forward
      // the rest to it, with the types the host padding already cleared zeroed:
      // the bars and cutout so the web content does not see them again as
      // `env(safe-area-inset-*)` (#5353), and the keyboard so Chromium does not
      // shrink `window.visualViewport` by it a second time (see the class doc).
      ViewCompat.onApplyWindowInsets(
        view,
        WindowInsetsCompat.Builder(insets)
          .setInsets(padded or WindowInsetsCompat.Type.ime(), Insets.NONE)
          .build(),
      )
    }
  }

  /** The ground this start opens on, in the phone's mode. */
  private fun keptGround(): Int {
    val mode = if (resources.configuration.isNightModeActive) DARK else LIGHT
    return getSharedPreferences(GROUNDS, MODE_PRIVATE).getInt(mode, getColor(R.color.page))
  }

  private fun paintStrip(color: Int, isDark: Boolean) {
    pendingBackgroundColor = color
    contentHost?.setBackgroundColor(color)
    // Mirrors the colour into bar-icon contrast: `enableEdgeToEdge()`
    // tints icons from the OS `uiMode` alone, which is exactly wrong once
    // the strip itself stops following the OS — a dark strip must not
    // get dark icons just because the OS happens to be in light mode.
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.isAppearanceLightStatusBars = !isDark
    controller.isAppearanceLightNavigationBars = !isDark
  }

  /**
   * JS-callable bridge letting the web layer push its resolved theme
   * background colour to native (#4433) — see the class doc's "KEEPING THE
   * STRIP ON-THEME" section. Bound to the webview in [onWebViewCreate].
   */
  private inner class ThemeBridge {
    /**
     * `r`/`g`/`b` are 0-255 channels of the app's currently-resolved
     * `--background` colour (see `src/lib/platform/android-theme-bridge.ts`
     * for how the web layer derives them); `isDark` mirrors `useTheme.ts`'s
     * `isDark`.
     *
     * `@JavascriptInterface` methods run on a WebView background thread —
     * NEVER the UI thread — so every touch of a `View` or the `Window` below
     * is marshalled via [runOnUiThread].
     */
    @JavascriptInterface
    fun applyBackground(r: Int, g: Int, b: Int, isDark: Boolean) {
      val color = Color.rgb(r.coerceIn(0, 255), g.coerceIn(0, 255), b.coerceIn(0, 255))
      runOnUiThread { paintStrip(color, isDark) }
    }

    /** Keeps the colours, as Android's `Color` ints, that the next start opens on. */
    @JavascriptInterface
    fun keepGrounds(light: Int, dark: Int) {
      getSharedPreferences(GROUNDS, MODE_PRIVATE).edit()
        .putInt(LIGHT, light)
        .putInt(DARK, dark)
        .apply()
    }
  }

  /**
   * JS-callable bridge handing the web layer what another app or a shortcut
   * asked for — see the class doc's "WHAT ANOTHER APP OR A SHORTCUT ASKS FOR"
   * section. Bound to the webview in [onWebViewCreate].
   */
  private inner class ShareBridge {
    /** The shared text, or null; taking it clears it, so a share opens Quick Capture once. */
    @JavascriptInterface
    fun takePendingText(): String? = pendingSharedText.getAndSet(null)

    /** The shortcut's name, or null; taking it clears it, so it opens its view once. */
    @JavascriptInterface
    fun takePendingAction(): String? = pendingAction.getAndSet(null)

    /** Sets the shortcuts behind the app's icon, in this order, or renames them. */
    @JavascriptInterface
    fun setShortcutLabels(capture: String, today: String, search: String) {
      getSystemService(ShortcutManager::class.java).dynamicShortcuts = listOf(
        shortcut("capture", capture, R.drawable.ic_shortcut_capture),
        shortcut("today", today, R.drawable.ic_shortcut_today),
        shortcut("search", search, R.drawable.ic_shortcut_search),
      )
    }

    /**
     * Opens the on-screen keyboard for the field that has the page's focus.
     * Chromium does so by itself only once the page has been touched, and a
     * shortcut that starts the app opens a field before that; the webview has
     * not got the window's focus by then either.
     */
    @JavascriptInterface
    fun showKeyboard() {
      runOnUiThread {
        val webView = attachedWebView ?: return@runOnUiThread
        webView.requestFocus()
        WindowCompat.getInsetsController(window, webView).show(WindowInsetsCompat.Type.ime())
      }
    }

    /**
     * The clipboard's text, null where it holds none. A clip with HTML carries its text
     * without naming the `text/plain` type, for which the clipboard plugin refuses it.
     */
    @JavascriptInterface
    fun readClipboard(): String? =
      getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text?.toString()

    /** The HTML beside that text, null where it was copied without. */
    @JavascriptInterface
    fun readClipboardHtml(): String? =
      getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.htmlText

    /** Offers [text] to the other apps; a mail takes [title] as its subject. */
    @JavascriptInterface
    fun shareText(title: String, text: String) {
      val send = Intent(Intent.ACTION_SEND)
        .setType("text/plain")
        .putExtra(Intent.EXTRA_SUBJECT, title)
        .putExtra(Intent.EXTRA_TEXT, text)
      runOnUiThread { startActivity(Intent.createChooser(send, null)) }
    }

    private fun shortcut(name: String, label: String, icon: Int) =
      ShortcutInfo.Builder(this@MainActivity, name)
        .setShortLabel(label)
        .setIcon(Icon.createWithResource(this@MainActivity, icon))
        .setIntent(
          Intent(ACTION_PREFIX + name).setClass(this@MainActivity, MainActivity::class.java),
        )
        .build()
  }

  /**
   * JS-callable bridge for Back at the root of the web layer's back chain —
   * see the class doc's "BACK AT THE ROOT" section. Bound to the webview in
   * [onWebViewCreate].
   */
  private inner class BackBridge {
    /** Called on the WebView's JavaScript-interface thread, hence [runOnUiThread]. */
    @JavascriptInterface
    fun moveTaskToBack() {
      runOnUiThread { this@MainActivity.moveTaskToBack(true) }
    }
  }

  /**
   * JS-callable bridge that ends the process and has Android start the app in a
   * new one — see the class doc's "STARTING AGAIN" section. Bound to the webview
   * in [onWebViewCreate].
   */
  private inner class RestartBridge {
    @JavascriptInterface
    fun restart() {
      // Both on the UI thread: this process cannot take the new activity before it ends.
      runOnUiThread {
        startActivity(Intent.makeRestartActivityTask(componentName))
        Process.killProcess(Process.myPid())
      }
    }
  }
}
