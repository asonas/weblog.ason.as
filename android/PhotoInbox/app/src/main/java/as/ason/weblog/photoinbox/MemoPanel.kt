package com.asonas.weblog.photoinbox

import android.app.AlertDialog
import android.graphics.Color
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrl

class MemoPanel(private val activity: ComponentActivity, settings: () -> Unit) : LinearLayout(activity) {
    private val store = MemoStore.shared(activity)
    private val status = TextView(activity).apply { setTextColor(Color.WHITE) }
    private val content = LinearLayout(activity).apply { orientation = VERTICAL }
    private var selected: String? = null

    /** 開いているメモのID。画面の再作成の後に開き直すために保存する */
    val editingId: String? get() = selected
    private var scheduled: Job? = null
    private var writes: Job? = null
    private var localSaveFailed = false

    init {
        orientation = VERTICAL
        setPadding(dp(16), dp(12), dp(16), dp(12))
        val toolbar = LinearLayout(activity)
        toolbar.addView(Button(activity).apply { text = "メモを追加"; setOnClickListener { activity.lifecycleScope.launch { perform { open(store.add()) }; schedule() } } })
        toolbar.addView(Button(activity).apply { text = "同期"; setOnClickListener { activity.lifecycleScope.launch { sync() } } })
        toolbar.addView(Button(activity).apply { text = "設定"; setOnClickListener { settings() } })
        addView(toolbar)
        addView(status)
        addView(content, LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f))
        activity.lifecycleScope.launch {
            activity.repeatOnLifecycle(Lifecycle.State.STARTED) {
                // 前回の未送信のメモは、アプリを閉じた後でも送れるよう予約し直す
                if (store.hasUnsent()) MemoSyncWorker.schedule(activity)
                launch { store.memos.collect { if (selected == null) showList() } }
                launch { while (true) {
                    if (visibility == android.view.View.VISIBLE || store.hasUnsent()) sync()
                    delay(10_000)
                } }
            }
        }
    }

    private fun api(): MobileApiClient {
        val token = Credentials(activity).loadToken() ?: throw MemoProblem("設定から接続してください。メモは端末に保持しています。")
        return MobileApiClient(UploadWorker.API_BASE_URL.toHttpUrl(), token)
    }

    private suspend fun perform(action: suspend () -> Unit) {
        try { action() }
        catch (error: Exception) {
            if (error is kotlinx.coroutines.CancellationException) throw error
            status.text = memoErrorMessage(error)
        }
    }

    private suspend fun sync() {
        perform {
            store.sync(api())
            if (!localSaveFailed) status.text = if (store.hasUnsent()) "端末に保存済み・送信待ち" else store.takeNotice().ifEmpty { "保存済み" }
        }
    }

    private fun schedule() {
        scheduled?.cancel()
        scheduled = activity.lifecycleScope.launch { delay(800); sync() }
    }

    private fun showList() {
        selected?.let { closing -> activity.lifecycleScope.launch { writes?.join(); store.discardEmpty(closing) } }
        selected = null
        content.removeAllViews()
        val rows = LinearLayout(activity).apply { orientation = VERTICAL }
        val scroll = ScrollView(activity).apply { addView(rows) }
        content.addView(scroll)
        for (memo in store.memos.value) {
            rows.addView(Button(activity).apply {
                text = memo.body.ifEmpty { "空のメモ" }.take(160)
                gravity = Gravity.START or Gravity.CENTER_VERTICAL
                isAllCaps = false
                setOnClickListener { open(memo.id) }
            })
        }
        if (store.memos.value.isEmpty()) rows.addView(TextView(activity).apply { text = "思いついたことをメモできます。"; setTextColor(Color.WHITE) })
    }

    /** 編集中なら一覧に戻して true を返す */
    fun closeEditor(): Boolean {
        if (selected == null) return false
        showList()
        return true
    }

    /** 再作成の前に開いていたメモがまだあれば開き直す */
    fun restoreEditor(id: String) {
        if (store.memos.value.any { it.id == id }) open(id)
    }

    private fun open(id: String) {
        selected = id
        content.removeAllViews()
        val actions = LinearLayout(activity)
        actions.addView(Button(activity).apply { text = "一覧へ"; setOnClickListener { showList() } })
        actions.addView(Button(activity).apply {
            text = "削除"
            setOnClickListener {
                AlertDialog.Builder(activity).setMessage("このメモを削除しますか？").setNegativeButton("キャンセル", null)
                    .setPositiveButton("削除") { _, _ -> activity.lifecycleScope.launch { perform { writes?.join(); selected?.let { store.delete(it, api()) }; showList() } } }.show()
            }
        })
        content.addView(actions)
        var localId = id
        val editor = EditText(activity).apply {
            hint = "メモ本文"
            contentDescription = "メモ本文"
            setTextColor(Color.WHITE)
            setHintTextColor(0xFF9E9E9E.toInt())
            gravity = Gravity.TOP
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            setText(store.memos.value.find { it.id == id }?.body.orEmpty())
        }
        var previous = editor.text.toString()
        editor.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                val body = s.toString()
                val before = previous
                previous = body
                val prior = writes
                status.text = "端末に保存中"
                writes = activity.lifecycleScope.launch {
                    prior?.join()
                    perform {
                        localSaveFailed = true
                        localId = store.edit(localId, body, before)
                        localSaveFailed = false
                        if (selected != null) selected = localId
                        status.text = "端末に保存済み・送信待ち"
                        MemoSyncWorker.schedule(activity)
                        schedule()
                    }
                }
            }
        })
        content.addView(editor, LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f))
        editor.requestFocus()
        editor.post {
            if (editor.isAttachedToWindow && editor.hasFocus()) {
                WindowInsetsControllerCompat(activity.window, editor).show(WindowInsetsCompat.Type.ime())
            }
        }
    }
}
