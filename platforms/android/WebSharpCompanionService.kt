package dev.websharp.companion

import android.app.Service
import android.content.Intent
import android.net.Uri
import android.os.IBinder
import java.io.File

/** Container skeleton. The host must authenticate callers and supply the verified origin.
 * Local operations are advertised by the Rust runtime. No relay or WebSocket server runs here. */
class WebSharpCompanionService : Service() {

    private var runtimeHandle: Long = 0L

    override fun onCreate() {
        super.onCreate()
        val homeDir = File(filesDir, "websharp").apply { mkdirs() }
        runtimeHandle = nativeCreate("android", homeDir.absolutePath)
    }

    /** Evaluates one protocol JSON control request from either Companion WS or Firefox native bridge. */
    fun handleControlJson(origin: String, requestJson: String): String {
        val handle = runtimeHandle
        if (handle == 0L) {
            return """{"v":3,"type":"response","ok":false,"error":{"code":"NOT_CONNECTED"}}"""
        }
        return nativeHandleJson(handle, origin, requestJson)
    }

    /** Persists a SAF URI. It is not exposed to web sessions. */
    fun persistSafSelection(treeUri: Uri, takeWrite: Boolean) {
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or
            if (takeWrite) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0
        contentResolver.takePersistableUriPermission(treeUri, flags)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        if (runtimeHandle != 0L) {
            nativeDestroy(runtimeHandle)
            runtimeHandle = 0L
        }
        super.onDestroy()
    }

    companion object {
        init {
            System.loadLibrary("websharp")
        }

        @JvmStatic
        private external fun nativeCreate(platform: String, homeDir: String): Long

        @JvmStatic
        private external fun nativeHandleJson(handle: Long, origin: String, requestJson: String): String

        @JvmStatic
        private external fun nativeDestroy(handle: Long)
    }
}
