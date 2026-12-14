package com.asonas.weblog.photoinbox

import android.Manifest
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.LayoutInflater
import android.widget.Toast
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.GridLayoutManager
import androidx.work.ExistingWorkPolicy
import androidx.work.WorkInfo
import androidx.work.WorkManager
import com.asonas.weblog.photoinbox.databinding.ActivityMainBinding
import com.asonas.weblog.photoinbox.databinding.DialogPairingBinding
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrl

class MainActivity : ComponentActivity() {
    private lateinit var binding: ActivityMainBinding
    private lateinit var selection: PhotoSelectionStore
    private var photos: List<LibraryPhoto> = emptyList()
    private lateinit var adapter: PhotoAdapter
    private var failures: Map<String, UploadFailure> = emptyMap()
    private var failedItems: List<UploadItem> = emptyList()
    private var queueStates: Map<String, QueueState> = emptyMap()
    private var pendingCount = 0
    private var isSending = false
    private val permission = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { grants ->
        if (grants.values.any { it }) loadPhotos() else renderPermissionRequired()
    }
    private lateinit var memoPanel: MemoPanel
    private lateinit var recordPanel: RecordPanel
    private lateinit var pageViews: List<View>
    private lateinit var tabButtons: List<Button>
    private var currentTab = TAB_PHOTOS

    /** 写真以外のタブでは、戻るで写真タブへ。メモ編集中はまず一覧へ */
    private val backToPhotos = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            if (currentTab == TAB_MEMO && memoPanel.closeEditor()) return
            showTab(TAB_PHOTOS)
        }
    }

    private fun showTab(index: Int) {
        currentTab = index
        pageViews.forEachIndexed { position, page -> page.visibility = if (position == index) View.VISIBLE else View.GONE }
        tabButtons.forEachIndexed { position, button ->
            val selected = position == index
            button.isSelected = selected
            button.setBackgroundColor(if (selected) SELECTED_TAB_COLOR else TAB_COLOR)
            button.typeface = if (selected) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
            ViewCompat.setStateDescription(button, if (selected) getString(R.string.tab_selected) else null)
        }
        backToPhotos.isEnabled = index != TAB_PHOTOS
        if (index == TAB_RECORD) recordPanel.onShown()
    }

    private fun handleIntent(intent: Intent?) {
        if (intent?.getStringExtra(EXTRA_OPEN_TAB) == OPEN_RECORD) showTab(TAB_RECORD)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt(STATE_TAB, currentTab)
        memoPanel.editingId?.let { outState.putString(STATE_MEMO, it) }
        outState.putString(STATE_RECORD_DAY, recordPanel.shownDay)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        binding = ActivityMainBinding.inflate(layoutInflater)
        memoPanel = MemoPanel(this) { showPairing() }.apply { visibility = View.GONE }
        recordPanel = RecordPanel(this).apply { visibility = View.GONE }
        pageViews = listOf(binding.root, memoPanel, recordPanel)
        val pages = FrameLayout(this).apply {
            addView(binding.root)
            addView(memoPanel, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
            addView(recordPanel, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        }
        val tabs = LinearLayout(this)
        tabButtons = listOf("写真", "メモ", "記録").mapIndexed { index, label ->
            Button(this).apply {
                text = label
                setTextColor(Color.WHITE)
                setOnClickListener { showTab(index) }
            }.also { tabs.addView(it, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)) }
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(pages, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
            addView(tabs)
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(root)
        ViewCompat.requestApplyInsets(root)
        selection = PhotoSelectionStore(this)
        adapter = PhotoAdapter(this, lifecycleScope, selection::status, { queueStates[it] }, { failures[it] }, { isSending }) {
            when (queueStates[it]) {
                QueueState.FAILED, QueueState.RETRYING -> showFailure(it)
                QueueState.WAITING -> takeOutOfQueue(it)
                QueueState.SENDING -> Toast.makeText(this, R.string.cancel_unavailable, Toast.LENGTH_SHORT).show()
                null -> {
                    selection.toggle(it)
                    renderSelectionCount()
                }
            }
        }
        binding.photoGrid.layoutManager = GridLayoutManager(this, 3).apply {
            spanSizeLookup = object : GridLayoutManager.SpanSizeLookup() {
                override fun getSpanSize(position: Int): Int = if (adapter.isDayHeader(position)) spanCount else 1
            }
        }
        binding.photoGrid.adapter = adapter
        binding.photoGrid.addOnLayoutChangeListener { view, _, _, _, _, oldLeft, _, oldRight, _ ->
            val grid = binding.photoGrid.layoutManager as GridLayoutManager
            val columns = maxOf(1, (view.width / (112 * resources.displayMetrics.density)).toInt())
            if (grid.spanCount != columns || view.width != oldRight - oldLeft) {
                grid.spanCount = columns
                adapter.notifyItemRangeChanged(0, adapter.itemCount)
            }
        }
        binding.permissionSettingsButton.setOnClickListener { openAppSettings() }
        binding.partialAccessButton.setOnClickListener { permission.launch(photoPermissions()) }
        binding.settingsButton.setOnClickListener { showPairing() }
        binding.connectHint.setOnClickListener { showPairing() }
        binding.sendButton.setOnClickListener { enqueueSelected() }
        binding.failureButton.setOnClickListener { showFailures() }
        WorkManager.getInstance(this).getWorkInfosForUniqueWorkLiveData(UploadWorker.UNIQUE_WORK_NAME)
            .observe(this) { work ->
                isSending = work.any { it.state == WorkInfo.State.RUNNING }
                loadPhotos()
            }
        onBackPressedDispatcher.addCallback(this, backToPhotos)
        savedInstanceState?.getString(STATE_RECORD_DAY)?.let(recordPanel::showDay)
        savedInstanceState?.getString(STATE_MEMO)?.let(memoPanel::restoreEditor)
        showTab(savedInstanceState?.getInt(STATE_TAB, TAB_PHOTOS) ?: TAB_PHOTOS)
        // 回転などで作り直す時の intent は起動時のままなので、通知から開いた最初の1回だけ見る
        if (savedInstanceState == null) handleIntent(intent)
        ensurePermission()
        UploadWorker.schedule(this, ExistingWorkPolicy.KEEP)
    }

    override fun onResume() {
        super.onResume()
        if (::selection.isInitialized && hasPhotoPermission()) loadPhotos()
    }

    private fun ensurePermission() {
        if (hasPhotoPermission()) loadPhotos() else permission.launch(photoPermissions())
    }

    private var loading: Job? = null

    /** 読み込みの要求が重なったら、古いものは捨てて最新の1回だけ反映する */
    private fun loadPhotos() {
        if (!hasPhotoPermission()) {
            renderPermissionRequired()
            return
        }
        loading?.cancel()
        loading = lifecycleScope.launch {
            photos = withContext(Dispatchers.IO) { PhotoRepository(this@MainActivity).loadRecentPhotos() }
            selection.updatePhotos(photos)
            val queueStore = UploadWorker.queueStore(this@MainActivity)
            val queue = queueStore.items()
            pendingCount = queue.size
            failures = queue.mapNotNull { item -> item.failure?.let { item.assetUri to it } }.toMap()
            queueStates = queue.associate { it.assetUri to queueStore.queueState(it) }
            failedItems = queue.filter { queueStates[it.assetUri] == QueueState.FAILED }.sortedByDescending { it.capturedAt }
            adapter.submitList(photos)
            binding.photoGrid.visibility = android.view.View.VISIBLE
            binding.permissionSettingsButton.visibility = View.GONE
            binding.partialAccessBar.visibility = if (hasPartialPhotoAccess()) View.VISIBLE else View.GONE
            binding.emptyMessage.visibility = if (photos.isEmpty()) android.view.View.VISIBLE else android.view.View.GONE
            if (photos.isEmpty()) binding.emptyMessage.setText(R.string.no_recent_photos)
            renderSelectionCount()
        }
    }

    /** 待機中の写真は、タップでキューから外して送らない。送信が始まっていれば外せない */
    private fun takeOutOfQueue(uri: String) {
        lifecycleScope.launch {
            if (UploadWorker.queueStore(this@MainActivity).cancel(uri)) {
                selection.exclude(uri)
            } else {
                Toast.makeText(this@MainActivity, R.string.cancel_unavailable, Toast.LENGTH_SHORT).show()
            }
            loadPhotos()
        }
    }

    private fun enqueueSelected() {
        if (isSending) return
        val selected = selection.selectedUris()
        val items = photos.filter { it.uri.toString() in selected }.map {
            UploadItem(assetUri = it.uri.toString(), capturedAt = it.capturedAt, capturedAtSource = it.capturedAtSource)
        }
        lifecycleScope.launch {
            UploadWorker.queueStore(this@MainActivity).enqueue(items)
            runUploadsNow()
            loadPhotos()
            Toast.makeText(this@MainActivity, getString(R.string.queued_photos, items.size), Toast.LENGTH_SHORT).show()
        }
    }

    /**
     * 作者の操作で今すぐ送る。待機中の再試行（backoff）の後ろに連結せず、置き換えて始める。
     * 送信中のワーカーは止めず、その後ろに続ける
     */
    private fun runUploadsNow() {
        UploadWorker.schedule(this, if (isSending) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.REPLACE)
    }

    private fun showPairing() {
        val dialogBinding = DialogPairingBinding.inflate(LayoutInflater.from(this))
        val credentials = Credentials(this)
        val connected = credentials.loadToken() != null
        dialogBinding.pairingStatus.text = getString(if (connected) R.string.connected else R.string.not_connected) + "（${UploadWorker.API_BASE_URL.toHttpUrl().host}）"
        val dialog = AlertDialog.Builder(this)
            .setTitle(R.string.pairing_title)
            .setView(dialogBinding.root)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(if (connected) R.string.reconnect else R.string.connect, null)
            .create()
        dialog.setOnShowListener {
            var busy = false
            fun setBusy(value: Boolean) {
                busy = value
                dialog.getButton(AlertDialog.BUTTON_POSITIVE).isEnabled = !value
                dialogBinding.scanPairingCode.isEnabled = !value
                dialogBinding.pairingCode.isEnabled = !value
            }
            fun connect(code: String) {
                if (busy) return
                setBusy(true)
                dialogBinding.pairingStatus.setText(R.string.pairing_connecting)
                lifecycleScope.launch {
                    try {
                        val deviceName = Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME)
                            ?: Build.MODEL
                        val paired = MobileApiClient(UploadWorker.API_BASE_URL.toHttpUrl(), null)
                            .exchangePairing(code, deviceName)
                        credentials.saveToken(paired.token)
                        UploadWorker.queueStore(this@MainActivity).retryUnauthorized()
                        renderSelectionCount()
                        loadPhotos()
                        dialog.dismiss()
                        runUploadsNow()
                        Toast.makeText(this@MainActivity, R.string.pairing_succeeded, Toast.LENGTH_SHORT).show()
                    } catch (error: Exception) {
                        if (error is CancellationException) throw error
                        dialogBinding.pairingStatus.setText(pairingFailureMessage(error))
                    } finally {
                        setBusy(false)
                    }
                }
            }
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val code = dialogBinding.pairingCode.text.toString().filter(Char::isLetterOrDigit)
                if (code.length != 12) {
                    dialogBinding.pairingCode.error = getString(R.string.pairing_code_error)
                } else {
                    connect(code)
                }
            }
            dialogBinding.scanPairingCode.setOnClickListener {
                if (busy) return@setOnClickListener
                setBusy(true)
                val options = GmsBarcodeScannerOptions.Builder()
                    .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
                    .enableAutoZoom()
                    .build()
                GmsBarcodeScanning.getClient(this, options).startScan()
                    .addOnSuccessListener { barcode ->
                        if (isDestroyed || !dialog.isShowing) return@addOnSuccessListener
                        setBusy(false)
                        val code = try {
                            PairingQr.code(barcode.rawValue.orEmpty())
                        } catch (_: IllegalArgumentException) {
                            null
                        } catch (_: NoSuchElementException) {
                            null
                        } catch (_: java.time.format.DateTimeParseException) {
                            null
                        }
                        if (code == null) {
                            dialogBinding.pairingStatus.setText(R.string.pairing_qr_invalid)
                        } else {
                            dialogBinding.pairingCode.setText(code)
                            connect(code)
                        }
                    }
                    .addOnCanceledListener { if (!isDestroyed) setBusy(false) }
                    .addOnFailureListener {
                        if (!isDestroyed && dialog.isShowing) {
                            setBusy(false)
                            dialogBinding.pairingStatus.setText(R.string.pairing_scan_failed)
                        }
                    }
            }
        }
        dialog.show()
    }

    private fun renderSelectionCount() {
        val count = selection.selectedUris().size
        binding.selectionCount.text = getString(R.string.photo_count, count)
        val connected = Credentials(this).loadToken() != null
        binding.connectHint.visibility = if (connected) View.GONE else View.VISIBLE
        binding.sendButton.isEnabled = count > 0 && connected && !isSending
        binding.sendButton.setText(if (isSending) R.string.sending else R.string.send_selected)
        binding.uploadStatus.text = getString(R.string.upload_status, selection.uploadedCount(photos), maxOf(0, pendingCount - failedItems.size))
        binding.failureButton.text = getString(R.string.failed_count, failedItems.size)
        binding.failureButton.isEnabled = failedItems.isNotEmpty() && !isSending
    }

    private fun showFailures() {
        val entries = failedItems
        val time = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault())
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.failed_count, entries.size))
            .setItems(entries.map { "${time.format(it.capturedAt)}　${it.failure?.message.orEmpty()}" }.toTypedArray()) { _, index -> showFailure(entries[index].assetUri) }
            .setNeutralButton(R.string.retry_all) { _, _ ->
                lifecycleScope.launch {
                    UploadWorker.queueStore(this@MainActivity).retryAllFailed()
                    loadPhotos()
                    runUploadsNow()
                }
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    private fun showFailure(uri: String) {
        if (isSending) return
        val failure = failures[uri] ?: return
        val message = failure.message + (failure.requestId?.let { "\n${getString(R.string.request_id, it)}" } ?: "")
        AlertDialog.Builder(this)
            .setTitle(R.string.upload_failed)
            .setMessage(message)
            .setPositiveButton(if (failure.needsReconnect) R.string.reconnect else R.string.retry) { _, _ ->
                if (failure.needsReconnect) {
                    showPairing()
                    return@setPositiveButton
                }
                lifecycleScope.launch {
                    val store = UploadWorker.queueStore(this@MainActivity)
                    store.items().firstOrNull { it.assetUri == uri }?.let { store.retry(it.clientUploadId) }
                    loadPhotos()
                    runUploadsNow()
                }
            }
            .setNeutralButton(R.string.exclude_upload) { _, _ ->
                takeOutOfQueue(uri)
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    private fun renderPermissionRequired() {
        binding.photoGrid.visibility = android.view.View.GONE
        binding.emptyMessage.visibility = android.view.View.VISIBLE
        binding.emptyMessage.setText(R.string.photo_permission_required)
        binding.permissionSettingsButton.visibility = View.VISIBLE
        binding.partialAccessBar.visibility = View.GONE
    }

    /** Android 14 以降で「写真を選択」を選ぶと、選んだ写真しか見えない */
    private fun hasPartialPhotoAccess() = Build.VERSION.SDK_INT >= 34 &&
        ContextCompat.checkSelfPermission(this, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) == PackageManager.PERMISSION_GRANTED &&
        ContextCompat.checkSelfPermission(this, Manifest.permission.READ_MEDIA_IMAGES) != PackageManager.PERMISSION_GRANTED

    private fun hasPhotoPermission() = photoPermissions().any {
        ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED
    }

    private fun photoPermissions() = when {
        Build.VERSION.SDK_INT >= 34 -> arrayOf(
            Manifest.permission.READ_MEDIA_IMAGES,
            Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED,
        )
        Build.VERSION.SDK_INT >= 33 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES)
        else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
    }

    companion object {
        /** 通知から開く時に、開くタブを伝える extra */
        const val EXTRA_OPEN_TAB = "open_tab"
        const val OPEN_RECORD = "record"
        private const val TAB_PHOTOS = 0
        private const val TAB_MEMO = 1
        private const val TAB_RECORD = 2
        private const val STATE_TAB = "tab"
        private const val STATE_MEMO = "memo"
        private const val STATE_RECORD_DAY = "record-day"
        private const val SELECTED_TAB_COLOR = 0xFF1565C0.toInt()
        private const val TAB_COLOR = 0xFF333333.toInt()

        /** 位置の記録の通知から、記録タブを開く intent。開いているアプリには onNewIntent で届く */
        fun openRecordIntent(context: Context): Intent = Intent(context, MainActivity::class.java)
            .putExtra(EXTRA_OPEN_TAB, OPEN_RECORD)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
}
