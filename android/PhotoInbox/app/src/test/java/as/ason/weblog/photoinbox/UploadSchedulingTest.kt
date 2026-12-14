package com.asonas.weblog.photoinbox

import android.Manifest
import android.app.Application
import android.os.Looper
import android.widget.Button
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import java.io.File
import java.time.Instant
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowAlertDialog

/** 前回の実行が再試行を求めて待っている（backoff）ところを再現するためのワーカー */
class RetryingWorker(context: android.content.Context, parameters: WorkerParameters) : Worker(context, parameters) {
    override fun doWork(): Result = Result.retry()
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28])
class UploadSchedulingTest {
    private lateinit var application: Application
    private lateinit var store: UploadQueueStore
    private lateinit var item: UploadItem

    @Before
    fun setUp() {
        application = ApplicationProvider.getApplicationContext()
        File(application.filesDir, "PhotoInbox").deleteRecursively()
        application.getSharedPreferences("photo-selection", 0).edit().clear().commit()
        shadowOf(application).grantPermissions(Manifest.permission.READ_EXTERNAL_STORAGE)
        WorkManagerTestInitHelper.initializeTestWorkManager(application, Configuration.Builder().setExecutor(SynchronousExecutor()).build())
        item = UploadItem(assetUri = "content://media/external/images/media/1", capturedAt = Instant.now())
        store = UploadWorker.queueStore(application)
        runBlocking {
            store.enqueue(listOf(item))
            store.updateFailure(item.clientUploadId, UploadFailure("写真データの確認に失敗しました。", false, "invalid_sha256"))
        }
    }

    @Test
    fun `a manual retry is not queued behind a retry that is still waiting out its backoff`() {
        val workManager = WorkManager.getInstance(application)
        workManager.enqueueUniqueWork(UploadWorker.UNIQUE_WORK_NAME, ExistingWorkPolicy.REPLACE, OneTimeWorkRequestBuilder<RetryingWorker>().build()).result.get()
        assertEquals(WorkInfo.State.ENQUEUED, uploadJobs().single().state)

        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        try {
            val activity = controller.get()
            until { activity.findViewById<Button>(R.id.failureButton).isEnabled }
            activity.findViewById<Button>(R.id.failureButton).performClick()
            shadowOf(ShadowAlertDialog.getLatestAlertDialog()).clickOnItem(0)
            ShadowAlertDialog.getLatestAlertDialog().getButton(android.app.AlertDialog.BUTTON_POSITIVE).performClick()
            until { runBlocking { store.items().single().failure == null } }

            val states = uploadJobs().map { it.state }
            assertEquals(listOf(WorkInfo.State.ENQUEUED), states.filter { it != WorkInfo.State.CANCELLED })
        } finally { controller.pause().stop().destroy() }
    }

    private fun uploadJobs() = WorkManager.getInstance(application).getWorkInfosForUniqueWork(UploadWorker.UNIQUE_WORK_NAME).get()

    private fun until(check: () -> Boolean) {
        repeat(100) {
            shadowOf(Looper.getMainLooper()).idle()
            if (check()) return
            Thread.sleep(10)
        }
        fail("Timed out waiting for activity state")
    }
}
