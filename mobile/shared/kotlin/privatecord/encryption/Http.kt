/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.encryption

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.URL
import java.util.concurrent.Semaphore

private const val TIMEOUT = 15_000
private const val MAX_REDIRECTS = 4
private const val MAX_PARALLEL = 4
/** Sites give bots the preview information that they give Discord */
private const val USER_AGENT = "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)"

private val slots = Semaphore(MAX_PARALLEL)

class Response(val url: String, val mimeType: String, private val connection: HttpURLConnection) {
    /** Reads at most [limit] bytes. More than that is an error, unless it [isCut] */
    fun read(limit: Int, isCut: Boolean = false) = connection.inputStream.use { it.readUpTo(limit, isCut) }

    /** Returns null if it doesn't start with [start], without loading the rest */
    fun readWithStart(start: ByteArray, limit: Int) = connection.inputStream.use { stream ->
        val isRight = start.all { stream.read() == it.toInt() and 0xff }
        if (isRight) stream.readUpTo(limit, start = start) else null
    }
}

/** [start] was already read before */
fun InputStream.readUpTo(limit: Int, isCut: Boolean = false, start: ByteArray = byteArrayOf()): ByteArray {
    val output = ByteArrayOutputStream().apply { write(start) }
    val buffer = ByteArray(64 * 1024)
    while (true) {
        val count = read(buffer)
        if (count < 0) break
        val rest = limit - output.size()
        if (count > rest) {
            require(isCut) { "The file is too big" }
            output.write(buffer, 0, rest)
            break
        }
        output.write(buffer, 0, count)
    }
    return output.toByteArray()
}

/** Every address on the way has to be [isAllowed] and in the internet, so a link can't reach into the user's network */
internal class NotAllowed(host: String) : Exception("Not allowed: $host")

fun <T> request(url: String, isAllowed: (host: String) -> Boolean, block: (Response) -> T): T {
    slots.acquire()
    try {
        var current = URL(url)
        repeat(MAX_REDIRECTS + 1) {
            if (current.protocol != "https" || !isAllowed(current.host) || !isPublic(current.host)) throw NotAllowed(current.host)
            val connection = current.openConnection() as HttpURLConnection
            try {
                connection.instanceFollowRedirects = false
                connection.connectTimeout = TIMEOUT
                connection.readTimeout = TIMEOUT
                connection.setRequestProperty("User-Agent", USER_AGENT)

                val location = connection.getHeaderField("Location")
                if (connection.responseCode !in 300..399 || location == null) {
                    check(connection.responseCode == HttpURLConnection.HTTP_OK) { "HTTP ${connection.responseCode}" }
                    val mimeType = connection.contentType.orEmpty().substringBefore(';').trim().lowercase()
                    return block(Response(current.toString(), mimeType, connection))
                }
                current = URL(current, location)
            } finally {
                connection.disconnect()
            }
        }
        error("Too many redirects")
    } finally {
        slots.release()
    }
}

private fun isPublic(host: String) = InetAddress.getAllByName(host).none {
    val (first, second) = it.address.map(Byte::toUByte).map(UByte::toInt)
    // The last ones are fc00::/7 and 100.64.0.0/10, which Java doesn't know
    it.isLoopbackAddress || it.isSiteLocalAddress || it.isLinkLocalAddress || it.isAnyLocalAddress || it.isMulticastAddress ||
        it is Inet6Address && first and 0xfe == 0xfc || it is Inet4Address && first == 100 && second and 0xc0 == 64
}
