package com.asonas.weblog.photoinbox

import android.content.Context
import android.util.AtomicFile
import java.io.File
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

@Serializable
data class LocalMemo(
    val id: String = UUID.randomUUID().toString(),
    val remoteId: String? = null,
    val body: String = "",
    val savedBody: String = "",
    val revision: Int = 0,
    val updatedAt: String = Instant.now().toString(),
    val flight: MemoOperation? = null,
) {
    val serverId get() = remoteId ?: id
    val needsSave get() = body != savedBody

    /** サーバーに一度も届いていない。空のままなら、送るものも残すものもない */
    val isBlankDraft get() = remoteId == null && revision == 0 && body.isEmpty() && flight == null
}

@Serializable
data class MemoOperation(val operationId: String = UUID.randomUUID().toString(), val expectedRevision: Int, val body: String, val deleting: Boolean = false)

@Serializable
data class MemoReceipt(val id: String, val revision: Int, val state: String, val result: String)

@Serializable
data class RemoteMemo(val id: String, val body: String, val revision: Int, @SerialName("updated_at") val updatedAt: String)

@Serializable
data class MemoListResponse(val memos: List<RemoteMemo>)

class MemoStore(file: File) {
    private val file = AtomicFile(file)
    private val mutex = Mutex()
    private val syncMutex = Mutex()
    private val values = MutableStateFlow<List<LocalMemo>>(emptyList())
    val memos = values.asStateFlow()
    private var notice: String = ""
    private var loadFailure: Exception? = null

    /** 競合で別メモとして保存したことの知らせ。一度見せたら消す */
    fun takeNotice(): String = notice.also { notice = "" }

    /** 端末にはあるが、まだサーバーに届いていないメモがあるか */
    fun hasUnsent(): Boolean = values.value.any { it.needsSave || it.flight != null }

    init {
        try {
            if (this.file.baseFile.exists()) values.value = Json.decodeFromString<List<LocalMemo>>(this.file.readFully().decodeToString()).filterNot { it.isBlankDraft }
        } catch (error: Exception) { loadFailure = error }
    }

    private suspend fun change(update: (List<LocalMemo>) -> List<LocalMemo>) = mutex.withLock {
        loadFailure?.let { throw it }
        val next = update(values.value)
        // 画面が閉じられても書き込みと状態の更新は最後まで行う（ファイルとメモリを食い違わせない）
        withContext(Dispatchers.IO + NonCancellable) {
            file.baseFile.parentFile?.mkdirs()
            val output = file.startWrite()
            try { output.write(Json.encodeToString(next).toByteArray()); file.finishWrite(output) }
            catch (error: Exception) { file.failWrite(output); throw error }
            values.value = next
        }
    }

    suspend fun add(body: String = ""): String {
        val memo = LocalMemo(body = body)
        change { listOf(memo) + it }
        return memo.id
    }

    suspend fun edit(id: String, body: String, previousBody: String): String {
        var result = id
        change { rows ->
            val memo = rows.find { it.id == id }
            if (memo == null || memo.body != previousBody || memo.flight?.deleting == true) {
                val copy = LocalMemo(body = body)
                result = copy.id
                listOf(copy) + rows
            } else rows.map { if (it.id == id) it.copy(body = body, updatedAt = Instant.now().toString()) else it }
        }
        return result
    }

    /** 何も入力しないまま閉じた新規メモを消す */
    suspend fun discardEmpty(id: String) {
        if (values.value.none { it.id == id && it.isBlankDraft }) return
        change { rows -> rows.filterNot { it.id == id && it.isBlankDraft } }
    }

    suspend fun sync(api: MobileApiClient) {
        if (!syncMutex.tryLock()) return
        try {
            loadFailure?.let { throw it }
            for (item in values.value) {
                if (!item.needsSave && item.flight == null) continue
                if (item.body.toByteArray().size > 512 * 1024) throw MemoProblem("本文が512 KiBを超えています。端末には保存されています。")
                val flight = item.flight ?: MemoOperation(expectedRevision = item.revision, body = item.body)
                change { rows -> rows.map { if (it.id == item.id) it.copy(flight = flight) else it } }
                val receipt = try { api.saveMemo(item.serverId, flight) }
                catch (error: MobileApiException) {
                    if (error.status == 409 && flight.deleting) change { rows -> rows.map { if (it.id == item.id) it.copy(flight = null) else it } }
                    throw error
                }
                change { rows ->
                    if (flight.deleting) rows.filterNot { it.id == item.id }
                    else rows.map { if (it.id == item.id) it.copy(remoteId = receipt.id, revision = receipt.revision, savedBody = flight.body, flight = null) else it }
                }
                if (receipt.result == "preserved_as_new") notice = "別の編集があったため、新しいメモとして保存しました。"
            }
            val remote = api.memos()
            change { rows ->
                val kept = rows.filter { it.needsSave || it.flight != null || it.revision == 0 && it.remoteId == null || remote.any { other -> other.id == it.serverId } }.map { memo ->
                    val match = remote.find { it.id == memo.serverId }
                    if (memo.needsSave || memo.flight != null || match == null) memo
                    else memo.copy(body = match.body, savedBody = match.body, revision = match.revision, updatedAt = match.updatedAt)
                }
                (kept + remote.filter { server -> kept.none { it.serverId == server.id } }.map { LocalMemo(id = it.id, body = it.body, savedBody = it.body, revision = it.revision, updatedAt = it.updatedAt) }).sortedByDescending { it.updatedAt }
            }
        } finally { syncMutex.unlock() }
    }

    suspend fun delete(id: String, api: MobileApiClient) {
        if (values.value.any { it.id == id && it.isBlankDraft }) return discardEmpty(id)
        sync(api)
        change { rows -> rows.map {
            if (it.id != id) it else {
                if (it.needsSave || it.flight != null) throw MemoProblem("メモの保存を確認してから削除してください。")
                it.copy(flight = MemoOperation(expectedRevision = it.revision, body = "", deleting = true))
            }
        } }
        sync(api)
    }

    companion object {
        private val stores = ConcurrentHashMap<String, MemoStore>()

        /**
         * 画面とバックグラウンドの同期が同じメモを同じ状態で扱うための、プロセスで1つのストア。
         * 別々のインスタンスで同じファイルを書くと、互いの更新を上書きする
         */
        fun shared(context: Context): MemoStore {
            val file = File(context.noBackupFilesDir, "inbox-memos.json")
            return stores.computeIfAbsent(file.canonicalPath) { MemoStore(file) }
        }
    }
}

/** 作者に見せるための日本語の文面を持つ、アプリ自身が投げる失敗 */
class MemoProblem(message: String) : Exception(message)

/** 状態行に出す文面。例外の生のメッセージは見せない */
fun memoErrorMessage(error: Exception): String = when {
    error is MobileApiException && error.status == 401 -> "接続が解除されています。設定を確認してください。メモは端末に保持しています。"
    error is NetworkUnavailableException -> "オフラインです。端末に保存済み・送信待ちです。"
    error is MobileApiException && error.status != null -> "${error.message}入力した文章は端末に保持しています。"
    error is MemoProblem -> error.message.orEmpty()
    else -> "保存を確認できません。入力した文章を保持しています。"
}
