package com.asonas.weblog.photoinbox

import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.UUID
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json

@Serializable
enum class TrackingMode {
    @SerialName("moving") MOVING,
    @SerialName("monitoring") MONITORING,
}

@Serializable
enum class ObservationKind {
    @SerialName("location") LOCATION,
    @SerialName("event") EVENT,
}

/** 端末に追記する生ログの1行。iOS と同じ JSON キーを使う */
@Serializable
data class LocationObservation(
    @SerialName("schema_version") val schemaVersion: Int = SCHEMA_VERSION,
    val id: String = UUID.randomUUID().toString(),
    @SerialName("device_id") val deviceId: String,
    val platform: String = "android",
    val kind: ObservationKind,
    @SerialName("recorded_at") @Serializable(with = InstantSerializer::class) val recordedAt: Instant,
    // 端末が観測を受け取った時刻。バッチ配信の位置は取得から遅れて届く
    @SerialName("received_at") @Serializable(with = InstantSerializer::class) val receivedAt: Instant? = null,
    @SerialName("time_zone") val timeZone: String,
    @SerialName("utc_offset_seconds") val utcOffsetSeconds: Int,
    val latitude: Double? = null,
    val longitude: Double? = null,
    @SerialName("horizontal_accuracy_m") val horizontalAccuracyM: Double? = null,
    @SerialName("altitude_m") val altitudeM: Double? = null,
    @SerialName("speed_mps") val speedMps: Double? = null,
    @SerialName("course_deg") val courseDeg: Double? = null,
    val source: String? = null,
    @SerialName("tracking_mode") val trackingMode: TrackingMode? = null,
    val motion: String? = null,
    @SerialName("low_power_mode") val lowPowerMode: Boolean,
    @SerialName("battery_level") val batteryLevel: Double? = null,
    val event: String? = null,
    val detail: String? = null,
) {
    /** 取得時の現地日付。`2026-12-06` という形式を返す */
    val dayKey: String
        get() = dayKey(recordedAt, runCatching { ZoneId.of(timeZone) }.getOrElse { java.time.ZoneOffset.ofTotalSeconds(utcOffsetSeconds) })

    val hasCoordinate get() = latitude != null && longitude != null

    companion object {
        const val SCHEMA_VERSION = 1

        fun dayKey(instant: Instant, zone: ZoneId): String = instant.atZone(zone).toLocalDate().toString()

        fun create(deviceId: String, kind: ObservationKind, recordedAt: Instant, zone: ZoneId, lowPowerMode: Boolean) =
            LocationObservation(
                deviceId = deviceId,
                kind = kind,
                recordedAt = recordedAt.truncatedTo(ChronoUnit.MILLIS),
                timeZone = zone.id,
                utcOffsetSeconds = zone.rules.getOffset(recordedAt).totalSeconds,
                lowPowerMode = lowPowerMode,
            )

        val json = Json {
            ignoreUnknownKeys = true
            encodeDefaults = true
            explicitNulls = false
        }
    }
}

/** 2026-12-06T01:02:03.456Z という形式で読み書きする */
object InstantSerializer : KSerializer<Instant> {
    override val descriptor = PrimitiveSerialDescriptor("Instant", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: Instant) = encoder.encodeString(value.toString())
    override fun deserialize(decoder: Decoder): Instant = Instant.parse(decoder.decodeString())
}
