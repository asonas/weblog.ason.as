package com.asonas.weblog.photoinbox

import java.io.File
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

enum class UploadStage {
    PENDING,
    UPLOADING,
    COMPLETING,
    FAILED,
}

data class UploadItem(
    val clientUploadId: UUID = UUID.randomUUID(),
    val assetUri: String,
    val capturedAt: Instant,
    val capturedAtSource: String = "photos",
    val stage: UploadStage = UploadStage.PENDING,
    val uploadId: String? = null,
    val errorMessage: String? = null,
    val preparedFilePath: String? = null,
    val contentType: String? = null,
    val size: Long? = null,
    val sha256: String? = null,
    val width: Int? = null,
    val height: Int? = null,
    val failure: UploadFailure? = null,
) {
    val shouldAttemptAutomatically: Boolean get() = failure?.automaticallyRetryable ?: true
}

/** 写真セルに出す、キュー内の写真の状態 */
enum class QueueState { WAITING, SENDING, RETRYING, FAILED }

class UploadQueueStore(private val file: File) {
    private val mutex = locks.computeIfAbsent(file.canonicalPath) { Mutex() }
    private val claimed = claims.computeIfAbsent(file.canonicalPath) { ConcurrentHashMap.newKeySet() }
    private val json = Json { prettyPrint = true }

    suspend fun items(): List<UploadItem> = mutex.withLock { load() }

    suspend fun enqueue(newItems: List<UploadItem>) = mutex.withLock {
        val current = load().toMutableList()
        val existing = current.mapTo(mutableSetOf()) { it.assetUri }
        current += newItems.filter { existing.add(it.assetUri) }
        save(current)
    }

    suspend fun update(item: UploadItem) = mutex.withLock {
        val current = load().toMutableList()
        val index = current.indexOfFirst { it.clientUploadId == item.clientUploadId }
        if (index >= 0) {
            current[index] = item
            save(current)
        }
    }

    suspend fun updateStage(
        id: UUID,
        stage: UploadStage,
        uploadId: String? = null,
        errorMessage: String? = null,
    ) = mutex.withLock {
        val current = load().toMutableList()
        val index = current.indexOfFirst { it.clientUploadId == id }
        if (index >= 0) {
            current[index] = current[index].copy(
                stage = stage,
                uploadId = uploadId,
                errorMessage = errorMessage,
            )
            save(current)
        }
    }

    suspend fun remove(id: UUID) = mutex.withLock {
        save(load().filterNot { it.clientUploadId == id })
    }

    /**
     * ワーカーが項目を処理し始める時に呼ぶ。項目が取り消し済みなら null を返す。
     * claim した項目は [cancel] できないので、取り消しと送信が行き違わない
     */
    suspend fun claim(id: UUID): UploadItem? = mutex.withLock {
        val item = load().find { it.clientUploadId == id } ?: return@withLock null
        if (claimed.add(id)) item else null
    }

    fun release(id: UUID) {
        claimed.remove(id)
    }

    /** 送信が始まっている、または complete を呼んだ可能性がある項目 */
    fun isInFlight(item: UploadItem): Boolean = item.clientUploadId in claimed || item.stage == UploadStage.COMPLETING

    fun queueState(item: UploadItem): QueueState = when {
        isInFlight(item) -> QueueState.SENDING
        item.failure?.automaticallyRetryable == true -> QueueState.RETRYING
        item.failure != null -> QueueState.FAILED
        else -> QueueState.WAITING
    }

    /** 送信が始まっていない写真をキューから外す。外せたら true。送信中なら何もせず false */
    suspend fun cancel(assetUri: String): Boolean = mutex.withLock {
        val current = load()
        val item = current.find { it.assetUri == assetUri } ?: return@withLock false
        if (isInFlight(item)) return@withLock false
        item.preparedFilePath?.let { File(it).delete() }
        save(current - item)
        true
    }

    suspend fun updateFailure(id: UUID, failure: UploadFailure) = mutex.withLock {
        save(load().map { if (it.clientUploadId == id) it.copy(stage = UploadStage.FAILED, errorMessage = failure.message, failure = failure) else it })
    }

    suspend fun retry(id: UUID) = mutex.withLock {
        save(load().map { item -> if (item.clientUploadId == id) reset(item) else item })
    }

    /** 自動では再試行されない失敗を、まとめて再送の対象に戻す */
    suspend fun retryAllFailed() = mutex.withLock {
        save(load().map { item -> if (item.failure != null && !item.failure.automaticallyRetryable) reset(item) else item })
    }

    /** 接続し直したので、トークン失効で止まっていた写真を送り直せるようにする */
    suspend fun retryUnauthorized() = mutex.withLock {
        save(load().map { item -> if (item.failure?.needsReconnect == true) reset(item) else item })
    }

    private fun reset(item: UploadItem): UploadItem {
        if (item.clientUploadId in claimed) return item
        val reset = item.failure?.requiresRepreparation == true
        if (reset) item.preparedFilePath?.let { File(it).delete() }
        return item.copy(
            clientUploadId = if (reset) UUID.randomUUID() else item.clientUploadId,
            stage = UploadStage.PENDING, uploadId = null, errorMessage = null, failure = null,
            preparedFilePath = if (reset) null else item.preparedFilePath,
            contentType = if (reset) null else item.contentType,
            size = if (reset) null else item.size,
            sha256 = if (reset) null else item.sha256,
            width = if (reset) null else item.width,
            height = if (reset) null else item.height,
        )
    }

    private fun load(): List<UploadItem> {
        if (!file.exists()) return emptyList()
        return json.decodeFromString<List<StoredUploadItem>>(file.readText())
            .map(StoredUploadItem::toUploadItem)
    }

    private fun save(items: List<UploadItem>) {
        file.parentFile?.mkdirs()
        val temporary = File(file.parentFile, "${file.name}.tmp")
        temporary.writeText(json.encodeToString(items.map(StoredUploadItem::from)))
        if (!temporary.renameTo(file)) {
            temporary.copyTo(file, overwrite = true)
            temporary.delete()
        }
    }

    companion object {
        private val locks = ConcurrentHashMap<String, Mutex>()
        private val claims = ConcurrentHashMap<String, MutableSet<UUID>>()
    }
}

@Serializable
private data class StoredUploadItem(
    val clientUploadId: String,
    val assetUri: String,
    val capturedAt: String,
    val capturedAtSource: String,
    val stage: String,
    val uploadId: String? = null,
    val errorMessage: String? = null,
    val preparedFilePath: String? = null,
    val contentType: String? = null,
    val size: Long? = null,
    val sha256: String? = null,
    val width: Int? = null,
    val height: Int? = null,
    val failure: UploadFailure? = null,
) {
    fun toUploadItem() = UploadItem(
        clientUploadId = UUID.fromString(clientUploadId),
        assetUri = assetUri,
        capturedAt = Instant.parse(capturedAt),
        capturedAtSource = capturedAtSource,
        stage = UploadStage.valueOf(stage),
        uploadId = uploadId,
        errorMessage = errorMessage,
        preparedFilePath = preparedFilePath,
        contentType = contentType,
        size = size,
        sha256 = sha256,
        width = width, height = height, failure = failure,
    )

    companion object {
        fun from(item: UploadItem) = StoredUploadItem(
            clientUploadId = item.clientUploadId.toString(),
            assetUri = item.assetUri,
            capturedAt = item.capturedAt.toString(),
            capturedAtSource = item.capturedAtSource,
            stage = item.stage.name,
            uploadId = item.uploadId,
            errorMessage = item.errorMessage,
            preparedFilePath = item.preparedFilePath,
            contentType = item.contentType,
            size = item.size,
            sha256 = item.sha256,
            width = item.width, height = item.height, failure = item.failure,
        )
    }
}
