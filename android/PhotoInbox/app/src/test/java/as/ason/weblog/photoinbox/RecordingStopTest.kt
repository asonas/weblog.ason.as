package com.asonas.weblog.photoinbox

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import java.io.File
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class RecordingStopTest {
    private val application = ApplicationProvider.getApplicationContext<Application>()

    @Before
    fun setUp() {
        File(application.noBackupFilesDir, "location-log").deleteRecursively()
        application.getSharedPreferences("location-recording", Context.MODE_PRIVATE).edit().clear().commit()
        shadowOf(application).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
    }

    @Test
    fun `a stopped recording is announced on its own louder channel and opens the record tab`() {
        LocationRecordingService.notifyResumeNeeded(application)

        val manager = application.getSystemService(NotificationManager::class.java)
        val posted = shadowOf(manager).allNotifications.single()
        assertEquals(LocationRecording.STOPPED_CHANNEL, posted.channelId)
        assertEquals(NotificationManager.IMPORTANCE_DEFAULT, manager.getNotificationChannel(LocationRecording.STOPPED_CHANNEL).importance)
        LocationRecording.ensureChannel(application)
        assertEquals(NotificationManager.IMPORTANCE_LOW, manager.getNotificationChannel(LocationRecording.CHANNEL).importance)
        assertEquals(MainActivity.OPEN_RECORD, shadowOf(posted.contentIntent).savedIntent.getStringExtra(MainActivity.EXTRA_OPEN_TAB))
    }

    @Test
    fun `an event that cannot restart a stopped recording leaves a trace in the log`() {
        shadowOf(application).denyPermissions(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        application.getSharedPreferences("location-recording", Context.MODE_PRIVATE).edit().putBoolean("recording", true).commit()

        LocationEventReceiver().forward(application, LocationRecordingService.ACTION_GEOFENCE_EXIT, null)

        val events = LocationLogStore.shared(application).observations(LocalDate.now().toString()).filter { it.event == "resume_blocked" }
        assertEquals(1, events.size)
        assertTrue(events.single().detail.orEmpty().contains("location="))
    }
}
