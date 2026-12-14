package ai.factory.droidoffice.net
import ai.factory.droidoffice.core.Routes
import java.io.IOException
import okhttp3.*
class CleartextGuard : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        if (!request.url.isHttps) { val address = chain.connection()?.route()?.socketAddress?.address; if (address == null || !Routes.isPrivate(address.address)) { throw IOException("Refusing plain HTTP to ${address?.hostAddress ?: request.url.host}: offices on the internet need HTTPS") } }
        return chain.proceed(request)
    }
}
