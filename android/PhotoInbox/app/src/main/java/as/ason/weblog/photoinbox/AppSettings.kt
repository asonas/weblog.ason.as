package com.asonas.weblog.photoinbox

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.Settings

/** 許可を求める案内から、このアプリのシステム設定を開く */
fun Activity.openAppSettings() {
    startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
}
