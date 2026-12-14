package com.asonas.weblog.photoinbox

import android.Manifest
import android.app.Application
import android.graphics.Color
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28])
class MemoPanelTest {
    private lateinit var application: Application

    @Before
    fun setUp() {
        application = ApplicationProvider.getApplicationContext()
        File(application.filesDir, "PhotoInbox").deleteRecursively()
        shadowOf(application).grantPermissions(Manifest.permission.READ_EXTERNAL_STORAGE)
        WorkManagerTestInitHelper.initializeTestWorkManager(application, Configuration.Builder().setExecutor(SynchronousExecutor()).build())
    }

    @Test
    fun `memo text is drawn in colours that can be read on the black window`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            tab(activity, 1).performClick()
            val panel = memoPanel(activity)
            until { find(panel) { it is TextView && it.text.toString() == "思いついたことをメモできます。" } != null }
            for (text in listOf("思いついたことをメモできます。")) {
                assertEquals(Color.WHITE, (find(panel) { it is TextView && it.text.toString() == text } as TextView).currentTextColor)
            }
            assertEquals(Color.WHITE, (find(panel) { it is TextView && it !is Button && it !is EditText && it.text.toString() != "思いついたことをメモできます。" } as TextView).currentTextColor)
            button(panel, "メモを追加").performClick()
            until { editor(panel) != null }
            assertEquals(Color.WHITE, editor(panel)!!.currentTextColor)
            assertEquals(0xFF9E9E9E.toInt(), editor(panel)!!.currentHintTextColor)
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `a memo in the list keeps its letters as written`() {
        runBlocking { MemoStore.shared(application).add("hello memo") }
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            tab(activity, 1).performClick()
            val row = find(memoPanel(activity)) { it is Button && it.text.toString() == "hello memo" } as? Button
            assertNotNull(row)
            assertFalse(row!!.isAllCaps)
        } finally { controller.pause().stop().destroy() }
    }

    @Test
    fun `opening a new memo and leaving without typing leaves nothing behind`() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup().visible()
        try {
            val activity = controller.get()
            tab(activity, 1).performClick()
            val panel = memoPanel(activity)
            button(panel, "メモを追加").performClick()
            until { editor(panel) != null }
            assertEquals(1, MemoStore.shared(application).memos.value.size)

            button(panel, "一覧へ").performClick()

            until { MemoStore.shared(application).memos.value.isEmpty() }
            assertTrue(find(panel) { it is Button && it.text.toString() == "空のメモ" } == null)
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
