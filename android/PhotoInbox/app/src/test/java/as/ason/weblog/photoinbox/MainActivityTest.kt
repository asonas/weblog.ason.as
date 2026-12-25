package com.asonas.weblog.photoinbox

import android.Manifest
import android.app.Application
import android.content.ContentUris
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Looper
import android.provider.MediaStore
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.TextView
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import java.io.File
import java.time.Instant
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowAlertDialog
import org.robolectric.shadows.ShadowContentResolver

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28])
class MainActivityTest {
    private lateinit var application: Application
    private lateinit var provider: TestPhotoProvider
    private lateinit var item: UploadItem
    private lateinit var store: UploadQueueStore

    @Before
    fun setUp() = runBlocking {
        application = ApplicationProvider.getApplicationContext()
        File(application.filesDir, "PhotoInbox").deleteRecursively()
        application.getSharedPreferences("photo-selection", 0).edit().clear().commit()
        shadowOf(application).grantPermissions(Manifest.permission.READ_EXTERNAL_STORAGE)
        WorkManagerTestInitHelper.initializeTestWorkManager(application, Configuration.Builder().setExecutor(SynchronousExecutor()).build())
        provider = TestPhotoProvider()
        provider.attachInfo(application, android.content.pm.ProviderInfo().apply { authority = "media" })
        provider.add(1, Instant.now().toString())
        provider.photoFile = File(application.cacheDir, "test-photo.jpg").also { file ->
            file.outputStream().use { Bitmap.createBitmap(2, 2, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 90, it) }
        }
        ShadowContentResolver.registerProviderInternal("media", provider)
        item = UploadItem(assetUri = ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, 1).toString(), capturedAt = Instant.now())
        store = UploadWorker.queueStore(application)
        store.enqueue(listOf(item))
        store.updateFailure(item.clientUploadId, UploadFailure("写真データの確認に失敗しました。", false, "invalid_sha256", requestId = "request-123"))
    }

    @After
    fun tearDown() { provider.database.close() }

    @Test
    @Config(sdk = [30, 35])
    fun `photo controls stay inside system bars cutouts and keyboard`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            val root = activity.findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as ViewGroup
            val tabs = root.getChildAt(1) as ViewGroup
            fun bounds(view: View) = Rect(0, 0, view.width, view.height).also {
                root.offsetDescendantRectToMyCoords(view, it)
            }
            fun applyInsets(width: Int, height: Int, bars: Insets, cutout: Insets, keyboard: Int) {
                val insets = WindowInsetsCompat.Builder()
                    .setInsets(WindowInsetsCompat.Type.systemBars(), bars)
                    .setInsets(WindowInsetsCompat.Type.displayCutout(), cutout)
                    .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, keyboard))
                    .build()
                repeat(2) { ViewCompat.dispatchApplyWindowInsets(root, insets) }
                root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
                root.layout(0, 0, width, height)
                assertEquals(maxOf(bars.left, cutout.left), root.paddingLeft)
                assertEquals(maxOf(bars.top, cutout.top), root.paddingTop)
                assertEquals(maxOf(bars.right, cutout.right), root.paddingRight)
                assertEquals(maxOf(bars.bottom, cutout.bottom, keyboard), root.paddingBottom)
                assertTrue(bounds(tabs).bottom <= height - root.paddingBottom)
            }

            applyInsets(1080, 2400, Insets.of(0, 72, 0, 48), Insets.NONE, 0)
            val settings = activity.findViewById<Button>(R.id.settingsButton)
            assertTrue(bounds(settings).top >= 72)
            assertTrue(bounds(activity.findViewById(R.id.sendButton)).bottom <= bounds(tabs).top)
            settings.performClick()
            assertTrue(ShadowAlertDialog.getLatestAlertDialog().isShowing)
            ShadowAlertDialog.getLatestAlertDialog().dismiss()

            applyInsets(2400, 1080, Insets.of(0, 72, 96, 0), Insets.of(120, 0, 0, 0), 0)
            assertTrue(bounds(settings).right <= 2304)
            assertTrue(bounds(tabs).left >= 120)
            val photo = (root.getChildAt(0) as ViewGroup).getChildAt(0)
            assertEquals(View.VISIBLE, photo.visibility)
            applyInsets(1080, 2400, Insets.of(0, 72, 0, 48), Insets.NONE, 800)
            assertTrue(bounds(photo).top >= 72)
            assertTrue(bounds(photo).bottom <= bounds(tabs).top)
            assertTrue(bounds(settings).top >= 72)
            assertTrue(bounds(activity.findViewById(R.id.sendButton)).bottom <= bounds(tabs).top)
            applyInsets(1080, 2400, Insets.of(0, 72, 0, 48), Insets.NONE, 0)
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `failed upload exposes reason and request id and can be manually retried`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        try {
            val activity = controller.get()
            val failures = activity.findViewById<Button>(R.id.failureButton)
            until { failures.isEnabled }
            assertEquals("失敗 1件", failures.text.toString())
            assertEquals("送信済み 0件・待機 0件", activity.findViewById<TextView>(R.id.uploadStatus).text.toString())
            failures.performClick()
            shadowOf(ShadowAlertDialog.getLatestAlertDialog()).clickOnItem(0)
            val dialog = ShadowAlertDialog.getLatestAlertDialog()
            assertTrue(shadowOf(dialog).message.toString().contains("request-123"))
            assertTrue(shadowOf(dialog).message.toString().contains("写真データの確認"))
            dialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).performClick()
            until { runBlocking { store.items().single().failure == null } }
            assertNotEquals(item.clientUploadId, runBlocking { store.items().single().clientUploadId })
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `no message about missing access is shown while the photos are still loading`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).create()
        try {
            assertEquals("", controller.get().findViewById<TextView>(R.id.emptyMessage).text.toString())
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `reloading the same photos redraws nothing and a changed status redraws only that photo`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            val states = mutableMapOf<String, PhotoSelectionStatus>()
            val adapter = PhotoAdapter(activity, activity.lifecycleScope, { states[it] ?: PhotoSelectionStatus.SELECTED }, { null }, { null }, { false }, {})
            val day = Instant.parse("2026-10-15T03:00:00Z")
            val photos = (1L..3L).map { LibraryPhoto(ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, it), day.plusSeconds(it), "photos") }
            adapter.submitList(photos)
            val events = mutableListOf<String>()
            adapter.registerAdapterDataObserver(object : RecyclerView.AdapterDataObserver() {
                override fun onChanged() { events += "changed-all" }
                override fun onItemRangeChanged(positionStart: Int, itemCount: Int, payload: Any?) { events += "changed $positionStart+$itemCount" }
                override fun onItemRangeInserted(positionStart: Int, itemCount: Int) { events += "inserted $positionStart+$itemCount" }
                override fun onItemRangeRemoved(positionStart: Int, itemCount: Int) { events += "removed $positionStart+$itemCount" }
                override fun onItemRangeMoved(fromPosition: Int, toPosition: Int, itemCount: Int) { events += "moved $fromPosition-$toPosition" }
            })

            adapter.submitList(photos)
            assertEquals(emptyList<String>(), events)

            // 新しい順に並ぶので、位置 0 が見出し、位置 1 が3枚目、位置 2 が2枚目
            states[photos[1].uri.toString()] = PhotoSelectionStatus.UPLOADED
            adapter.submitList(photos)
            assertEquals(listOf("changed 2+1"), events)
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `a stopped photo becomes tappable again when the run that was sending ends`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            val grid = laidOutGrid(activity)
            var sending = true
            val adapter = PhotoAdapter(activity, activity.lifecycleScope, { PhotoSelectionStatus.SELECTED }, { QueueState.FAILED }, { null }, { sending }, {})
            val photos = listOf(LibraryPhoto(ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, 1), Instant.parse("2026-10-15T03:00:00Z"), "photos"))
            adapter.submitList(photos)
            val changed = mutableListOf<Int>()
            adapter.registerAdapterDataObserver(object : RecyclerView.AdapterDataObserver() {
                override fun onItemRangeChanged(positionStart: Int, itemCount: Int, payload: Any?) { changed += positionStart }
            })
            fun enabledAfterBind(): Boolean {
                val holder = adapter.createViewHolder(grid, adapter.getItemViewType(1))
                adapter.bindViewHolder(holder, 1)
                return holder.itemView.isEnabled
            }
            assertEquals(false, enabledAfterBind())

            sending = false
            adapter.submitList(photos)

            assertEquals(listOf(1), changed)
            assertEquals(true, enabledAfterBind())
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `a photo that scrolls back into view is not decoded again`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            val grid = laidOutGrid(activity)
            val adapter = grid.adapter as PhotoAdapter
            val position = (0 until adapter.itemCount).first { !adapter.isDayHeader(it) }
            fun bindOnce(): android.widget.ImageView {
                val holder = adapter.createViewHolder(grid, adapter.getItemViewType(position))
                adapter.bindViewHolder(holder, position)
                return holder.itemView.findViewById(R.id.photo)
            }
            val first = bindOnce()
            until { first.drawable != null }
            val opened = provider.opened

            val second = bindOnce()

            assertNotNull(second.drawable)
            until { true }
            assertEquals(opened, provider.opened)
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `without a connection the send area says where to connect and the settings button offers to connect`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            val hint = activity.findViewById<TextView>(R.id.connectHint)
            assertEquals(View.VISIBLE, hint.visibility)
            assertEquals("未接続です。接続すると写真を送れます。", hint.text.toString())
            assertEquals(false, activity.findViewById<Button>(R.id.sendButton).isEnabled)
            activity.findViewById<Button>(R.id.settingsButton).performClick()
            assertEquals("接続", ShadowAlertDialog.getLatestAlertDialog().getButton(android.app.AlertDialog.BUTTON_POSITIVE).text.toString())
            assertEquals("接続設定", shadowOf(ShadowAlertDialog.getLatestAlertDialog()).title.toString())
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `when connected the hint is gone and the dialog offers to connect again`() {
        FakeAndroidKeyStore.install()
        Credentials(application).saveToken("paired")
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            assertEquals(View.GONE, activity.findViewById<TextView>(R.id.connectHint).visibility)
            activity.findViewById<Button>(R.id.settingsButton).performClick()
            assertEquals("接続し直す", ShadowAlertDialog.getLatestAlertDialog().getButton(android.app.AlertDialog.BUTTON_POSITIVE).text.toString())
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `a photo stopped by a revoked token explains it and leads to connecting again instead of retrying`() {
        runBlocking {
            store.updateFailure(item.clientUploadId, UploadFailure.from(MobileApiException("unauthorized", 401)))
        }
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            val failures = activity.findViewById<Button>(R.id.failureButton)
            until { failures.isEnabled }
            failures.performClick()
            shadowOf(ShadowAlertDialog.getLatestAlertDialog()).clickOnItem(0)
            val dialog = ShadowAlertDialog.getLatestAlertDialog()
            assertTrue(shadowOf(dialog).message.toString().contains("接続が解除されています"))
            assertEquals("接続し直す", dialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).text.toString())
            dialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).performClick()
            shadowOf(Looper.getMainLooper()).idle()
            assertNotNull(ShadowAlertDialog.getLatestAlertDialog().findViewById<View>(R.id.pairingCode))
            assertNotNull(runBlocking { store.items().single().failure })
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    @Config(qualifiers = "w800dp-h1000dp")
    fun `failed photo can be excluded and wide grids adapt with accessible photo state`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            val failures = activity.findViewById<Button>(R.id.failureButton)
            until { failures.isEnabled }
            val grid = activity.findViewById<RecyclerView>(R.id.photoGrid)
            grid.measure(android.view.View.MeasureSpec.makeMeasureSpec(800, android.view.View.MeasureSpec.EXACTLY), android.view.View.MeasureSpec.makeMeasureSpec(600, android.view.View.MeasureSpec.EXACTLY))
            grid.layout(0, 0, 800, 600)
            shadowOf(Looper.getMainLooper()).idle()
            assertTrue((grid.layoutManager as GridLayoutManager).spanCount > 3)
            until { grid.childCount > 0 }
            assertTrue(kotlin.math.abs(grid.getChildAt(1).width - grid.getChildAt(1).height) <= 2)
            grid.measure(android.view.View.MeasureSpec.makeMeasureSpec(810, android.view.View.MeasureSpec.EXACTLY), android.view.View.MeasureSpec.makeMeasureSpec(600, android.view.View.MeasureSpec.EXACTLY))
            grid.layout(0, 0, 810, 600)
            shadowOf(Looper.getMainLooper()).idle()
            assertTrue(kotlin.math.abs(grid.getChildAt(1).width - grid.getChildAt(1).height) <= 2)
            assertTrue(grid.getChildAt(1).contentDescription.toString().contains("写真データの確認"))
            failures.performClick()
            shadowOf(ShadowAlertDialog.getLatestAlertDialog()).clickOnItem(0)
            ShadowAlertDialog.getLatestAlertDialog().getButton(android.app.AlertDialog.BUTTON_NEUTRAL).performClick()
            until { runBlocking { store.items().isEmpty() } }
            assertEquals(PhotoSelectionStatus.EXCLUDED, PhotoSelectionStore(application).apply { updatePhotos(listOf(LibraryPhoto(android.net.Uri.parse(item.assetUri), item.capturedAt, "photos"))) }.status(item.assetUri))
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `tapping a queued photo takes it out of the queue so it is not sent`() {
        runBlocking {
            store.remove(item.clientUploadId)
            store.enqueue(listOf(item))
        }
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            val grid = laidOutGrid(activity)
            grid.getChildAt(1).performClick()
            until { runBlocking { store.items().isEmpty() } }
            until { PhotoSelectionStore(application).apply { updatePhotos(listOf(photo())) }.status(item.assetUri) == PhotoSelectionStatus.EXCLUDED }
            until { statusOfFirstPhoto(grid) == "除外" }
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `a photo that is being sent shows sending and stays queued and not excluded when tapped`() {
        runBlocking {
            store.remove(item.clientUploadId)
            store.enqueue(listOf(item))
            store.claim(item.clientUploadId)
        }
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            val grid = laidOutGrid(activity)
            assertEquals("送信中", statusOfFirstPhoto(grid))
            grid.getChildAt(1).performClick()
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(1, runBlocking { store.items().size })
            assertEquals(PhotoSelectionStatus.SELECTED, PhotoSelectionStore(application).apply { updatePhotos(listOf(photo())) }.status(item.assetUri))
            assertEquals("送信中", statusOfFirstPhoto(grid))
        } finally {
            store.release(item.clientUploadId)
            controller.pause().stop().destroy()
        }
    }

    @Test
    fun `a failure that is retried automatically shows as waiting to retry and is not counted as failed`() {
        runBlocking { store.updateFailure(item.clientUploadId, UploadFailure("通信できませんでした。接続を確認してください。", true)) }
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            assertEquals("再試行待ち", statusOfFirstPhoto(laidOutGrid(activity)))
            assertEquals("失敗 0件", activity.findViewById<Button>(R.id.failureButton).text.toString())
            assertEquals(false, activity.findViewById<Button>(R.id.failureButton).isEnabled)
            assertEquals("送信済み 0件・待機 1件", activity.findViewById<TextView>(R.id.uploadStatus).text.toString())
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `a stopped upload shows a short badge and the list can retry all of them`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            assertEquals("失敗", statusOfFirstPhoto(laidOutGrid(activity)))
            val failures = activity.findViewById<Button>(R.id.failureButton)
            until { failures.isEnabled }
            failures.performClick()
            val dialog = ShadowAlertDialog.getLatestAlertDialog()
            assertEquals("すべて再送", dialog.getButton(android.app.AlertDialog.BUTTON_NEUTRAL).text.toString())
            dialog.getButton(android.app.AlertDialog.BUTTON_NEUTRAL).performClick()
            until { runBlocking { store.items().single().failure == null } }
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `a queued photo shows waiting rather than selected`() {
        runBlocking {
            store.remove(item.clientUploadId)
            store.enqueue(listOf(item))
        }
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            assertEquals("待機中", statusOfFirstPhoto(laidOutGrid(controller.get())))
        } finally { controller.pause().stop().destroy() }
    }

    private fun photo() = LibraryPhoto(android.net.Uri.parse(item.assetUri), item.capturedAt, "photos")

    private fun laidOutGrid(activity: MainActivity): RecyclerView {
        val grid = activity.findViewById<RecyclerView>(R.id.photoGrid)
        until { grid.adapter?.itemCount == 2 }
        grid.measure(View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(600, View.MeasureSpec.EXACTLY))
        grid.layout(0, 0, 800, 600)
        shadowOf(Looper.getMainLooper()).idle()
        until { grid.childCount > 1 }
        return grid
    }

    private fun statusOfFirstPhoto(grid: RecyclerView): String {
        grid.measure(View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(600, View.MeasureSpec.EXACTLY))
        grid.layout(0, 0, 800, 600)
        shadowOf(Looper.getMainLooper()).idle()
        return grid.getChildAt(1)?.findViewById<TextView>(R.id.status)?.text?.toString().orEmpty()
    }

    private fun until(check: () -> Boolean) {
        repeat(100) {
            shadowOf(Looper.getMainLooper()).idle()
            if (check()) return
            Thread.sleep(10)
        }
        fail("Timed out waiting for activity state")
    }

    @Test
    @Config(qualifiers = "w400dp-h1000dp")
    fun `photos use local date headers across midnight and keep selection attached to photos`() {
        val previousZone = java.util.TimeZone.getDefault()
        val previousLocale = java.util.Locale.getDefault()
        java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("Asia/Tokyo"))
        java.util.Locale.setDefault(java.util.Locale.JAPAN)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            until { activity.findViewById<Button>(R.id.failureButton).isEnabled }
            val grid = activity.findViewById<RecyclerView>(R.id.photoGrid)
            val adapter = grid.adapter as PhotoAdapter
            val photos = listOf(
                LibraryPhoto(ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, 2), Instant.parse("2026-10-15T14:59:59Z"), "photos"),
                LibraryPhoto(ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, 3), Instant.parse("2026-10-15T15:00:00Z"), "photos"),
                LibraryPhoto(ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, 4), Instant.parse("2026-10-16T01:00:00Z"), "photos"),
            )
            adapter.submitList(photos)
            grid.measure(View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1200, View.MeasureSpec.EXACTLY))
            grid.layout(0, 0, 400, 1200)
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(5, adapter.itemCount)
            assertEquals("2026年10月16日", (grid.findViewHolderForAdapterPosition(0)!!.itemView as TextView).text.toString())
            assertEquals("2026年10月15日", (grid.findViewHolderForAdapterPosition(3)!!.itemView as TextView).text.toString())
            val layout = grid.layoutManager as GridLayoutManager
            assertEquals(layout.spanCount, layout.spanSizeLookup.getSpanSize(0))
            assertEquals(layout.spanCount, layout.spanSizeLookup.getSpanSize(3))
            assertEquals(1, layout.spanSizeLookup.getSpanSize(2))
            assertTrue(ViewCompat.isAccessibilityHeading(grid.findViewHolderForAdapterPosition(0)!!.itemView))
            grid.findViewHolderForAdapterPosition(2)!!.itemView.performClick()
            grid.findViewHolderForAdapterPosition(2)!!.itemView.performClick()
            val selection = PhotoSelectionStore(application).apply { updatePhotos(photos) }
            assertEquals(PhotoSelectionStatus.EXCLUDED, selection.status(photos[1].uri.toString()))
            assertEquals(PhotoSelectionStatus.SELECTED, selection.status(photos[0].uri.toString()))
            adapter.submitList(emptyList())
            assertEquals(0, adapter.itemCount)
        } finally {
            controller.pause().stop().destroy()
            java.util.TimeZone.setDefault(previousZone)
            java.util.Locale.setDefault(previousLocale)
        }
    }

    @Test
    fun `queue updates do not reveal the photo grid without library permission`() {
        shadowOf(application).denyPermissions(Manifest.permission.READ_EXTERNAL_STORAGE)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        try {
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(android.view.View.GONE, controller.get().findViewById<RecyclerView>(R.id.photoGrid).visibility)
            assertEquals("写真へのアクセスを許可してください", controller.get().findViewById<TextView>(R.id.emptyMessage).text.toString())
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `denied photo access offers the system settings for this app`() {
        shadowOf(application).denyPermissions(Manifest.permission.READ_EXTERNAL_STORAGE)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        try {
            val activity = controller.get()
            shadowOf(Looper.getMainLooper()).idle()
            val button = activity.findViewById<Button>(R.id.permissionSettingsButton)
            assertEquals(View.VISIBLE, button.visibility)
            button.performClick()
            val intent = shadowOf(activity).nextStartedActivity
            assertEquals(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, intent.action)
            assertEquals("package:${application.packageName}", intent.dataString)
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    @Config(sdk = [35])
    fun `partial photo access says so and asks again for photo access`() {
        shadowOf(application).denyPermissions(Manifest.permission.READ_MEDIA_IMAGES)
        shadowOf(application).grantPermissions(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            until { activity.findViewById<View>(R.id.partialAccessBar).visibility == View.VISIBLE }
            assertEquals(View.GONE, activity.findViewById<View>(R.id.permissionSettingsButton).visibility)
            assertEquals(View.VISIBLE, activity.findViewById<View>(R.id.photoGrid).visibility)
            activity.findViewById<Button>(R.id.partialAccessButton).performClick()
            assertEquals(
                setOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED),
                shadowOf(activity).lastRequestedPermission.requestedPermissions.toSet(),
            )
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    @Config(sdk = [35])
    fun `full photo access shows no partial access notice`() {
        shadowOf(application).grantPermissions(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            until { activity.findViewById<View>(R.id.photoGrid).visibility == View.VISIBLE }
            assertEquals(View.GONE, activity.findViewById<View>(R.id.partialAccessBar).visibility)
        } finally { controller.pause().stop().destroy() }
    }
}
