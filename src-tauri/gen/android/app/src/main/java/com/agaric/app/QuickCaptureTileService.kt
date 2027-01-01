package com.agaric.app

import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.service.quicksettings.TileService

/**
 * The *Quick capture* tile in Android's quick settings (#7613). It starts
 * [MainActivity] the way the *New note* shortcut does; a locked phone asks to
 * be unlocked first.
 */
class QuickCaptureTileService : TileService() {
  override fun onClick() {
    val intent = Intent(MainActivity.ACTION_PREFIX + "capture")
      .setClass(this, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    // From Android 14 the plain intent throws; before it there is only that one.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      // It asks for the unlock itself. Inside `unlockAndRun` it asks a second time, while the
      // lock screen is already leaving, and the start is lost.
      startActivityAndCollapse(
        PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE),
      )
    } else {
      unlockAndRun {
        @Suppress("DEPRECATION", "StartActivityAndCollapseDeprecated")
        startActivityAndCollapse(intent)
      }
    }
  }
}
