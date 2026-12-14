package com.asonas.weblog.photoinbox

import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MemoMessagesTest {
    @Test
    fun `no signal is reported as offline with the memo kept`() {
        val message = memoErrorMessage(NetworkUnavailableException(IOException("Unable to resolve host \"weblog.ason.as\"")))

        assertEquals("オフラインです。端末に保存済み・送信待ちです。", message)
    }

    @Test
    fun `raw exception text never reaches the status line`() {
        for (error in listOf(
            IOException("No space left on device"),
            IllegalArgumentException("Unexpected JSON token at offset 0"),
            RuntimeException("Unable to resolve host"),
        )) {
            val message = memoErrorMessage(error)
            assertFalse(message, message.any { it in 'A'..'Z' || it in 'a'..'z' })
            assertTrue(message.startsWith("保存を確認できません。"))
        }
    }

    @Test
    fun `messages the app wrote for the author are kept`() {
        assertEquals("設定から接続してください。メモは端末に保持しています。", memoErrorMessage(MemoProblem("設定から接続してください。メモは端末に保持しています。")))
        assertTrue(memoErrorMessage(MobileApiException("メモの通信を確認できませんでした（503）。", 503)).startsWith("メモの通信を確認できませんでした（503）。"))
        assertTrue(memoErrorMessage(MobileApiException("x", 401)).startsWith("接続が解除されています。"))
    }
}
