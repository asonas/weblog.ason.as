package com.asonas.weblog.photoinbox

import java.io.IOException
import kotlinx.serialization.Serializable

@Serializable
data class UploadFailure(
    val message: String,
    val automaticallyRetryable: Boolean,
    val code: String? = null,
    val field: String? = null,
    val requestId: String? = null,
) {
    /** トークンが失効した。再送しても同じなので、接続し直すまで止める */
    val needsReconnect: Boolean
        get() = code == UNAUTHORIZED

    val requiresRepreparation: Boolean
        get() = code == "invalid_upload_size" || code == "invalid_sha256"

    companion object {
        fun from(error: Throwable): UploadFailure = when (error) {
            is MobileApiException -> if (error.status == 401) UploadFailure(
                message = "接続が解除されています。設定から接続し直してください。",
                automaticallyRetryable = false,
                code = UNAUTHORIZED,
                requestId = error.problem?.requestId,
            ) else UploadFailure(
                message = error.message ?: "写真を送信できませんでした。",
                automaticallyRetryable = retryableStatus(error.status),
                code = error.problem?.code,
                field = error.problem?.field,
                requestId = error.problem?.requestId,
            )
            is UploadHttpException -> UploadFailure("写真データを送信できませんでした。", retryableStatus(error.status))
            is IOException -> UploadFailure("通信できませんでした。接続を確認してください。", true)
            // 何度送り直しても、同じ写真でまた足りなくなる。再試行はしない
            is OutOfMemoryError -> UploadFailure("写真が大きすぎて、この端末では処理できませんでした。", false, "out_of_memory")
            else -> UploadFailure("写真を読み込むか変換することができませんでした。", false)
        }

        const val UNAUTHORIZED = "unauthorized"

        private fun retryableStatus(status: Int?) = status == 408 || status == 429 || (status != null && status >= 500)
    }
}
