package dev.positron.companion

import android.app.Service
import android.content.Intent
import android.net.Uri
import android.os.IBinder
import java.io.File

/**
 * Android Companion Service hosting the shared Positron Rust MobileRuntime via JNI.
 *
 * Responsibilities:
 * 1. Bridges Storage Access Framework (SAF) `ACTION_OPEN_DOCUMENT_TREE` /
 *    `ACTION_OPEN_DOCUMENT` URIs into Positron `selection:<id>` roots.
 * 2. Serves the loopback Companion WebSocket (`ws://127.0.0.1:<port>/companion`)
 *    authenticated by a user-paired token so Android Chrome, Edge, and Opera
 *    (which do not support WebExtensions) run Positron web apps with zero code
 *    changes via `@positron/sdk` (`connect({ companion })`).
 * 3. Serves Firefox Android directly via `dist/positron-firefox.xpi` (`gecko_android`).
 * 4. Optionally pairs over TLS to the user's desktop Positron Supervisor to unlock
 *    full desktop `proc.start` / `terminal.open` capabilities on mobile.
 */
class PositronCompanionService : Service() {

    private var runtimeHandle: Long = 0L

    override fun onCreate() {
        super.onCreate()
        val homeDir = File(filesDir, "positron").apply { mkdirs() }
        runtimeHandle = nativeCreate("android", homeDir.absolutePath)
    }

    /** Evaluates one Protocol v2 JSON control request from either Companion WS or Firefox native bridge. */
    fun handleControlJson(origin: String, requestJson: String): String {
        val handle = runtimeHandle
        if (handle == 0L) {
            return """{"v":2,"type":"response","ok":false,"error":{"code":"NOT_CONNECTED"}}"""
        }
        return nativeHandleJson(handle, origin, requestJson)
    }

    /** Persists a SAF permission grant so the page can address files via `selection:<id>`. */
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
            System.loadLibrary("positron")
        }

        @JvmStatic
        private external fun nativeCreate(platform: String, homeDir: String): Long

        @JvmStatic
        private external fun nativeHandleJson(handle: Long, origin: String, requestJson: String): String

        @JvmStatic
        private external fun nativeDestroy(handle: Long)
    }
}
