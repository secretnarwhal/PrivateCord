/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.securechats

import android.content.Context
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException

private const val EXTENSION = ".json"
private val NAME = Regex("[A-Za-z0-9]{1,32}")

/** The keys of secure chats, in a place that Android doesn't copy to the user's cloud */
class KeyStore(context: Context) {
    private val root = File(context.noBackupFilesDir, "privatecord-secure-chats")

    @Synchronized
    fun load(userId: String): Map<String, String> =
        getDirectory(userId).list().orEmpty()
            // A file that couldn't be written completely leaves another one next to it
            .map { it.substringBefore('.') }.distinct()
            .mapNotNull { name ->
                try {
                    name to getFile(userId, name).readFully().decodeToString()
                } catch (_: FileNotFoundException) {
                    // The app was closed before it was written for the first time
                    null
                }
            }.toMap()

    @Synchronized
    fun save(userId: String, name: String, value: String) {
        getDirectory(userId).mkdirs()
        val file = getFile(userId, name)
        val stream = file.startWrite()
        try {
            stream.write(value.toByteArray())
            file.finishWrite(stream)
        } catch (error: Throwable) {
            file.failWrite(stream)
            throw error
        }
    }

    private fun getDirectory(userId: String): File {
        require(NAME.matches(userId))
        return File(root, userId)
    }

    private fun getFile(userId: String, name: String): AtomicFile {
        require(NAME.matches(name))
        return AtomicFile(File(getDirectory(userId), name + EXTENSION))
    }
}
