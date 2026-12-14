package com.asonas.weblog.photoinbox

import android.content.Context
import android.net.Uri
import android.graphics.BitmapFactory
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.coroutines.CancellationException
import java.io.File
import okhttp3.HttpUrl.Companion.toHttpUrl

class UploadWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val store = queueStore(applicationContext)
        val items = store.items().filter { it.shouldAttemptAutomatically }
        if (items.isEmpty()) return Result.success()
        val token = Credentials(applicationContext).loadToken() ?: return Result.failure()
        val api = MobileApiClient(apiBaseUrl(inputData), token)
        var failed = false
        for (queued in items) {
            // 一覧を読んだ後に、作者が取り消した写真は送らない
            val item = store.claim(queued.clientUploadId) ?: continue
            setProgress(workDataOf("updated_at" to System.nanoTime()))
            try {
                process(item, store, api)
            } catch (error: Throwable) {
                // メモリ不足だけは記録して次の写真へ進む。それ以外の Error は握りつぶさない
                if (error is CancellationException || (error is Error && error !is OutOfMemoryError)) throw error
                val failure = UploadFailure.from(error)
                store.updateFailure(item.clientUploadId, failure)
                failed = failed || failure.automaticallyRetryable
            } finally {
                store.release(item.clientUploadId)
            }
            setProgress(workDataOf("updated_at" to System.nanoTime()))
        }
        return if (failed) Result.retry() else Result.success()
    }

    private suspend fun process(
        original: UploadItem,
        store: UploadQueueStore,
        api: MobileApiClient,
    ) {
        if (original.stage == UploadStage.COMPLETING && original.uploadId != null) {
            api.complete(original.uploadId)
            finish(original, store, original.preparedFilePath?.let(::File))
            return
        }
        val prepared = restoredPhoto(original) ?: ImagePreparer(applicationContext).prepare(
            Uri.parse(original.assetUri),
            preparedDirectory(applicationContext),
            original.clientUploadId,
        ).also { photo ->
            store.update(
                original.copy(
                    preparedFilePath = photo.file.path,
                    contentType = photo.contentType,
                    size = photo.size,
                    sha256 = photo.sha256,
                    width = photo.width,
                    height = photo.height,
                ),
            )
        }
        val signed = api.createUpload(
            CreateUploadRequest(
                clientUploadId = original.clientUploadId,
                contentType = prepared.contentType,
                size = prepared.size,
                sha256 = prepared.sha256,
                capturedAt = original.capturedAt,
                capturedAtSource = original.capturedAtSource,
                width = prepared.width,
                height = prepared.height,
            ),
        )
        store.updateStage(original.clientUploadId, UploadStage.UPLOADING, signed.uploadId)
        MultipartUploader().upload(prepared.file, signed)
        store.updateStage(original.clientUploadId, UploadStage.COMPLETING, signed.uploadId)
        api.complete(signed.uploadId)
        finish(original, store, prepared.file)
    }

    private suspend fun finish(item: UploadItem, store: UploadQueueStore, preparedFile: File?) {
        PhotoSelectionStore(applicationContext).markUploaded(item.assetUri)
        preparedFile?.delete()
        store.remove(item.clientUploadId)
    }

    private fun restoredPhoto(item: UploadItem): PreparedPhoto? {
        val file = item.preparedFilePath?.let(::File) ?: return null
        if (!file.exists()) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        if (item.width == null || item.height == null) BitmapFactory.decodeFile(file.path, bounds)
        return PreparedPhoto(
            file,
            item.contentType ?: return null,
            item.size ?: return null,
            item.sha256 ?: return null,
            item.width ?: bounds.outWidth.takeIf { it > 0 },
            item.height ?: bounds.outHeight.takeIf { it > 0 },
        )
    }

    companion object {
        const val UNIQUE_WORK_NAME = "photo-inbox-uploads"
        const val API_BASE_URL = "https://weblog.ason.as/"
        /** テストが接続先を差し替えるための入力。本番では指定しない */
        const val KEY_API_BASE_URL = "api_base_url"

        fun apiBaseUrl(data: Data) = (data.getString(KEY_API_BASE_URL) ?: API_BASE_URL).toHttpUrl()

        /** 送信の仕事を予約する。ポリシーは呼び出し側が、再試行の待ちとの関係を見て選ぶ */
        fun schedule(context: Context, policy: ExistingWorkPolicy) {
            val request = OneTimeWorkRequestBuilder<UploadWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(UNIQUE_WORK_NAME, policy, request)
        }

        fun queueStore(context: Context) = UploadQueueStore(File(context.filesDir, "PhotoInbox/queue.json"))
        fun preparedDirectory(context: Context) = File(context.filesDir, "PhotoInbox/prepared")
    }
}
