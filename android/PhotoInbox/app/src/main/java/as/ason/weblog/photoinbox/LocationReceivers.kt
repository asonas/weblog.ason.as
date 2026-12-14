package com.asonas.weblog.photoinbox

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.google.android.gms.location.ActivityTransitionResult
import com.google.android.gms.location.DetectedActivity
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingEvent

/** Activity Recognition とジオフェンスの結果を記録サービスへ渡す */
class LocationEventReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!LocationRecording.isRecording(context)) return
        when (intent.action) {
            LocationRecordingService.ACTION_ACTIVITY -> {
                val result = ActivityTransitionResult.extractResult(intent) ?: return
                val latest = result.transitionEvents.maxByOrNull { it.elapsedRealTimeNanos } ?: return
                forward(context, intent.action, motionName(latest.activityType))
            }
            LocationRecordingService.ACTION_GEOFENCE_EXIT -> {
                val event = GeofencingEvent.fromIntent(intent) ?: return
                if (event.hasError() || event.geofenceTransition != Geofence.GEOFENCE_TRANSITION_EXIT) return
                forward(context, intent.action, null)
            }
        }
    }

    internal fun forward(context: Context, action: String?, motion: String?) {
        val service = Intent(context, LocationRecordingService::class.java)
            .setAction(action)
            .putExtra(LocationRecordingService.EXTRA_REASON, action)
        motion?.let { service.putExtra(LocationRecordingService.EXTRA_MOTION, it) }
        // 止まっているサービスをバックグラウンドから位置用に起動し直すには、常に許可が要る
        if (!LocationRecordingService.running && !LocationRecording.hasBackgroundLocation(context)) {
            // 黙って捨てると、記録が抜けた理由が後で分からない。起動時の分岐と同じ event を残す
            LocationRecording.writeEvent(context, "resume_blocked", "$action,${LocationRecording.permissionSummary(context)}")
            return
        }
        androidx.core.content.ContextCompat.startForegroundService(context, service)
    }

    private fun motionName(type: Int) = when (type) {
        DetectedActivity.STILL -> "stationary"
        DetectedActivity.WALKING -> "walking"
        DetectedActivity.RUNNING -> "running"
        DetectedActivity.ON_BICYCLE -> "cycling"
        DetectedActivity.IN_VEHICLE -> "automotive"
        else -> "unknown"
    }
}

/** 端末の再起動とアプリの更新の後に、記録中だった記録を再開する */
class LocationBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val reason = when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED -> "boot_completed"
            Intent.ACTION_MY_PACKAGE_REPLACED -> "package_replaced"
            else -> return
        }
        if (!LocationRecording.isRecording(context)) return
        // バックグラウンドから位置用のフォアグラウンドサービスを起動するには、常に許可が要る
        if (LocationRecording.hasBackgroundLocation(context)) {
            LocationRecordingService.start(context, reason)
        } else {
            LocationRecording.writeEvent(context, "resume_blocked", "$reason,${LocationRecording.permissionSummary(context)}")
            LocationRecordingService.notifyResumeNeeded(context)
        }
    }
}
