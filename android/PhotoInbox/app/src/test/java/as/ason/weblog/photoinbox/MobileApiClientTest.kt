package com.asonas.weblog.photoinbox

import java.io.File
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MobileApiClientTest {
    private lateinit var server: MockWebServer
    private lateinit var http: OkHttpClient

    @get:Rule
    val temporaryFolder = TemporaryFolder()

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        http = OkHttpClient.Builder().retryOnConnectionFailure(false).build()
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun `pairing exchange uppercases code without authorization`() = runTest {
        server.enqueue(MockResponse().setBody("""{"token":"mobile-token"}"""))

        val paired = MobileApiClient(server.url("/"), null, http)
            .exchangePairing("ab12cd34ef56", "Pixel")

        val request = server.takeRequest()
        assertEquals("mobile-token", paired.token)
        assertEquals("/api/mobile/pairings/exchange", request.path)
        assertEquals("POST", request.method)
        assertEquals("application/json, application/problem+json", request.getHeader("Accept"))
        assertTrue(request.getHeader("Content-Type")!!.startsWith("application/json"))
        assertEquals(null, request.getHeader("Authorization"))
        assertEquals(
            """{"code":"AB12CD34EF56","device_name":"Pixel"}""",
            request.body.readUtf8(),
        )
    }

    @Test
    fun `create and complete upload use the mobile contract`() = runTest {
        server.enqueue(MockResponse().setBody(signedUploadJson()))
        server.enqueue(MockResponse().setResponseCode(204))
        val client = MobileApiClient(server.url("/"), "mobile-token", http)

        val signed = client.createUpload(
            CreateUploadRequest(
                clientUploadId = UUID.fromString("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"),
                contentType = "image/jpeg",
                size = 123,
                sha256 = "abc123",
                capturedAt = Instant.parse("2026-08-28T01:02:03Z"),
                capturedAtSource = "photos",
                width = 640,
                height = 480,
            ),
        )
        client.complete(signed.uploadId)

        val create = server.takeRequest()
        assertEquals("POST", create.method)
        assertEquals("application/json, application/problem+json", create.getHeader("Accept"))
        assertTrue(create.getHeader("Content-Type")!!.startsWith("application/json"))
        assertEquals("Bearer mobile-token", create.getHeader("Authorization"))
        assertEquals("/api/mobile/uploads", create.path)
        assertEquals(
            """{"client_upload_id":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","content_type":"image/jpeg","size":123,"sha256":"abc123","captured_at":"2026-08-28T01:02:03Z","captured_at_source":"photos","width":640,"height":480}""",
            create.body.readUtf8(),
        )
        val complete = server.takeRequest()
        assertEquals("/api/mobile/uploads/server-id/complete", complete.path)
        assertEquals("POST", complete.method)
        assertEquals("Bearer mobile-token", complete.getHeader("Authorization"))
        assertEquals("application/json, application/problem+json", complete.getHeader("Accept"))
        assertEquals("{}", complete.body.readUtf8())
    }

    @Test
    fun `signed upload posts fields and photo as multipart form`() = runTest {
        server.enqueue(MockResponse().setResponseCode(204))
        val file = temporaryFolder.newFile("photo.jpg").apply { writeText("photo-body") }

        MultipartUploader(http).upload(
            file,
            SignedUpload("server-id", server.url("/bucket"), mapOf("key" to "inbox/photo", "Content-Type" to "image/jpeg"), Instant.MAX),
        )

        val request = server.takeRequest()
        val body = request.body.readUtf8()
        assertEquals("/bucket", request.path)
        assertTrue(request.getHeader("Content-Type")!!.startsWith("multipart/form-data; boundary="))
        assertTrue(body.contains("name=\"key\"\r\n"))
        assertTrue(body.contains("inbox/photo"))
        assertTrue(body.contains("name=\"file\"; filename=\"photo\""))
        assertTrue(body.contains("photo-body"))
    }

    private fun signedUploadJson() = """
        {
          "upload_id":"server-id",
          "upload_url":"${server.url("/bucket")}",
          "fields":{"key":"inbox/photo","Content-Type":"image/jpeg"},
          "expires_at":"2026-08-28T02:02:03Z"
        }
    """.trimIndent()

    @Test
    fun `server failures preserve problem details and classify retries`() = runTest {
        for ((status, retryable) in listOf(400 to false, 403 to false, 408 to true, 429 to true, 500 to true)) {
            server.enqueue(MockResponse().setResponseCode(status).setBody(
                """{"title":"Invalid upload","status":$status,"code":"invalid_sha256","field":"sha256","request_id":"request-123"}""",
            ))
            val error = try {
                MobileApiClient(server.url("/"), "token", http).complete("upload-id")
                throw AssertionError("Expected server failure")
            } catch (error: MobileApiException) { error }
            val failure = UploadFailure.from(error)
            assertEquals("invalid_sha256", failure.code)
            assertEquals("sha256", failure.field)
            assertEquals("request-123", failure.requestId)
            assertEquals("写真データの確認に失敗しました。もう一度選び直してください。", failure.message)
            assertEquals(retryable, failure.automaticallyRetryable)
            assertEquals(retryable, UploadFailure.from(UploadHttpException(status)).automaticallyRetryable)
        }
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"title":"Unauthorized","status":401,"request_id":"request-401"}"""))
        val unauthorized = UploadFailure.from(try {
            MobileApiClient(server.url("/"), "token", http).complete("upload-id")
            throw AssertionError("Expected server failure")
        } catch (error: MobileApiException) { error })
        assertTrue(unauthorized.needsReconnect)
        assertEquals(false, unauthorized.automaticallyRetryable)
        assertEquals("接続が解除されています。設定から接続し直してください。", unauthorized.message)
        assertEquals("request-401", unauthorized.requestId)
        val outOfMemory = UploadFailure.from(OutOfMemoryError("Failed to allocate"))
        assertEquals(false, outOfMemory.automaticallyRetryable)
        assertEquals("out_of_memory", outOfMemory.code)
        assertEquals("写真が大きすぎて、この端末では処理できませんでした。", outOfMemory.message)
        assertTrue(UploadFailure.from(java.io.IOException("offline")).automaticallyRetryable)
        assertEquals(false, UploadFailure.from(ImagePreparationException("unavailable")).automaticallyRetryable)
    }

    @Test
    fun `pairing failures tell a rejected code, a locked code, an outage and no signal apart`() = runTest {
        suspend fun failure(): Exception = try {
            MobileApiClient(server.url("/"), null, http).exchangePairing("AB12CD34EF56", "Pixel")
            throw AssertionError("Expected pairing to fail")
        } catch (error: Exception) { error }

        server.enqueue(MockResponse().setResponseCode(410).setBody("""{"error":"Pairing code is expired or already used"}"""))
        assertEquals(R.string.pairing_code_rejected, pairingFailureMessage(failure()))
        server.enqueue(MockResponse().setResponseCode(429).setBody("""{"error":"Pairing exchange attempts exceeded"}"""))
        assertEquals(R.string.pairing_locked, pairingFailureMessage(failure()))
        server.enqueue(MockResponse().setResponseCode(503))
        assertEquals(R.string.pairing_server_error, pairingFailureMessage(failure()))
        server.enqueue(MockResponse().setResponseCode(422).setBody("""{"error":"bad"}"""))
        assertEquals(R.string.pairing_failed, pairingFailureMessage(failure()))

        val unreachable = MobileApiClient(server.url("/"), null, http)
        server.shutdown()
        val offline = try {
            unreachable.exchangePairing("AB12CD34EF56", "Pixel")
            throw AssertionError("Expected pairing to fail")
        } catch (error: Exception) { error }
        assertTrue(offline is NetworkUnavailableException)
        assertEquals(R.string.pairing_offline, pairingFailureMessage(offline))
    }
}
