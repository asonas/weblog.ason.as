package com.asonas.weblog.photoinbox

import android.Manifest
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import java.io.File
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.PropertyFactory
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.LineString
import org.maplibre.geojson.Point

/** 「記録」タブ。記録のオン・オフ、選んだ日の地図と時系列を表示する */
class RecordPanel(private val activity: ComponentActivity) : LinearLayout(activity) {
    private val store = LocationLogStore.shared(activity)
    private val toggle = Button(activity)
    private val shareButton = Button(activity).apply { text = "書き出す" }
    private val endButton = Button(activity).apply { text = "記録を停止" }
    private val deleteButton = Button(activity).apply { text = "削除" }
    private val status = TextView(activity).apply { setTextColor(Color.WHITE) }
    private val permissionButton = Button(activity).apply { text = "設定を開く"; visibility = View.GONE; setOnClickListener { activity.openAppSettings() } }
    private val dateLabel = TextView(activity).apply { setTextColor(Color.WHITE); gravity = Gravity.CENTER; textSize = 16f }
    private val nextDay = Button(activity).apply { text = "次の日" }
    private val mapContainer = FrameLayout(activity)
    private val rows = LinearLayout(activity).apply { orientation = VERTICAL }
    private val scroll = ScrollView(activity)
    // 一覧に今描いている内容。同じなら作り直さず、スクロールの位置を保つ
    private var renderedSegments: List<TimelineSegment>? = null
    private var renderedSelected: String? = null
    private var renderedDay: LocalDate? = null
    private var day = LocalDate.now()
    private var segments: List<TimelineSegment> = emptyList()
    private var selected: String? = null
    private var mapView: MapView? = null
    private var map: MapLibreMap? = null
    private var style: Style? = null
    private val asked = mutableSetOf<String>()
    private var locationDenied = false

    private val foregroundPermission = activity.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        locationDenied = !LocationRecording.hasForegroundLocation(activity)
        if (locationDenied) render() else requestBackground()
    }
    private val nextPermission = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) { continueStart() }

    init {
        orientation = VERTICAL
        setPadding(dp(16), dp(12), dp(16), dp(12))
        // 4つのボタンを1行に並べると、狭い画面で文字が折り返す。操作と書き出しの2行に分ける
        val operations = LinearLayout(activity)
        operations.addView(toggle, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
        operations.addView(endButton)
        addView(operations)
        val exports = LinearLayout(activity)
        exports.addView(shareButton, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
        exports.addView(deleteButton, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
        addView(exports)
        addView(status)
        addView(permissionButton)
        val dates = LinearLayout(activity).apply { gravity = Gravity.CENTER_VERTICAL }
        dates.addView(Button(activity).apply { text = "前の日"; setOnClickListener { changeDay(-1) } })
        dates.addView(dateLabel, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
        dates.addView(nextDay.apply { setOnClickListener { changeDay(1) } })
        addView(dates)
        addView(mapContainer, LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f))
        addView(scroll.apply { addView(rows) }, LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f))
        toggle.setOnClickListener { if (LocationRecording.isRecording(activity) && LocationRecordingService.running) stop() else startRecording() }
        shareButton.setOnClickListener { share() }
        endButton.setOnClickListener { stop() }
        deleteButton.setOnClickListener {
            AlertDialog.Builder(activity).setMessage("この日の記録を削除しますか？\n元に戻せません。この端末内のみの記録です。").setNegativeButton("キャンセル", null)
                .setPositiveButton("削除") { _, _ ->
                    store.delete(dayKey())
                    File(activity.cacheDir, SHARE_DIRECTORY).listFiles()?.filter { it.name.startsWith(dayKey()) }?.forEach { it.delete() }
                }.show()
        }
        activity.lifecycleScope.launch {
            activity.repeatOnLifecycle(Lifecycle.State.STARTED) {
                launch { store.revision.collect { reload() } }
                // 記録が更新されなくても、現在時刻までの「記録なし」を更新する
                launch { while (true) { delay(60_000); reload() } }
            }
        }
        activity.lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) { mapView?.onStart() }
            override fun onResume(owner: LifecycleOwner) {
                mapView?.onResume()
                // 再起動の後に常に許可が無く再開できなかった記録は、前面に来た時に再開する
                if (LocationRecording.isRecording(activity) && !LocationRecordingService.running && LocationRecording.hasForegroundLocation(activity)) {
                    LocationRecordingService.start(activity, "app_opened")
                } else if (LocationRecording.isRecording(activity) && !LocationRecordingService.running) {
                    LocationRecording.writeEvent(activity, "authorization_changed", LocationRecording.permissionSummary(activity))
                }
                reload()
            }
            override fun onPause(owner: LifecycleOwner) { mapView?.onPause() }
            override fun onStop(owner: LifecycleOwner) { mapView?.onStop() }
            override fun onDestroy(owner: LifecycleOwner) { mapView?.onDestroy() }
        })
    }

    /** タブを開いた時に呼ぶ。地図は表示する時まで作らない */
    fun onShown() {
        reload()
        if (mapView != null) return
        MapLibre.getInstance(activity)
        val view = MapView(activity)
        mapView = view
        mapContainer.addView(view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        view.onCreate(null)
        if (activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) view.onStart()
        if (activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) view.onResume()
        view.getMapAsync { loaded ->
            map = loaded
            loaded.setStyle(Style.Builder().fromUri(MAP_STYLE)) { ready ->
                ready.addSource(GeoJsonSource(SOURCE_ALL))
                ready.addSource(GeoJsonSource(SOURCE_SELECTED))
                ready.addLayer(LineLayer("moves", SOURCE_ALL).withProperties(PropertyFactory.lineColor("#1565C0"), PropertyFactory.lineWidth(4f)))
                ready.addLayer(CircleLayer("stays", SOURCE_ALL).withProperties(PropertyFactory.circleColor("#1565C0"), PropertyFactory.circleRadius(6f), PropertyFactory.circleStrokeColor("#FFFFFF"), PropertyFactory.circleStrokeWidth(2f)))
                ready.addLayer(LineLayer("selected-move", SOURCE_SELECTED).withProperties(PropertyFactory.lineColor("#EF6C00"), PropertyFactory.lineWidth(6f)))
                ready.addLayer(CircleLayer("selected-stay", SOURCE_SELECTED).withProperties(PropertyFactory.circleColor("#EF6C00"), PropertyFactory.circleRadius(8f), PropertyFactory.circleStrokeColor("#FFFFFF"), PropertyFactory.circleStrokeWidth(2f)))
                style = ready
                drawMap(fit = true)
            }
        }
    }

    private fun dayKey() = day.toString()

    /** 画面を作り直す時に、見ている日を引き継ぐための値 */
    val shownDay: String get() = dayKey()

    fun showDay(value: String) {
        val restored = runCatching { LocalDate.parse(value) }.getOrNull() ?: return
        if (restored <= LocalDate.now()) day = restored
    }

    private fun changeDay(offset: Long) {
        day = day.plusDays(offset)
        selected = null
        reload()
        drawMap(fit = true)
    }

    private fun reload() {
        // 写真・メモを開いている間は日別ログを読み直さない
        if (visibility != View.VISIBLE) return
        val zone = ZoneId.systemDefault()
        val today = LocalDate.now(zone)
        val until = if (day == today) Instant.now() else day.plusDays(1).atStartOfDay(zone).toInstant()
        val earlier = store.observationsBefore(dayKey())
        val previous = segments
        segments = LocationTimeline.segments(store.observations(dayKey()), earlier, day.atStartOfDay(zone).toInstant(), until)
        if (segments.none { it.id == selected }) selected = null
        render()
        if (segments != previous) drawMap(fit = false)
    }

    private fun render() {
        val recording = LocationRecording.isRecording(activity)
        toggle.text = when {
            !recording -> "記録を開始"
            LocationRecordingService.running -> "記録を停止"
            else -> "記録を再開"
        }
        endButton.visibility = if (recording && !LocationRecordingService.running) View.VISIBLE else View.GONE
        val today = LocalDate.now()
        dateLabel.text = day.format(DateTimeFormatter.ofPattern("M月d日（E）", Locale.JAPAN))
        nextDay.isEnabled = day < today
        val hasFile = store.file(dayKey()).exists()
        shareButton.isEnabled = hasFile
        deleteButton.isEnabled = hasFile
        val last = listOf(today, today.minusDays(1)).firstNotNullOfOrNull { date -> store.observations(date.toString()).lastOrNull { it.kind == ObservationKind.LOCATION } }
        val warnings = LocationRecording.permissionWarnings(activity, recording, locationDenied)
        status.text = buildList {
            add(last?.let { "最終観測: ${TIME.format(it.recordedAt.atZone(ZoneId.systemDefault()))}" } ?: "最終観測: 昨日から今日はまだありません")
            if (store.hasPending()) add("記録を端末に書き込めません。書き込めるまでメモリに保持していますが、アプリが終了すると失われます。空き容量を確認してください。")
            addAll(warnings)
            if (LocationRecording.isPowerSave(activity)) add("省電力モードです。記録の頻度が下がることがあります。")
        }.joinToString("\n")
        permissionButton.visibility = if (warnings.isEmpty()) View.GONE else View.VISIBLE
        if (renderedSegments != segments || renderedSelected != selected || renderedDay != day) renderRows()
    }

    private fun renderRows() {
        val keep = if (renderedDay == day) scroll.scrollY else 0
        renderedSegments = segments
        renderedSelected = selected
        renderedDay = day
        rows.removeAllViews()
        if (segments.isEmpty()) rows.addView(TextView(activity).apply { text = "この日の記録はありません"; setTextColor(Color.WHITE) })
        for (segment in segments) {
            rows.addView(Button(activity).apply {
                text = rowText(segment)
                gravity = Gravity.START or Gravity.CENTER_VERTICAL
                isAllCaps = false
                if (segment.id == selected) setBackgroundColor(Color.parseColor("#55EF6C00"))
                setOnClickListener {
                    selected = segment.id
                    render()
                    drawMap(fit = false)
                    focus(segment)
                }
            })
        }
        // 作り直した後も、読んでいた位置に留まる
        scroll.post { scroll.scrollTo(0, keep) }
    }

    private fun rowText(segment: TimelineSegment): String {
        val zone = ZoneId.systemDefault()
        val title = when (val kind = segment.kind) {
            is SegmentKind.Stay -> if (kind.confirmed) "滞在" else "滞在（未確定）"
            SegmentKind.Move -> "移動"
            SegmentKind.Gap -> "記録なし"
            SegmentKind.Off -> "記録オフ"
        }
        val minutes = Duration.between(segment.start, segment.end).toMinutes()
        val duration = if (minutes >= 60) "${minutes / 60}時間${minutes % 60}分" else "${minutes}分"
        val lowPower = if (segment.lowPower) "・低電力" else ""
        return "${CLOCK.format(segment.start.atZone(zone))}  $title\n${CLOCK.format(segment.end.atZone(zone))}まで・$duration$lowPower"
    }

    private fun drawMap(fit: Boolean) {
        val ready = style ?: return
        fun features(items: List<TimelineSegment>) = FeatureCollection.fromFeatures(items.mapNotNull { segment ->
            when (segment.kind) {
                SegmentKind.Move -> if (segment.coordinates.size >= 2) Feature.fromGeometry(LineString.fromLngLats(segment.coordinates.map { Point.fromLngLat(it.longitude, it.latitude) })) else null
                is SegmentKind.Stay -> segment.center?.let { Feature.fromGeometry(Point.fromLngLat(it.longitude, it.latitude)) }
                else -> null
            }
        })
        ready.getSourceAs<GeoJsonSource>(SOURCE_ALL)?.setGeoJson(features(segments))
        ready.getSourceAs<GeoJsonSource>(SOURCE_SELECTED)?.setGeoJson(features(segments.filter { it.id == selected }))
        if (fit) camera(segments.flatMap { it.coordinates })
    }

    private fun focus(segment: TimelineSegment) = camera(segment.coordinates)

    private fun camera(coordinates: List<Coordinate>) {
        val loaded = map ?: return
        val points = coordinates.map { LatLng(it.latitude, it.longitude) }
        when {
            points.isEmpty() -> return
            points.distinct().size == 1 -> loaded.easeCamera(CameraUpdateFactory.newLatLngZoom(points.first(), 15.0))
            else -> loaded.easeCamera(CameraUpdateFactory.newLatLngBounds(LatLngBounds.Builder().includes(points).build(), 64))
        }
    }

    private fun startRecording() {
        if (!LocationRecording.hasForegroundLocation(activity)) {
            foregroundPermission.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
        } else {
            requestBackground()
        }
    }

    private fun requestBackground() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !LocationRecording.hasBackgroundLocation(activity)) {
            AlertDialog.Builder(activity)
                .setTitle("位置情報を「常に許可」にしてください")
                .setMessage("アプリを閉じている間や端末の再起動の後も記録を続けるため、次の画面で「常に許可」を選んでください。記録は端末内に保存します。")
                .setNegativeButton("今はしない") { _, _ -> continueStart() }
                .setPositiveButton("設定へ") { _, _ -> nextPermission.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION) }
                .setOnCancelListener { continueStart() }
                .show()
        } else {
            continueStart()
        }
    }

    /** 残りの権限は1つずつ求め、拒否されても記録は始める */
    private fun continueStart() {
        when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !LocationRecording.hasActivityRecognition(activity) && !asked.contains(Manifest.permission.ACTIVITY_RECOGNITION) -> {
                asked += Manifest.permission.ACTIVITY_RECOGNITION
                nextPermission.launch(Manifest.permission.ACTIVITY_RECOGNITION)
            }
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !LocationRecording.hasNotifications(activity) && !asked.contains(Manifest.permission.POST_NOTIFICATIONS) -> {
                asked += Manifest.permission.POST_NOTIFICATIONS
                AlertDialog.Builder(activity)
                    .setMessage("位置の記録が止まった時にお知らせするため、通知を許可してください。")
                    .setNegativeButton("今はしない") { _, _ -> continueStart() }
                    .setPositiveButton("次へ") { _, _ -> nextPermission.launch(Manifest.permission.POST_NOTIFICATIONS) }
                    .setOnCancelListener { continueStart() }
                    .show()
            }
            else -> {
                asked.clear()
                if (LocationRecording.hasForegroundLocation(activity)) LocationRecording.start(activity)
                render()
            }
        }
    }
    private fun stop() {
        LocationRecording.stop(activity)
        render()
    }

    private fun share() {
        val source = store.file(dayKey())
        if (!source.exists()) return
        // FileProvider は noBackupFilesDir を公開できないので、キャッシュに写してから渡す
        val directory = File(activity.cacheDir, SHARE_DIRECTORY).apply { mkdirs() }
        val copy = File(directory, "${dayKey()}-${LocationRecording.deviceId(activity).take(8)}.jsonl")
        source.copyTo(copy, overwrite = true)
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.locationlog", copy)
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        activity.startActivity(Intent.createChooser(send, "この日の記録を書き出す"))
    }

    companion object {
        private const val SHARE_DIRECTORY = "location-share"
        private const val MAP_STYLE = "https://tiles.openfreemap.org/styles/liberty"
        private const val SOURCE_ALL = "segments"
        private const val SOURCE_SELECTED = "selected"
        private val TIME = DateTimeFormatter.ofPattern("M/d HH:mm:ss")
        private val CLOCK = DateTimeFormatter.ofPattern("HH:mm")
    }
}
