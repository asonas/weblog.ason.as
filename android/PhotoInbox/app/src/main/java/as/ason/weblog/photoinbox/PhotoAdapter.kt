package com.asonas.weblog.photoinbox

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.util.LruCache
import android.util.Size
import android.view.LayoutInflater
import android.view.ViewGroup
import android.widget.TextView
import androidx.core.view.ViewCompat
import com.asonas.weblog.photoinbox.databinding.ItemPhotoDayBinding
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import androidx.lifecycle.LifecycleCoroutineScope
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.RecyclerView
import com.asonas.weblog.photoinbox.databinding.ItemPhotoBinding
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class PhotoAdapter(
    private val context: Context,
    private val scope: LifecycleCoroutineScope,
    private val status: (String) -> PhotoSelectionStatus,
    private val queueState: (String) -> QueueState?,
    private val failure: (String) -> UploadFailure?,
    private val isSending: () -> Boolean,
    private val toggle: (String) -> Unit,
) : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
    /** 行の見た目を決める状態。変わった行だけを描き直すために、送信時点の値を持つ */
    private data class PhotoState(val status: PhotoSelectionStatus, val queue: QueueState?, val failure: String?, val locked: Boolean)

    private sealed interface Row {
        data class Day(val date: LocalDate) : Row
        data class Photo(val photo: LibraryPhoto, val state: PhotoState) : Row
    }
    private var rows: List<Row> = emptyList()

    /** 戻ってきた写真を読み込み直さないための、メモリの1/8までのサムネイルの置き場 */
    private val thumbnails = object : LruCache<String, Bitmap>(minOf(Runtime.getRuntime().maxMemory() / 8, 48L * 1024 * 1024).toInt()) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }

    private fun snapshot(photo: LibraryPhoto): PhotoState {
        val uri = photo.uri.toString()
        val queue = queueState(uri)
        // 失敗・再試行待ちのセルは、送信中の間だけ押せない。送信の開始と終了で描き直す
        val locked = (queue == QueueState.FAILED || queue == QueueState.RETRYING) && isSending()
        return PhotoState(status(uri), queue, failure(uri)?.message, locked)
    }

    fun submitList(values: List<LibraryPhoto>) {
        val previous = rows
        val next: List<Row> = values.groupBy { it.capturedAt.atZone(ZoneId.systemDefault()).toLocalDate() }
            .toSortedMap(reverseOrder())
            .flatMap { (date, photos) ->
                listOf<Row>(Row.Day(date)) + photos.sortedByDescending { it.capturedAt }.map { Row.Photo(it, snapshot(it)) }
            }
        val diff = DiffUtil.calculateDiff(object : DiffUtil.Callback() {
            override fun getOldListSize() = previous.size
            override fun getNewListSize() = next.size
            override fun areItemsTheSame(oldPosition: Int, newPosition: Int): Boolean {
                val old = previous[oldPosition]
                val new = next[newPosition]
                return (old is Row.Day && new is Row.Day && old.date == new.date) ||
                    (old is Row.Photo && new is Row.Photo && old.photo.uri == new.photo.uri)
            }
            override fun areContentsTheSame(oldPosition: Int, newPosition: Int) = previous[oldPosition] == next[newPosition]
        })
        rows = next
        diff.dispatchUpdatesTo(this)
    }

    private fun refreshSnapshot(position: Int) {
        val row = rows.getOrNull(position) as? Row.Photo ?: return
        rows = rows.toMutableList().also { it[position] = row.copy(state = snapshot(row.photo)) }
    }

    fun isDayHeader(position: Int): Boolean = rows[position] is Row.Day

    override fun getItemViewType(position: Int): Int = if (isDayHeader(position)) 1 else 0

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): RecyclerView.ViewHolder {
        if (viewType == 1) {
            val binding = ItemPhotoDayBinding.inflate(LayoutInflater.from(parent.context), parent, false)
            return DayViewHolder(binding.root)
        }
        val binding = ItemPhotoBinding.inflate(LayoutInflater.from(parent.context), parent, false)
        binding.root.layoutParams.width = ViewGroup.LayoutParams.MATCH_PARENT
        return PhotoViewHolder(binding, parent as RecyclerView)
    }

    override fun getItemCount(): Int = rows.size

    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
        when (val row = rows[position]) {
            is Row.Day -> (holder as DayViewHolder).bind(row.date)
            is Row.Photo -> (holder as PhotoViewHolder).bind(row.photo)
        }
    }

    private class DayViewHolder(private val label: TextView) : RecyclerView.ViewHolder(label) {
        init { ViewCompat.setAccessibilityHeading(label, true) }

        fun bind(date: LocalDate) {
            label.text = date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.LONG))
        }
    }

    override fun onViewRecycled(holder: RecyclerView.ViewHolder) {
        (holder as? PhotoViewHolder)?.cancelLoading()
    }

    inner class PhotoViewHolder(private val binding: ItemPhotoBinding, private val grid: RecyclerView) : RecyclerView.ViewHolder(binding.root) {
        private var loading: Job? = null

        fun cancelLoading() { loading?.cancel() }

        fun bind(photo: LibraryPhoto) {
            val columns = (grid.layoutManager as androidx.recyclerview.widget.GridLayoutManager).spanCount
            val width = grid.width.takeIf { it > 0 } ?: grid.measuredWidth
            val margins = binding.root.layoutParams as ViewGroup.MarginLayoutParams
            binding.root.layoutParams.height = maxOf(1, (width - grid.paddingLeft - grid.paddingRight) / columns - margins.leftMargin - margins.rightMargin)
            val uri = photo.uri.toString()
            binding.photo.tag = uri
            binding.photo.setImageDrawable(null)
            renderStatus(uri)
            val time = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault()).format(photo.capturedAt)
            binding.root.contentDescription = "$time の写真、${failure(uri)?.message ?: binding.status.text}"
            binding.root.setOnClickListener {
                toggle(uri)
                refreshSnapshot(bindingAdapterPosition)
                renderStatus(uri)
                binding.root.contentDescription = "$time の写真、${failure(uri)?.message ?: binding.status.text}"
            }
            loading?.cancel()
            val cached = thumbnails.get(uri)
            if (cached != null) {
                binding.photo.setImageBitmap(cached)
            } else {
                loading = scope.launch {
                    // 読み込みが途中で不要になっても、できた分は次に使えるよう置いておく
                    val bitmap = withContext(Dispatchers.IO) { thumbnail(photo)?.also { thumbnails.put(uri, it) } }
                    if (binding.photo.tag == uri) binding.photo.setImageBitmap(bitmap)
                }
            }
        }

        private fun renderStatus(uri: String) {
            if (status(uri) != PhotoSelectionStatus.UPLOADED) {
                when (queueState(uri)) {
                    QueueState.WAITING -> {
                        binding.status.setText(R.string.queue_waiting)
                        binding.photo.alpha = 1f
                        binding.root.isEnabled = true
                        return
                    }
                    QueueState.SENDING -> {
                        binding.status.setText(R.string.sending)
                        binding.photo.alpha = 0.55f
                        binding.root.isEnabled = false
                        return
                    }
                    QueueState.RETRYING -> {
                        binding.status.setText(R.string.badge_retrying)
                        binding.photo.alpha = 0.55f
                        binding.root.isEnabled = !isSending()
                        return
                    }
                    QueueState.FAILED -> {
                        binding.status.setText(R.string.badge_failed)
                        binding.photo.alpha = 0.55f
                        binding.root.isEnabled = !isSending()
                        return
                    }
                    null -> Unit
                }
            }
            when (status(uri)) {
                PhotoSelectionStatus.SELECTED -> {
                    binding.status.setText(R.string.selected)
                    binding.photo.alpha = 1f
                    binding.root.isEnabled = true
                }
                PhotoSelectionStatus.EXCLUDED -> {
                    binding.status.setText(R.string.excluded)
                    binding.photo.alpha = 0.55f
                    binding.root.isEnabled = true
                }
                PhotoSelectionStatus.UPLOADED -> {
                    binding.status.setText(R.string.uploaded)
                    binding.photo.alpha = 0.55f
                    binding.root.isEnabled = false
                }
            }
        }

        /** 消された写真や読めない写真は、空のままにする。アプリは止めない */
        private fun thumbnail(photo: LibraryPhoto): Bitmap? = try {
            if (Build.VERSION.SDK_INT >= 29) {
                context.contentResolver.loadThumbnail(photo.uri, Size(THUMBNAIL, THUMBNAIL), null)
            } else {
                // 元の大きさのまま読むと、1枚で数十MBになる
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                context.contentResolver.openInputStream(photo.uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
                var sample = 1
                while (bounds.outWidth / (sample * 2) >= THUMBNAIL && bounds.outHeight / (sample * 2) >= THUMBNAIL) sample *= 2
                context.contentResolver.openInputStream(photo.uri)?.use {
                    BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
                }
            }
        } catch (error: Exception) {
            if (error is CancellationException) throw error
            null
        }
    }

    private companion object {
        const val THUMBNAIL = 360
    }
}
