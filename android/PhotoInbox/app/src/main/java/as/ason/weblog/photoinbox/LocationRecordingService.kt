package com.asonas.weblog.photoinbox

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import com.google.android.gms.location.ActivityRecognition
import com.google.android.gms.location.ActivityTransition
import com.google.android.gms.location.ActivityTransitionRequest
import com.google.android.gms.location.DetectedActivity
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationAvailability
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import java.time.Instant

/**
 * 記録中に常駐する位置用のフォアグラウンドサービス。
 * 滞在中は低消費電力の測位と滞在点のジオフェンスで監視し、移動を検知したら高精度の測位で軌跡を取る
 */
class LocationRecordingService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var store: LocationLogStore
    private var mode: TrackingMode? = null
    private var motion = "unknown"
    private var movingByMotion: Boolean? = null
    private val recent = ArrayDeque<TrackingDecision.Fix>()
    private var anchor: TrackingDecision.Fix? = null
    private var started = false
    private var movingSince: Instant = Instant.EPOCH
    private var deviceLocationOff = false

    private val fused by lazy { LocationServices.getFusedLocationProviderClient(this) }
    private val callback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            result.locations.forEach { received(it) }
        }

        override fun onLocationAvailability(availability: LocationAvailability) {
            // 屋内などで一時的に測れない時は記録しない。端末の位置情報がオフの間も登録は残し、オンに戻れば測位が再開する
            val off = !availability.isLocationAvailable && !LocationManagerCompat.isLocationEnabled(getSystemService(LocationManager::class.java))
            if (off == deviceLocationOff) return
            deviceLocationOff = off
            val context = this@LocationRecordingService
            if (off) LocationRecording.writeEvent(context, "recorder_error", "location_request: device location off", mode, motion)
            else {
                LocationRecording.writeEvent(context, "location_restored", null, mode, motion)
                // 位置情報がオフの間にジオフェンスは無効になる。監視中なら登録し直す
                if (mode == TrackingMode.MONITORING) addStayGeofence()
            }
        }
    }
    private val powerReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            LocationRecording.writeEvent(context, "low_power_changed", if (LocationRecording.isPowerSave(context)) "on" else "off", mode, motion)
        }
    }
    private val stationaryCheck = object : Runnable {
        override fun run() {
            checkStationary()
            handler.postDelayed(this, 60_000)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        store = LocationLogStore.shared(this)
        LocationRecording.ensureChannel(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!LocationRecording.isRecording(this)) {
            stopSelf()
            return START_NOT_STICKY
        }
        // 権限を取り消された後に startForeground を呼ぶと例外になる
        if (!LocationRecording.hasForegroundLocation(this)) {
            LocationRecording.writeEvent(this, "authorization_changed", LocationRecording.permissionSummary(this))
            notifyResumeNeeded(this)
            stopSelf()
            return START_NOT_STICKY
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        running = true
        val reason = intent?.getStringExtra(EXTRA_REASON) ?: REASON_RESTARTED
        if (!started) {
            started = true
            if (reason != REASON_USER) LocationRecording.writeEvent(this, "app_launched", reason)
            ContextCompat.registerReceiver(this, powerReceiver, IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED)
            requestActivityTransitions()
            // 起動直後は居場所が分からないので、まず移動中として測位する
            setMode(TrackingMode.MOVING, "start")
        }
        when (intent?.action) {
            ACTION_ACTIVITY -> {
                motion = intent.getStringExtra(EXTRA_MOTION) ?: motion
                movingByMotion = motion != "stationary" && motion != "unknown"
                if (movingByMotion == true && mode == TrackingMode.MONITORING) setMode(TrackingMode.MOVING, "motion_$motion")
                if (movingByMotion == false) checkStationary()
            }
            ACTION_GEOFENCE_EXIT -> if (mode == TrackingMode.MONITORING) setMode(TrackingMode.MOVING, "geofence_exit")
        }
        return START_STICKY
    }

    @SuppressLint("MissingPermission") // hasActivityRecognition で確かめてから呼ぶ
    override fun onDestroy() {
        handler.removeCallbacks(stationaryCheck)
        fused.removeLocationUpdates(callback)
        if (started) {
            unregisterReceiver(powerReceiver)
            if (LocationRecording.hasActivityRecognition(this)) {
                ActivityRecognition.getClient(this).removeActivityTransitionUpdates(eventIntent(this, ACTION_ACTIVITY))
            }
            LocationServices.getGeofencingClient(this).removeGeofences(listOf(GEOFENCE_ID))
        }
        running = false
        super.onDestroy()
    }

    private fun notification(): Notification {
        val open = PendingIntent.getActivity(this, 0, MainActivity.openRecordIntent(this), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return NotificationCompat.Builder(this, LocationRecording.CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle("位置を記録しています")
            .setContentText("アプリの「記録」から停止できます")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
    }

    @SuppressLint("MissingPermission") // hasForegroundLocation で確かめてから呼ぶ
    private fun setMode(next: TrackingMode, reason: String) {
        if (!LocationRecording.hasForegroundLocation(this)) return
        val changed = mode != next
        mode = next
        fused.removeLocationUpdates(callback)
        when (next) {
            TrackingMode.MOVING -> {
                if (changed || reason == "start") movingSince = Instant.now()
                anchor = null
                LocationServices.getGeofencingClient(this).removeGeofences(listOf(GEOFENCE_ID))
                val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 10_000)
                    .setMinUpdateDistanceMeters(20f)
                    .build()
                requestUpdates(request)
                handler.removeCallbacks(stationaryCheck)
                handler.postDelayed(stationaryCheck, 60_000)
            }
            TrackingMode.MONITORING -> {
                handler.removeCallbacks(stationaryCheck)
                anchor = recent.lastOrNull()
                val request = LocationRequest.Builder(Priority.PRIORITY_BALANCED_POWER_ACCURACY, 5 * 60_000)
                    .setMinUpdateDistanceMeters(50f)
                    .build()
                requestUpdates(request)
                addStayGeofence()
            }
        }
        if (changed) LocationRecording.writeEvent(this, "tracking_mode_changed", reason, next, motion)
    }

    @SuppressLint("MissingPermission") // 呼び出し元の setMode が hasForegroundLocation で確かめる
    private fun requestUpdates(request: LocationRequest) {
        fused.requestLocationUpdates(request, callback, Looper.getMainLooper())
            .addOnFailureListener {
                LocationRecording.writeEvent(this, "recorder_error", "location_request: ${it.message}", mode, motion)
                notifyResumeNeeded(this)
                stopSelf()
            }
    }

    @SuppressLint("MissingPermission") // hasBackgroundLocation で確かめてから呼ぶ
    private fun addStayGeofence() {
        val center = anchor ?: return
        // ジオフェンスには常に許可と正確な位置の両方が要る
        if (!LocationRecording.hasBackgroundLocation(this) || !LocationRecording.hasFineLocation(this)) return
        val geofence = Geofence.Builder()
            .setRequestId(GEOFENCE_ID)
            .setCircularRegion(center.coordinate.latitude, center.coordinate.longitude, 150f)
            .setExpirationDuration(Geofence.NEVER_EXPIRE)
            .setTransitionTypes(Geofence.GEOFENCE_TRANSITION_EXIT)
            .build()
        val request = GeofencingRequest.Builder().setInitialTrigger(0).addGeofence(geofence).build()
        LocationServices.getGeofencingClient(this).addGeofences(request, eventIntent(this, ACTION_GEOFENCE_EXIT))
            .addOnFailureListener { LocationRecording.writeEvent(this, "recorder_error", "geofence: ${it.message}", mode, motion) }
    }

    @SuppressLint("MissingPermission") // hasActivityRecognition で確かめてから呼ぶ
    private fun requestActivityTransitions() {
        if (!LocationRecording.hasActivityRecognition(this)) return
        val types = listOf(
            DetectedActivity.STILL, DetectedActivity.WALKING, DetectedActivity.RUNNING,
            DetectedActivity.ON_BICYCLE, DetectedActivity.IN_VEHICLE,
        )
        val transitions = types.map {
            ActivityTransition.Builder().setActivityType(it).setActivityTransition(ActivityTransition.ACTIVITY_TRANSITION_ENTER).build()
        }
        ActivityRecognition.getClient(this).requestActivityTransitionUpdates(ActivityTransitionRequest(transitions), eventIntent(this, ACTION_ACTIVITY))
            .addOnFailureListener { LocationRecording.writeEvent(this, "recorder_error", "activity: ${it.message}", mode, motion) }
    }

    private fun checkStationary() {
        if (mode != TrackingMode.MOVING) return
        if (TrackingDecision.shouldEnterMonitoring(recent.toList(), Instant.now(), movingByMotion, movingSince)) {
            setMode(TrackingMode.MONITORING, "stationary")
        }
    }

    private fun received(location: Location) {
        val at = Instant.ofEpochMilli(location.time)
        if (!LocationRecording.isRecording(this) || at < LocationRecording.recordingSince(this)) return
        val fix = TrackingDecision.Fix(Coordinate(location.latitude, location.longitude), at, location.accuracy.toDouble())
        recent.addLast(fix)
        while (recent.isNotEmpty() && java.time.Duration.between(recent.first().time, at) > java.time.Duration.ofMinutes(15)) recent.removeFirst()
        val observation = LocationRecording.observation(this, ObservationKind.LOCATION, at, mode, motion).copy(
            latitude = location.latitude,
            longitude = location.longitude,
            horizontalAccuracyM = if (location.hasAccuracy()) location.accuracy.toDouble() else null,
            altitudeM = if (location.hasAltitude()) location.altitude else null,
            speedMps = if (location.hasSpeed()) location.speed.toDouble() else null,
            courseDeg = if (location.hasBearing()) location.bearing.toDouble() else null,
            source = "fused",
        )
        if (!store.append(observation)) Log.w("LocationRecording", "Keeping an observation in memory after a failed append")
        if (mode == TrackingMode.MONITORING && TrackingDecision.shouldResumeMoving(anchor, fix)) {
            setMode(TrackingMode.MOVING, "location")
        } else {
            checkStationary()
        }
    }

    companion object {
        const val NOTIFICATION_ID = 7_301
        private const val RESUME_NOTIFICATION_ID = 7_302
        const val EXTRA_REASON = "reason"
        const val EXTRA_MOTION = "motion"
        const val REASON_USER = "user"
        const val REASON_RESTARTED = "restarted"
        const val ACTION_ACTIVITY = "com.asonas.weblog.photoinbox.LOCATION_ACTIVITY"
        const val ACTION_GEOFENCE_EXIT = "com.asonas.weblog.photoinbox.LOCATION_GEOFENCE_EXIT"
        private const val GEOFENCE_ID = "stay"

        fun start(context: Context, reason: String) {
            ContextCompat.startForegroundService(context, Intent(context, LocationRecordingService::class.java).putExtra(EXTRA_REASON, reason))
        }

        /** Play services が結果を extras に書き込むので、API 31 以降は FLAG_MUTABLE が要る */
        fun eventIntent(context: Context, action: String): PendingIntent {
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
            val intent = Intent(context, LocationEventReceiver::class.java).setAction(action)
            return PendingIntent.getBroadcast(context, action.hashCode(), intent, flags)
        }

        /** 記録サービスが動いているか。同じプロセスの receiver と画面が参照する */
        @Volatile var running = false
            private set

        fun notifyResumeNeeded(context: Context) {
            if (!LocationRecording.hasNotifications(context)) return
            LocationRecording.ensureStoppedChannel(context)
            val open = PendingIntent.getActivity(context, 0, MainActivity.openRecordIntent(context), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val notification = NotificationCompat.Builder(context, LocationRecording.STOPPED_CHANNEL)
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setContentTitle("位置の記録が止まっています")
                .setContentText("位置情報の設定と許可を確認し、アプリの「記録」から再開してください")
                .setContentIntent(open)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .build()
            context.getSystemService(NotificationManager::class.java)?.notify(RESUME_NOTIFICATION_ID, notification)
        }
    }
}
