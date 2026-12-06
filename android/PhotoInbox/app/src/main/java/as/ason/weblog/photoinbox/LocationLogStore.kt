package com.asonas.weblog.photoinbox

import java.io.File
import java.io.RandomAccessFile
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/** 観測を取得時の現地日付ごとの JSONL に追記する。加工結果は保存しない */
class LocationLogStore(val directory: File) {
    private val changes = MutableStateFlow(0)
    /** 観測を書くたびに増える。画面の再読み込みのきっかけに使う */
    val revision = changes.asStateFlow()

    fun file(day: String) = File(directory, "$day.jsonl")

    /** ファイルに書けなかった観測。次の追記で書き出す */
    private val pending = mutableListOf<LocationObservation>()

    /** 書けなかった時は false を返し、観測は `pending` に残す */
    @Synchronized
    fun append(observation: LocationObservation): Boolean {
        pending += observation
        return try {
            while (pending.isNotEmpty()) {
                write(pending.first())
                pending.removeAt(0)
            }
            true
        } catch (_: java.io.IOException) {
            false
        } finally {
            changes.value += 1
        }
    }

    private fun write(observation: LocationObservation) {
        directory.mkdirs()
        val file = file(observation.dayKey)
        var line = LocationObservation.json.encodeToString(LocationObservation.serializer(), observation) + "\n"
        RandomAccessFile(file, "rw").use { output ->
            val length = output.length()
            if (length > 0) {
                output.seek(length - 1)
                // 追記の途中で終了した行に続けて書くと、次の行も読めなくなる
                if (output.read() != '\n'.code) line = "\n$line"
            }
            output.seek(length)
            output.write(line.toByteArray())
            output.fd.sync()
        }
    }

    /** 指定日の観測を時刻順に返す。読めない行は読み飛ばす */
    @Synchronized
    fun observations(day: String): List<LocationObservation> {
        val file = file(day)
        val written = if (file.exists()) {
            file.readLines().mapNotNull { line ->
                runCatching { LocationObservation.json.decodeFromString(LocationObservation.serializer(), line) }.getOrNull()
            }
        } else {
            emptyList()
        }
        return (written + pending.filter { it.dayKey == day }).sortedBy { it.recordedAt }
    }

    /** `day` より前の観測を、位置か記録の開始・停止がある日まで遡って返す。日付をまたいで続く記録オフや滞在を知るために使う */
    @Synchronized
    fun observationsBefore(day: String, limit: Int = 14): List<LocationObservation> {
        val days = ((directory.list()?.filter { it.endsWith(".jsonl") }?.map { it.removeSuffix(".jsonl") } ?: emptyList()) + pending.map { it.dayKey }).toSet()
        var result = emptyList<LocationObservation>()
        for (earlier in days.filter { it < day }.sortedDescending().take(limit)) {
            val observations = observations(earlier)
            result = observations + result
            if (observations.any { it.kind == ObservationKind.LOCATION || it.event == "recording_started" || it.event == "recording_stopped" }) break
        }
        return result
    }

    /** ファイルに書けずメモリに保持している観測があるか */
    @Synchronized
    fun hasPending() = pending.isNotEmpty()

    @Synchronized
    fun delete(day: String) {
        pending.removeAll { it.dayKey == day }
        file(day).delete()
        changes.value += 1
    }

    companion object {
        @Volatile private var shared: LocationLogStore? = null

        /** サービスと画面が同じファイルに書くので、プロセスで1つだけ使う */
        fun shared(context: android.content.Context): LocationLogStore =
            shared ?: synchronized(this) {
                shared ?: LocationLogStore(File(context.noBackupFilesDir, "location-log")).also { shared = it }
            }
    }
}
