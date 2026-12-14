package ai.factory.droidoffice.ui.board
import ai.factory.droidoffice.R
import ai.factory.droidoffice.core.*
import android.content.*
import android.graphics.Color
import android.net.Uri
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.webkit.*
import androidx.compose.runtime.*
import androidx.webkit.*
import java.io.ByteArrayInputStream
interface CardFiles {
    fun card(cap: String, path: String): WbFetched?
    fun picture(hash: String): WbFetched?
}
class CardPage(private val context: Context, private val cardId: String, private val files: CardFiles, private val onMessage: (WbPageMsg) -> Unit, private val onGone: () -> Unit) {
    val view = WebView(context)
    val secret = WbPage.newSecret()
    var ready = false
        private set
    private var destroyed = false
    var fullscreen by mutableStateOf<View?>(null)
        private set
    private var leftFullscreen: WebChromeClient.CustomViewCallback? = null
    init {
        val loader = WebViewAssetLoader.Builder().addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context)).addPathHandler("/fonts/", FontHandler(context)).build()
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            textZoom = 100
            mediaPlaybackRequiresUserGesture = true
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = false
            cacheMode = WebSettings.LOAD_NO_CACHE
        }
        view.setBackgroundColor(Color.TRANSPARENT)
        view.webViewClient = Client(loader)
        view.webChromeClient = Chrome()
        if (supported()) {
            WebViewCompat.addWebMessageListener(view, "OfficeBridge", setOf(WbPage.ORIGIN)) { _, message, origin, isMainFrame, _ -> if (!isMainFrame || origin.toString().trimEnd('/') != WbPage.ORIGIN) return@addWebMessageListener
                val msg = WbPage.decode(message.data ?: return@addWebMessageListener, cardId) ?: return@addWebMessageListener
                if (msg == WbPageMsg.Ready) ready = true
                onMessage(msg)
            }
        }
        view.loadUrl(WbPage.PAGE)
    }
    fun send(script: String) { if (ready && !destroyed) view.evaluateJavascript(script, null) }
    fun leaveFullscreen() {
        val callback = leftFullscreen ?: return
        fullscreen = null
        leftFullscreen = null
        callback.onCustomViewHidden()
    }
    fun destroy() {
        leaveFullscreen()
        destroyed = true
        ready = false
        (view.parent as? ViewGroup)?.removeView(view)
        view.destroy()
    }
    private inner class Client(private val loader: WebViewAssetLoader) : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val url = request.url
            return when (val r = WbPage.route(url.scheme, url.host, url.encodedPath, secret)) {
                WbRoute.Asset -> loader.shouldInterceptRequest(url) ?: response(WbPage.empty(404, "Not Found"))
                is WbRoute.Card -> response(WbPage.answer(cached(r.cap, r.path, request), request.requestHeaders.entries.firstOrNull { it.key.equals("Range", true) }?.value))
                is WbRoute.File -> response(WbPage.answer(files.picture(r.hash), null))
                WbRoute.Refused -> response(WbPage.empty(404, "Not Found"))
                WbRoute.Network -> null
            }
        }
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean { if (!request.isForMainFrame) return false; if (request.url.toString() != WbPage.PAGE) openOutside(request.url); return request.url.toString() != WbPage.PAGE }
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean { ready = false; onGone(); return true }
    }
    private inner class Chrome : WebChromeClient() {
        override fun onShowCustomView(view: View, callback: CustomViewCallback) { if (destroyed || fullscreen != null) { callback.onCustomViewHidden(); return }; fullscreen = view; leftFullscreen = callback }
        override fun onHideCustomView() { fullscreen = null; leftFullscreen = null }
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            if (!isUserGesture) return false
            val catcher = WebView(context)
            catcher.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean { openOutside(request.url); v.destroy(); return true }
                override fun onRenderProcessGone(v: WebView, detail: RenderProcessGoneDetail): Boolean { v.destroy(); return true }
            }
            (resultMsg.obj as WebView.WebViewTransport).webView = catcher
            resultMsg.sendToTarget()
            return true
        }
    }
    private val cache = LinkedHashMap<String, WbFetched>(8, 0.75f, true)
    private var cacheBytes = 0L
    @Volatile var contentRev = 0L
    private fun cached(cap: String, path: String, request: WebResourceRequest): WbFetched? {
        val ranged = request.requestHeaders.keys.any { it.equals("Range", true) }
        val key = "$contentRev/$cap/$path"
        if (ranged) synchronized(cache) { cache[key]?.let { return it } }
        val f = files.card(cap, path) ?: return null
        if (ranged && f.code == 200 && f.body.size <= CACHE_ONE) synchronized(cache) {
            cache.keys.filter { !it.startsWith("$contentRev/") }.forEach { cacheBytes -= cache.remove(it)!!.body.size }
            cache.put(key, f)?.let { cacheBytes -= it.body.size }
            cacheBytes += f.body.size
            val it = cache.entries.iterator()
            while (cacheBytes > CACHE_ALL && it.hasNext()) {
                val e = it.next()
                if (e.key == key) continue
                cacheBytes -= e.value.body.size
                it.remove()
            }
        }
        return f
    }
    private fun openOutside(uri: Uri) { if (uri.scheme != "https" && uri.scheme != "http") return; try { context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: ActivityNotFoundException) {} }
    private class FontHandler(private val context: Context) : WebViewAssetLoader.PathHandler {
        override fun handle(path: String): WebResourceResponse? {
            val id = when (path) {
                "geist.ttf" -> R.font.geist
                else -> return null
            }
            return WebResourceResponse("font/ttf", null, context.resources.openRawResource(id))
        }
    }
    companion object {
        private const val CACHE_ONE = 10 * 1024 * 1024
        private const val CACHE_ALL = 40L * 1024 * 1024
        fun supported(): Boolean = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
        private fun response(a: WbAnswer) = WebResourceResponse(a.mime, a.charset, a.code, a.reason, a.headers, ByteArrayInputStream(a.body, a.offset, a.length))
    }
}
