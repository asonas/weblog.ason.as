package com.asonas.weblog.photoinbox

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import androidx.work.ListenableWorker
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.workDataOf
import java.io.File
import java.time.Instant
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [28])
class UploadWorkerTest {
    private lateinit var context: Context
    private lateinit var server: MockWebServer
    private val createdUploads = CopyOnWriteArrayList<String>()
    private val completedUploads = CopyOnWriteArrayList<String>()
    private var onCreateUpload: (String) -> Unit = {}

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        File(context.filesDir, "PhotoInbox").deleteRecursively()
        context.getSharedPreferences("photo-selection", 0).edit().clear().commit()
        FakeAndroidKeyStore.install()
        Credentials(context).saveToken("paired")
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return when {
                    path == "/api/mobile/uploads" -> {
                        val clientUploadId = Json.parseToJsonElement(request.body.readUtf8()).jsonObject.getValue("client_upload_id").jsonPrimitive.content
                        createdUploads += clientUploadId
                        onCreateUpload(clientUploadId)
                        MockResponse().setResponseCode(201).setBody(
                            """{"upload_id":"$clientUploadId","upload_url":"${server.url("/storage")}","fields":{"Content-Type":"image/jpeg"},"expires_at":"2030-01-01T00:00:00Z"}""",
                        )
                    }
                    path == "/storage" -> MockResponse().setResponseCode(204)
                    path.endsWith("/complete") -> {
                        completedUploads += path.removePrefix("/api/mobile/uploads/").removeSuffix("/complete")
                        MockResponse().setBody("{}")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start(java.net.InetAddress.getByName("127.0.0.1"), 0)
    }

    @After
    fun tearDown() { server.shutdown() }

    @Test
    fun `worker leaves permanent failures untouched for manual action`() = runTest {
        val store = UploadWorker.queueStore(context)
        val item = UploadItem(assetUri = "content://media/external/images/media/1", capturedAt = Instant.parse("2026-09-30T01:00:00Z"))
        val failure = UploadFailure("不正なデータ", false, "invalid_upload_size")
        store.enqueue(listOf(item))
        store.updateFailure(item.clientUploadId, failure)
        val worker = TestListenableWorkerBuilder<UploadWorker>(context).build()
        assertEquals(ListenableWorker.Result.success(), worker.doWork())
        assertEquals(failure, store.items().single().failure)
        assertEquals(UploadStage.FAILED, store.items().single().stage)
    }

    @Test
    fun `worker does not send a photo the author took out of the queue while it was running`() {
        val store = UploadWorker.queueStore(context)
        val first = queuedPhoto("first.jpg", "11111111-1111-1111-1111-111111111111")
        val held = queuedPhoto("held.jpg", "22222222-2222-2222-2222-222222222222")
        val last = queuedPhoto("last.jpg", "33333333-3333-3333-3333-333333333333")
        runBlocking { store.enqueue(listOf(first, held, last)) }
        var heldWasTakenOut = false
        // 1枚目を送っている間に、2枚目を外す
        onCreateUpload = { id ->
            if (id == first.clientUploadId.toString()) heldWasTakenOut = runBlocking { store.cancel(held.assetUri) }
        }

        val result = runBlocking { worker().doWork() }

        assertEquals(ListenableWorker.Result.success(), result)
        assertEquals(true, heldWasTakenOut)
        assertEquals(listOf(first.clientUploadId.toString(), last.clientUploadId.toString()), createdUploads.toList())
        assertEquals(listOf(first.clientUploadId.toString(), last.clientUploadId.toString()), completedUploads.toList())
        assertEquals(emptyList<UploadItem>(), runBlocking { store.items() })
    }

    @Test
    fun `a photo already being sent is still delivered and reports that it cannot be taken out`() {
        val store = UploadWorker.queueStore(context)
        val sending = queuedPhoto("sending.jpg", "11111111-1111-1111-1111-111111111111")
        runBlocking { store.enqueue(listOf(sending)) }
        var takenOut: Boolean? = null
        onCreateUpload = { takenOut = runBlocking { store.cancel(sending.assetUri) } }

        runBlocking { worker().doWork() }

        assertEquals(false, takenOut)
        assertEquals(listOf(sending.clientUploadId.toString()), completedUploads.toList())
        assertEquals(PhotoSelectionStatus.UPLOADED, PhotoSelectionStore(context).apply { updatePhotos(listOf(LibraryPhoto(Uri.parse(sending.assetUri), sending.capturedAt, "photos"))) }.status(sending.assetUri))
    }

    private fun worker() = TestListenableWorkerBuilder<UploadWorker>(context)
        .setInputData(workDataOf(UploadWorker.KEY_API_BASE_URL to server.url("/").toString()))
        .build()

    private fun queuedPhoto(name: String, id: String): UploadItem {
        val file = File(context.cacheDir, name)
        file.outputStream().use { Bitmap.createBitmap(2, 2, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 90, it) }
        return UploadItem(
            clientUploadId = java.util.UUID.fromString(id),
            assetUri = Uri.fromFile(file).toString(),
            capturedAt = Instant.parse("2026-09-30T01:00:00Z"),
        )
    }
}
