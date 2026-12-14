package com.asonas.weblog.photoinbox

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.ListenableWorker
import androidx.work.NetworkType
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.testing.WorkManagerTestInitHelper
import androidx.work.workDataOf
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28])
class MemoSyncWorkerTest {
    private lateinit var context: Context
    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().setExecutor(SynchronousExecutor()).build())
        FakeAndroidKeyStore.install()
        server = MockWebServer()
        server.start(java.net.InetAddress.getByName("127.0.0.1"), 0)
    }

    @After
    fun tearDown() { server.shutdown() }

    @Test
    fun `a memo left unsent is delivered by the worker and the screen sees the receipt`() {
        Credentials(context).saveToken("paired")
        val store = MemoStore.shared(context)
        runBlocking { store.add("閉じる前に書いたメモ") }
        server.enqueue(MockResponse().setBody("""{"id":"remote-1","revision":1,"state":"available","result":"saved"}"""))
        server.enqueue(MockResponse().setBody("""{"memos":[{"id":"remote-1","body":"閉じる前に書いたメモ","revision":1,"updated_at":"2026-10-01"}]}"""))

        val result = runBlocking { worker().doWork() }

        assertEquals(ListenableWorker.Result.success(), result)
        val put = server.takeRequest()
        assertEquals("PUT", put.method)
        assertEquals("/api/mobile/memos/${store.memos.value.single().id}", put.path)
        assertTrue(put.body.readUtf8().contains("閉じる前に書いたメモ"))
        assertEquals("Bearer paired", put.getHeader("Authorization"))
        assertSame(store, MemoStore.shared(context))
        assertEquals(1, MemoStore.shared(context).memos.value.single().revision)
        assertEquals(false, store.hasUnsent())
    }

    @Test
    fun `an unreachable server keeps the memo and asks to be retried`() {
        Credentials(context).saveToken("paired")
        val store = MemoStore.shared(context)
        runBlocking { store.add("圏外で書いたメモ") }
        val url = server.url("/").toString()
        server.shutdown()

        val result = runBlocking {
            TestListenableWorkerBuilder<MemoSyncWorker>(context).setInputData(workDataOf(UploadWorker.KEY_API_BASE_URL to url)).build().doWork()
        }

        assertEquals(ListenableWorker.Result.retry(), result)
        assertTrue(store.hasUnsent())
        assertEquals("圏外で書いたメモ", store.memos.value.single().body)
    }

    @Test
    fun `without a token the worker stops and keeps the memo`() {
        val store = MemoStore.shared(context)
        runBlocking { store.add("未接続で書いたメモ") }

        assertEquals(ListenableWorker.Result.failure(), runBlocking { worker().doWork() })
        assertTrue(store.hasUnsent())
    }

    @Test
    fun `scheduling twice queues one job that waits for a network`() {
        MemoSyncWorker.schedule(context)
        MemoSyncWorker.schedule(context)

        val jobs = WorkManager.getInstance(context).getWorkInfosForUniqueWork(MemoSyncWorker.UNIQUE_WORK_NAME).get()

        assertEquals(1, jobs.size)
        assertEquals(WorkInfo.State.ENQUEUED, jobs.single().state)
        assertEquals(NetworkType.CONNECTED, jobs.single().constraints.requiredNetworkType)
    }

    private fun worker() = TestListenableWorkerBuilder<MemoSyncWorker>(context)
        .setInputData(workDataOf(UploadWorker.KEY_API_BASE_URL to server.url("/").toString()))
        .build()
}
