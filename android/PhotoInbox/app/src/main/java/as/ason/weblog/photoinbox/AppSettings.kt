package com.asonas.weblog.photoinbox

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import kotlin.math.roundToInt

/** 許可を求める案内から、このアプリのシステム設定を開く */
fun Activity.openAppSettings() {
    startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
}

/** dp を px にする。コードで組む画面の余白は、画面の密度に合わせる */
fun android.view.View.dp(value: Int): Int = (value * resources.displayMetrics.density).roundToInt()
