package app.umbra.tv

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import org.json.JSONObject

/**
 * Umbra для Android TV: сайт у TV-режимі (?tv=1) всередині WebView.
 * Пульт: стрілки та OK обробляє сайт (просторова навігація),
 * «Назад» — спочатку сайту (закрити клавіатуру/вікно), потім назад по історії, на першому екрані — вихід.
 */
class MainActivity : Activity() {

    private lateinit var web: WebView
    private lateinit var root: FrameLayout
    private lateinit var site: Uri
    private var voice: Voice? = null
    private var google: GoogleSignIn? = null
    private var pendingVoiceLanguage: String? = null
    private var fullscreenView: View? = null
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null

    /** Відкрита сторінка нашого сайту — тільки їй доступний JS-міст. */
    @Volatile
    var isTrustedPage = false
        private set

    /** Процес сторінки закрито: цим WebView більше не можна користуватися. */
    private var pageGone = false

    val voiceAvailable: Boolean get() = voice?.available == true

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Налагодження WebView через chrome://inspect — тільки в debug-збірці.
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)

        // Debug-збірку можна спрямувати на dev-сервер: adb shell am start -n app.umbra.tv.dev/app.umbra.tv.MainActivity -e url http://…
        val override = if (BuildConfig.DEBUG) intent.getStringExtra(EXTRA_URL) else null
        site = Uri.parse(override ?: BuildConfig.SITE_URL)

        root = FrameLayout(this)
        web = WebView(this)
        root.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true // localStorage та IndexedDB (кеш Firestore)
            @Suppress("DEPRECATION")
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false // трейлери запускаються кнопкою пульта
            cacheMode = WebSettings.LOAD_DEFAULT
            setSupportMultipleWindows(false) // target=_blank → звичайна навігація → наше перехоплення
            textZoom = 100
            userAgentString = "$userAgentString UmbraTV/${BuildConfig.VERSION_NAME}"
        }
        web.setBackgroundColor(0xFF000000.toInt())
        web.isFocusable = true
        web.isFocusableInTouchMode = true
        web.addJavascriptInterface(TvBridge(this), "UmbraTV")
        web.webViewClient = Client()
        web.webChromeClient = Chrome()
        voice = Voice(this) { state, text -> emit("voice", JSONObject().put("state", state).put("text", text)) }
        google = GoogleSignIn(this) { state, text -> emit("google", JSONObject().put("state", state).put("text", text)) }
        // Токен push для команд із телефона: коли він готовий, сайт реєструє телевізор.
        Remote.onToken = { runOnUiThread { emit("remote", JSONObject().put("state", "token").put("text", "")) } }
        Remote.start()

        val route = routeOf(intent)
        if (route != null) web.loadUrl(site.buildUpon().fragment(route).build().toString())
        else if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) web.loadUrl(site.toString())
        web.requestFocus()
    }

    /** A screen sent from the phone or the assistant: a title card or a selection. */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val route = routeOf(intent) ?: return
        if (isTrustedPage) web.evaluateJavascript("location.hash = ${JSONObject.quote("#$route")}", null)
        else web.loadUrl(site.buildUpon().fragment(route).build().toString())
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (!pageGone) web.saveState(outState)
    }

    override fun onResume() {
        super.onResume()
        if (!pageGone) web.onResume()
        if (isTrustedPage) emit("remote", JSONObject().put("state", "token").put("text", ""))
    }

    override fun onPause() {
        stopVoice()
        if (!pageGone) web.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        Remote.onToken = null
        voice?.stop()
        google?.stop()
        if (!pageGone) web.destroy()
        super.onDestroy()
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            onRemoteBack()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    /** «Назад»: повноекранне відео → сайт (window.umbraTvBack) → історія → вихід. */
    private fun onRemoteBack() {
        if (fullscreenView != null) {
            fullscreenCallback?.onCustomViewHidden()
            return
        }
        // Історію запитуємо в сторінки (Navigation API): у WebView вона розходиться
        // з історією HashRouter, і web.canGoBack() буває false там, де назад є куди.
        web.evaluateJavascript(BACK_SCRIPT) { result ->
            when (result?.trim('"')) {
                "site", "history" -> Unit
                else -> if (web.canGoBack()) web.goBack() else finish()
            }
        }
    }

    // ---- Зовнішні посилання та міст ----

    fun openExternal(url: String) {
        if (!ExternalLinks.open(this, url)) Toast.makeText(this, R.string.no_app, Toast.LENGTH_SHORT).show()
    }

    fun startVoice(language: String?) {
        if (Build.VERSION.SDK_INT >= 23 && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            pendingVoiceLanguage = language ?: ""
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_MIC)
            return
        }
        if (voice?.available != true) {
            emit("voice", JSONObject().put("state", "error").put("text", "unavailable"))
            emit("voice", JSONObject().put("state", "end").put("text", ""))
            return
        }
        voice?.start(language)
    }

    fun stopVoice() = voice?.stop()

    fun googleSignIn() = google?.start()

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQUEST_MIC) return
        val language = pendingVoiceLanguage
        pendingVoiceLanguage = null
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            startVoice(language)
        } else {
            emit("voice", JSONObject().put("state", "error").put("text", "permission"))
            emit("voice", JSONObject().put("state", "end").put("text", ""))
        }
    }

    /** Подія для сайту: window.addEventListener("umbratv", e => e.detail). */
    private fun emit(type: String, payload: JSONObject) {
        if (!isTrustedPage) return
        val detail = payload.put("type", type).toString()
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('umbratv',{detail:$detail}))", null)
    }

    private fun isInternal(uri: Uri): Boolean {
        val host = uri.host ?: return false
        return host == site.host || host in INTERNAL_HOSTS
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            if (uri.scheme in setOf("http", "https") && isInternal(uri)) return false
            openExternal(uri.toString())
            return true
        }

        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
            isTrustedPage = Uri.parse(url).host == site.host
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            isTrustedPage = Uri.parse(url).host == site.host
        }

        /**
         * Телевізору забракло пам'яті, і система закрила процес сторінки: без цього
         * закрився б увесь застосунок. Відкриваємо екран заново; якщо сторінка падає
         * двічі поспіль — виходимо, щоб не перезапускатися без кінця.
         */
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            isTrustedPage = false
            pageGone = true
            root.removeView(view)
            view.destroy()
            val now = SystemClock.elapsedRealtime()
            val again = lastGone != 0L && now - lastGone < 30_000
            lastGone = now
            if (again) finish() else if (!isFinishing) recreate()
            return true
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            // Немає мережі: проста сторінка; OK — повторити, а коли мережа з'явиться — сама.
            val html = """
                <html><body style="background:#000;color:#fcfcfc;font-family:sans-serif;display:flex;
                  flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0">
                <p style="color:#ff9e64;letter-spacing:.3em;font-size:14px">UMBRA</p>
                <h1 style="font-weight:500">${getString(R.string.offline_title)}</h1>
                <p style="color:#9e9e9e">${getString(R.string.offline_text)}</p>
                <script>(function(){var go=function(){location.replace(${JSONObject.quote(site.toString())})};
                  addEventListener('keydown',function(e){if(e.key==='Enter')go()});
                  addEventListener('online',go);setTimeout(function(){if(navigator.onLine)go()},15000)})()</script>
                </body></html>
            """.trimIndent()
            view.loadDataWithBaseURL(site.toString(), html, "text/html", "utf-8", null)
        }
    }

    /** Повноекранне відео (вбудований плеєр YouTube тощо). */
    private inner class Chrome : WebChromeClient() {
        override fun onShowCustomView(view: View, callback: CustomViewCallback) {
            fullscreenView = view
            fullscreenCallback = callback
            root.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            web.visibility = View.GONE
        }

        override fun onHideCustomView() {
            fullscreenView?.let(root::removeView)
            fullscreenView = null
            fullscreenCallback = null
            web.visibility = View.VISIBLE
            web.requestFocus()
        }
    }

    companion object {
        const val EXTRA_URL = "url"

        /** Коли процес сторінки закрився востаннє (переживає recreate). */
        private var lastGone = 0L

        /** The screen to open, e.g. "/title/movie/603" or "/picks/abc123". */
        const val EXTRA_ROUTE = "route"
        private val ROUTE = Regex("^/(title/(movie|tv)/\\d{1,10}|picks/[A-Za-z0-9_-]{6,40})$")

        fun routeOf(intent: Intent?): String? =
            intent?.getStringExtra(EXTRA_ROUTE)?.takeIf { ROUTE.matches(it) }

        /** site — сайт сам обробив «Назад» (закрив вікно/клавіатуру), history — крок назад, none — нікуди. */
        const val BACK_SCRIPT = """(function(){try{
            if (window.umbraTvBack && window.umbraTvBack()) return 'site';
            if ((window.navigation && navigation.canGoBack) || (window.history.state && window.history.state.idx > 0)) { history.back(); return 'history'; }
        }catch(e){} return 'none';})()"""
        const val REQUEST_MIC = 1

        /** Залишаються всередині застосунку: сторінки входу Firebase. */
        val INTERNAL_HOSTS = setOf("umbra-18ba8.firebaseapp.com", "umbra-18ba8.web.app")
    }
}
