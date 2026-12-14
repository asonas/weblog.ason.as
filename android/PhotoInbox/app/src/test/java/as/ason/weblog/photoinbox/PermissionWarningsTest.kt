package com.asonas.weblog.photoinbox

import android.Manifest
import android.app.Application
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PermissionWarningsTest {
    private val application = ApplicationProvider.getApplicationContext<Application>()

    @Test
    fun `a denied location prompt is explained before any recording has started`() {
        shadowOf(application).denyPermissions(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)

        assertTrue(LocationRecording.permissionWarnings(application, recording = false, locationDenied = false).isEmpty())
        assertEquals(
            listOf("位置情報が許可されていません。写真とメモはそのまま使えます。"),
            LocationRecording.permissionWarnings(application, recording = false, locationDenied = true),
        )
    }

    @Test
    fun `recording without always-on location or activity recognition says what is lost`() {
        shadowOf(application).grantPermissions(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.POST_NOTIFICATIONS)
        shadowOf(application).denyPermissions(Manifest.permission.ACCESS_BACKGROUND_LOCATION, Manifest.permission.ACTIVITY_RECOGNITION)

        val warnings = LocationRecording.permissionWarnings(application, recording = true, locationDenied = false)

        assertEquals(2, warnings.size)
        assertTrue(warnings[0].contains("常に許可"))
        assertTrue(warnings[1].contains("身体活動"))
        assertTrue(LocationRecording.permissionWarnings(application, recording = false, locationDenied = false).isEmpty())
    }

    @Test
    fun `recording without notifications says a stop will not be announced`() {
        shadowOf(application).grantPermissions(
            Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_BACKGROUND_LOCATION, Manifest.permission.ACTIVITY_RECOGNITION,
        )
        shadowOf(application).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)

        assertEquals(
            listOf("通知が許可されていないため、記録が止まっても通知で気づけません。"),
            LocationRecording.permissionWarnings(application, recording = true, locationDenied = false),
        )

        shadowOf(application).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        assertTrue(LocationRecording.permissionWarnings(application, recording = true, locationDenied = false).isEmpty())
    }
}
