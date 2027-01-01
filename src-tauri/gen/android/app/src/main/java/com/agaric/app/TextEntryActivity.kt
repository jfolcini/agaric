package com.agaric.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/**
 * Takes text another app shares or has selected, hands it to [MainActivity] and
 * ends (#8267). Chrome and every text field start the entry in the selection
 * menu for a result, and a share can come that way too. Android then opens the
 * activity in the other app's task, `singleTask` or not: a second, blank
 * [MainActivity] beside the running one. This one may open there.
 */
class TextEntryActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    startActivity(
      Intent(intent)
        .setClass(this, MainActivity::class.java)
        .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    )
    finish()
  }
}
