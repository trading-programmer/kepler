package dev.kepler.android

import java.net.URI
import java.net.URLDecoder

/**
 * The server's address and token as the app keeps them, and the checks on them. Pure JVM code (no Android types),
 * so the unit tests cover it.
 */
data class ServerConfig(val url: String, val token: String)

/** Why a server address was refused. */
enum class UrlProblem { Empty, Scheme, Host, Cleartext }

sealed class UrlCheck {
    data class Ok(val url: String) : UrlCheck()
    data class Bad(val problem: UrlProblem) : UrlCheck()
}

object ServerLink {
    /**
     * Normalizes a base URL (trimmed, no trailing slash, no path beyond what the user gave) and checks it: http or
     * https, a host, and plain http only to an address that stays on a private network (see [isPrivateHost]) — the
     * bearer token travels with every request.
     */
    fun check(raw: String): UrlCheck {
        val text = raw.trim().trimEnd('/')
        if (text.isEmpty()) return UrlCheck.Bad(UrlProblem.Empty)
        // An address typed without its scheme ("192.168.1.20:8081") is the common slip: say so, not "no host".
        if (!text.contains("://")) return UrlCheck.Bad(UrlProblem.Scheme)
        val uri = try { URI(text) } catch (_: Exception) { return UrlCheck.Bad(UrlProblem.Host) }
        val scheme = uri.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return UrlCheck.Bad(UrlProblem.Scheme)
        val host = uri.host?.takeIf { it.isNotBlank() } ?: return UrlCheck.Bad(UrlProblem.Host)
        if (scheme == "http" && !isPrivateHost(host)) return UrlCheck.Bad(UrlProblem.Cleartext)
        return UrlCheck.Ok(text)
    }

    /**
     * Hosts plain http may go to: loopback, private and link-local IPv4/IPv6 ranges, the CGNAT range Tailscale uses
     * (100.64.0.0/10), Tailscale's MagicDNS names (the tunnel encrypts), single-label LAN names and the reserved
     * local suffixes.
     */
    fun isPrivateHost(rawHost: String): Boolean {
        val host = rawHost.lowercase().removePrefix("[").removeSuffix("]").trimEnd('.')
        if (host == "localhost" || host.endsWith(".localhost")) return true
        if (LOCAL_SUFFIXES.any { host.endsWith(it) }) return true
        ipv4(host)?.let { (a, b) ->
            return a == 10 || a == 127 || (a == 172 && b in 16..31) || (a == 192 && b == 168) ||
                (a == 169 && b == 254) || (a == 100 && b in 64..127)
        }
        if (host.contains(':')) {
            if (host == "::1") return true
            val first = host.substringBefore(':').toIntOrNull(16) ?: return false
            return (first and 0xfe00) == 0xfc00 || (first and 0xffc0) == 0xfe80
        }
        return !host.contains('.')
    }

    private val LOCAL_SUFFIXES = listOf(".local", ".lan", ".home", ".home.arpa", ".internal", ".ts.net")

    // The first two octets of a dotted IPv4 literal; null for anything else.
    private fun ipv4(host: String): Pair<Int, Int>? {
        val parts = host.split('.')
        if (parts.size != 4) return null
        val n = parts.map { p -> p.toIntOrNull()?.takeIf { it in 0..255 && p.isNotEmpty() } ?: return null }
        return n[0] to n[1]
    }

    /**
     * The server's pairing QR code: `kepler://pair?url=<urlencoded base url>&token=<urlencoded token>`. Null when the
     * text is no such link or lacks either part.
     */
    fun parsePairLink(text: String): ServerConfig? {
        val uri = try { URI(text.trim()) } catch (_: Exception) { return null }
        if (uri.scheme?.lowercase() != "kepler" || uri.host?.lowercase() != "pair") return null
        val params = (uri.rawQuery ?: return null).split('&').mapNotNull { kv ->
            val i = kv.indexOf('=')
            if (i <= 0) null else kv.substring(0, i) to URLDecoder.decode(kv.substring(i + 1), "UTF-8")
        }.toMap()
        val url = params["url"]?.trim()?.trimEnd('/')?.takeIf { it.isNotEmpty() } ?: return null
        val token = params["token"]?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        return ServerConfig(url, token)
    }
}
