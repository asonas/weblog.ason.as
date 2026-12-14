package com.asonas.weblog.photoinbox

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import androidx.core.content.ContextCompat
import java.time.Instant
import java.time.ZoneId
import java.util.UUID

/** 記録のオン・オフと端末 ID を保持し、サービスの起動と event の書き込みをまとめる */
object LocationRecording {
    private const val PREFERENCES = "location-recording"
    private const val RECORDING = "recording"
    private const val DEVICE_ID = "device-id"
    private const val RECORDING_SINCE = "recording-since"
    const val CHANNEL = "location-recording"
    /** 記録が止まった知らせ用。常駐の通知より目立つよう、音の鳴る重要度にする */
    const val STOPPED_CHANNEL = "location-recording-stopped"

    private fun preferences(context: Context) = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

    fun isRecording(context: Context) = preferences(context).getBoolean(RECORDING, false)

    /** 記録を始めた時刻。それより前に取得した位置は保存しない */
    fun recordingSince(context: Context): Instant = Instant.ofEpochMilli(preferences(context).getLong(RECORDING_SINCE, 0))

    fun deviceId(context: Context): String = synchronized(this) {
        val preferences = preferences(context)
        preferences.getString(DEVICE_ID, null) ?: UUID.randomUUID().toString().also {
            preferences.edit().putString(DEVICE_ID, it).commit()
        }
    }

    fun start(context: Context) {
        if (isRecording(context)) {
            // 再起動の後に再開できなかった記録を、前面から再開する
            if (!LocationRecordingService.running) LocationRecordingService.start(context, "app_opened")
            return
        }
        preferences(context).edit().putBoolean(RECORDING, true).putLong(RECORDING_SINCE, System.currentTimeMillis()).commit()
        writeEvent(context, "recording_started", permissionSummary(context))
        LocationRecordingService.start(context, LocationRecordingService.REASON_USER)
    }

    fun stop(context: Context) {
        if (!isRecording(context)) return
        writeEvent(context, "recording_stopped", null)
        preferences(context).edit().putBoolean(RECORDING, false).commit()
        context.stopService(Intent(context, LocationRecordingService::class.java))
    }

    fun observation(context: Context, kind: ObservationKind, at: Instant, mode: TrackingMode?, motion: String?) =
        LocationObservation.create(deviceId(context), kind, at, ZoneId.systemDefault(), isPowerSave(context)).copy(
            trackingMode = mode,
            motion = motion,
            batteryLevel = batteryLevel(context),
            receivedAt = Instant.now().truncatedTo(java.time.temporal.ChronoUnit.MILLIS),
        )

    fun writeEvent(context: Context, name: String, detail: String?, mode: TrackingMode? = null, motion: String? = null) {
        LocationLogStore.shared(context).append(
            observation(context, ObservationKind.EVENT, Instant.now(), mode, motion).copy(event = name, detail = detail),
        )
    }

    fun isPowerSave(context: Context) = context.getSystemService(PowerManager::class.java)?.isPowerSaveMode == true

    private fun batteryLevel(context: Context): Double? {
        val level = context.getSystemService(BatteryManager::class.java)?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: return null
        return if (level in 0..100) level / 100.0 else null
    }

    fun ensureChannel(context: Context) {
        context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(
            NotificationChannel(CHANNEL, "位置の記録", NotificationManager.IMPORTANCE_LOW),
        )
    }

    fun ensureStoppedChannel(context: Context) {
        context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(
            NotificationChannel(STOPPED_CHANNEL, "位置の記録の停止", NotificationManager.IMPORTANCE_DEFAULT),
        )
    }

    private fun granted(context: Context, permission: String) =
        ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

    fun hasForegroundLocation(context: Context) =
        granted(context, Manifest.permission.ACCESS_FINE_LOCATION) || granted(context, Manifest.permission.ACCESS_COARSE_LOCATION)

    fun hasFineLocation(context: Context) = granted(context, Manifest.permission.ACCESS_FINE_LOCATION)

    /** API 28 以前は前景の位置権限にバックグラウンドの利用も含まれる */
    fun hasBackgroundLocation(context: Context) = hasForegroundLocation(context) &&
        (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || granted(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION))

    /** API 28 以前の Activity Recognition はインストール時に付与される */
    fun hasActivityRecognition(context: Context) =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || granted(context, Manifest.permission.ACTIVITY_RECOGNITION)

    fun hasNotifications(context: Context) =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || granted(context, Manifest.permission.POST_NOTIFICATIONS)

    /**
     * 記録タブに出す、許可についての警告。位置情報を断られた直後は、記録を始める前でも出す。
     * 記録中の取り消しや、「常に許可」が無い場合も含む
     */
    fun permissionWarnings(context: Context, recording: Boolean, locationDenied: Boolean): List<String> = buildList {
        if (!hasForegroundLocation(context)) {
            if (recording || locationDenied) add("位置情報が許可されていません。写真とメモはそのまま使えます。")
        } else if (recording && !hasBackgroundLocation(context)) {
            add("位置情報が「アプリの使用中のみ」です。再起動の後に自動で再開できません。設定で「常に許可」を選んでください。")
        }
        if (recording && !hasActivityRecognition(context)) add("身体活動の許可が無いため、移動と滞在の切り替えが遅れます。")
        if (recording && !hasNotifications(context)) add("通知が許可されていないため、記録が止まっても通知で気づけません。")
    }

    fun permissionSummary(context: Context) = buildList {
        add(if (hasBackgroundLocation(context)) "location=always" else if (hasForegroundLocation(context)) "location=while_in_use" else "location=denied")
        add(if (hasActivityRecognition(context)) "activity=granted" else "activity=denied")
        add(if (hasNotifications(context)) "notifications=granted" else "notifications=denied")
    }.joinToString(",")
}
