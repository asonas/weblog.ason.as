package com.asonas.weblog.photoinbox

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.io.IOException
import kotlinx.coroutines.CancellationException

/** アプリを閉じた後も、端末にあるだけのメモを通信できる時にサーバーへ送る */
class MemoSyncWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val store = MemoStore.shared(applicationContext)
        if (!store.hasUnsent()) return Result.success()
        val token = Credentials(applicationContext).loadToken() ?: return Result.failure()
        try {
            store.sync(MobileApiClient(UploadWorker.apiBaseUrl(inputData), token))
        } catch (error: Exception) {
            if (error is CancellationException) throw error
            return if (retryable(error)) Result.retry() else Result.failure()
        }
        // 画面の同期が動いている間は sync が何もせず戻るので、残りがあれば後でもう一度
        return if (store.hasUnsent()) Result.retry() else Result.success()
    }

    private fun retryable(error: Exception) = when (error) {
        is MobileApiException -> error.status.let { it == 408 || it == 429 || (it != null && it >= 500) }
        is IOException -> true
        else -> false
    }

    companion object {
        const val UNIQUE_WORK_NAME = "photo-inbox-memos"

        /**
         * 通信できるようになったら送る仕事を予約する。編集のたびに呼んでも、
         * 予約済みなら増やさない（KEEP）。再試行の待ちに後続を連結しないためでもある
         */
        fun schedule(context: Context) {
            val request = OneTimeWorkRequestBuilder<MemoSyncWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(UNIQUE_WORK_NAME, ExistingWorkPolicy.KEEP, request)
        }
    }
}
