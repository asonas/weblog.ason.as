package com.asonas.weblog.photoinbox

import android.Manifest
import android.app.Application
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import androidx.core.view.ViewCompat
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28])
class NavigationTest {
    private lateinit var application: Application

    @Before
    fun setUp() {
        application = ApplicationProvider.getApplicationContext()
        File(application.filesDir, "PhotoInbox").deleteRecursively()
        shadowOf(application).grantPermissions(Manifest.permission.READ_EXTERNAL_STORAGE)
        WorkManagerTestInitHelper.initializeTestWorkManager(application, Configuration.Builder().setExecutor(SynchronousExecutor()).build())
    }

    @Test
    fun `back leaves the memo editor then the memo tab and only then closes the app`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            tab(activity, 1).performClick()
            assertEquals(View.VISIBLE, memoPanel(activity).visibility)
            button(memoPanel(activity), "メモを追加").performClick()
            until { editor(memoPanel(activity)) != null }
            assertNotNull(editor(memoPanel(activity)))

            activity.onBackPressedDispatcher.onBackPressed()
            until { editor(memoPanel(activity)) == null }
            assertNull(editor(memoPanel(activity)))
            assertEquals(View.VISIBLE, memoPanel(activity).visibility)
            assertTrue(!activity.isFinishing)

            activity.onBackPressedDispatcher.onBackPressed()
            assertEquals(View.GONE, memoPanel(activity).visibility)
            assertEquals(View.VISIBLE, photoPage(activity).visibility)
            assertTrue(!activity.isFinishing)

            activity.onBackPressedDispatcher.onBackPressed()
            assertTrue(activity.isFinishing)
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `the selected tab is marked and announced`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            assertTrue(tab(activity, 0).isSelected)
            tab(activity, 1).performClick()
            assertTrue(tab(activity, 1).isSelected)
            assertTrue(!tab(activity, 0).isSelected)
            assertEquals("選択中", ViewCompat.getStateDescription(tab(activity, 1)))
            assertNull(ViewCompat.getStateDescription(tab(activity, 0)))
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `rotation keeps the memo tab and reopens the memo being edited`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            tab(controller.get(), 1).performClick()
            button(memoPanel(controller.get()), "メモを追加").performClick()
            until { memoPanel(controller.get()).editingId != null }
            val editing = memoPanel(controller.get()).editingId
            assertNotNull(editing)

            controller.recreate()
            until { editor(memoPanel(controller.get())) != null }

            val activity = controller.get()
            assertEquals(View.VISIBLE, memoPanel(activity).visibility)
            assertEquals(editing, memoPanel(activity).editingId)
            assertNotNull(editor(memoPanel(activity)))
            assertTrue(tab(activity, 1).isSelected)
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `writing a memo queues its delivery for when the app is closed`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            tab(activity, 1).performClick()
            button(memoPanel(activity), "メモを追加").performClick()
            until { editor(memoPanel(activity)) != null }
            editor(memoPanel(activity))!!.setText("書きかけのメモ")
            until {
                androidx.work.WorkManager.getInstance(application).getWorkInfosForUniqueWork(MemoSyncWorker.UNIQUE_WORK_NAME).get().size == 1
            }
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    @Config(qualifiers = "xhdpi")
    fun `the record controls sit on two rows and the margins follow the screen density`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            val record = (root(activity).getChildAt(0) as ViewGroup).getChildAt(2) as RecordPanel
            val stop = button(record, "記録を停止")
            val export = button(record, "書き出す")
            val delete = button(record, "削除")
            assertTrue(stop.parent !== export.parent)
            assertTrue(export.parent === delete.parent)
            assertEquals(32, record.paddingLeft)
            assertEquals(24, record.paddingTop)
            assertEquals(32, memoPanel(activity).paddingLeft)
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `deleting a day warns that it cannot be undone and stopping uses one word`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            val record = (root(activity).getChildAt(0) as ViewGroup).getChildAt(2) as RecordPanel
            assertNotNull(button(record, "記録を停止"))
            assertNull(find(record) { it is Button && it.text.toString() == "記録を終了" })

            button(record, "削除").performClick()

            val message = shadowOf(org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog()).message.toString()
            assertEquals("この日の記録を削除しますか？\n元に戻せません。この端末内のみの記録です。", message)
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `the record list is not rebuilt when nothing it shows has changed`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            val record = (root(activity).getChildAt(0) as ViewGroup).getChildAt(2) as RecordPanel
            // 地図は JVM では作れないので、タブは切り替えずに表示だけ変えて確かめる
            record.showDay(java.time.LocalDate.now().minusDays(1).toString())
            record.visibility = View.VISIBLE
            controller.pause().resume()
            val rows = (find(record) { it is android.widget.ScrollView } as android.widget.ScrollView).getChildAt(0) as ViewGroup
            val first = rows.getChildAt(0)
            assertNotNull(first)

            controller.pause().resume()

            assertTrue(first === rows.getChildAt(0))
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    @Config(sdk = [35])
    fun `the notification prompt for a recording is preceded by a one-line reason`() {
        shadowOf(application).grantPermissions(
            Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION,
            Manifest.permission.ACCESS_BACKGROUND_LOCATION, Manifest.permission.ACTIVITY_RECOGNITION, Manifest.permission.READ_MEDIA_IMAGES,
        )
        shadowOf(application).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            val recordPage = (root(activity).getChildAt(0) as ViewGroup).getChildAt(2) as ViewGroup
            val toggle = (recordPage.getChildAt(0) as ViewGroup).getChildAt(0)
            toggle.performClick()
            val dialog = org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog()
            assertEquals("位置の記録が止まった時にお知らせするため、通知を許可してください。", shadowOf(dialog).message.toString())
            assertNull(shadowOf(activity).lastRequestedPermission)
            dialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).performClick()
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(listOf(Manifest.permission.POST_NOTIFICATIONS), shadowOf(activity).lastRequestedPermission.requestedPermissions.toList())
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `the recording notification opens the record tab`() {
        val intent = MainActivity.openRecordIntent(application)
        assertEquals(MainActivity::class.java.name, intent.component?.className)
        assertEquals(MainActivity.OPEN_RECORD, intent.getStringExtra(MainActivity.EXTRA_OPEN_TAB))
    }

    @Test
    fun `tapping the recording notification while the app is open switches to the record tab`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            // 地図のネイティブライブラリは JVM では読めない。タブの切り替えはその前に済んでいる
            try { controller.newIntent(MainActivity.openRecordIntent(application)) } catch (_: UnsatisfiedLinkError) { }
            val activity = controller.get()
            assertEquals(View.VISIBLE, (root(activity).getChildAt(0) as ViewGroup).getChildAt(2).visibility)
            assertTrue(tab(activity, 2).isSelected)
        } finally { controller.pause().stop().destroy() }
    }

    private fun tab(activity: MainActivity, index: Int): Button = (root(activity).getChildAt(1) as ViewGroup).getChildAt(index) as Button

    private fun until(check: () -> Boolean) {
        repeat(100) {
            shadowOf(Looper.getMainLooper()).idle()
            if (check()) return
            Thread.sleep(10)
        }
        fail("Timed out waiting for activity state")
    }

    private fun photoPage(activity: MainActivity) = (root(activity).getChildAt(0) as ViewGroup).getChildAt(0)

    private fun memoPanel(activity: MainActivity) = (root(activity).getChildAt(0) as ViewGroup).getChildAt(1) as MemoPanel

    private fun root(activity: MainActivity) = activity.findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as ViewGroup

    private fun button(parent: ViewGroup, text: String): Button = find(parent) { it is Button && it.text.toString() == text } as? Button ?: fail("No button $text") as Nothing

    private fun editor(parent: ViewGroup): EditText? = find(parent) { it is EditText } as? EditText

    private fun find(view: View, matches: (View) -> Boolean): View? {
        if (matches(view)) return view
        if (view is ViewGroup) for (index in 0 until view.childCount) find(view.getChildAt(index), matches)?.let { return it }
        return null
    }
}
