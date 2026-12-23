package com.parallelcode.phone

import org.json.JSONObject
import java.io.Serializable
import java.net.URLDecoder

/** A file on the computer an agent's message links to, and the line it cites, if any. */
data class FileLink(val path: String, val line: Int? = null) : Serializable

/** The desktop's answer to a file request; `truncated` when it sent only the start. */
data class TaskFile(val content: String, val truncated: Boolean) {
    companion object {
        fun from(json: JSONObject) = TaskFile(json.optString("content"), json.optBoolean("truncated"))
    }
}

private val IGNORE_CASE = RegexOption.IGNORE_CASE
private val FILE_URL = Regex("^file://(?:localhost)?(/[^?#]*)", IGNORE_CASE)
private val WINDOWS_DRIVE = Regex("^[a-z]:[\\\\/].*", IGNORE_CASE)
private val SCHEME = Regex("^[a-z][a-z0-9+.-]*:.*", IGNORE_CASE)
// `README.md:12` reads like a URL scheme, but names a file and a line.
private val NAME_AND_LINE = Regex("^[^/:]+\\.[^/:]+:\\d+(?:[:-]\\d+)?$")
// The Markdown parser also links bare `www.` names, and passes them on without a scheme.
private val BARE_HOST = Regex("^(?:www\\.|\\d+(?:\\.\\d+){3}(?:[:/]|$)).*", IGNORE_CASE)
// `:12`, `:12:3` or `:12-20`; the first number is the line.
private val LINE_SUFFIX = Regex(":(\\d+)(?:[:-]\\d+)?$")
private val LINE_FRAGMENT = Regex("^L(\\d+)")
// A folder name; web projects also name whole folders `[id]` or `(group)`.
private const val SEGMENT = "(?:[\\w@.+-]+|\\[[\\w.\\[\\]-]+]|\\([\\w.-]+\\))"
// A folder and an extension: `Node.js` or `props.task` alone is more often not a file.
private val CODE_PATH = Regex("^(?!\\.\\./)(?:/|[a-z]:[\\\\/])?(?:$SEGMENT[\\\\/])+(?:\\[[\\w.\\[\\]-]+])?[\\w@.+-]*\\.[a-z][\\w-]*(?::\\d+(?:[:-]\\d+)?)?\$", IGNORE_CASE)

/** The file a link in agent text names, as the desktop chat reads it; null for web and in-page links. */
fun linkedFile(uri: String): FileLink? {
    val target = uri.trim().removeSurrounding("<", ">")
    val fileUrl = FILE_URL.find(target)
    // Two slashes of either kind name a network share.
    if (target.isEmpty() || target.startsWith("#") || target.startsWith("//") || target.startsWith("\\\\")) return null
    if (BARE_HOST.matches(target)) return null
    if (fileUrl == null && SCHEME.matches(target) && !WINDOWS_DRIVE.matches(target) && !NAME_AND_LINE.matches(target)) return null
    val raw = percentDecoded(fileUrl?.groupValues?.get(1) ?: target.substringBefore('#'))
    // `file:///C:/x` names `C:/x` on Windows.
    val named = if (fileUrl != null && WINDOWS_DRIVE.matches(raw.drop(1))) raw.drop(1) else raw
    val cited = LINE_SUFFIX.find(named)
    val path = if (cited != null) named.substring(0, cited.range.first) else named
    if (path.isEmpty()) return null
    val line = cited ?: LINE_FRAGMENT.find(target.substringAfter('#', ""))
    return FileLink(path, line?.groupValues?.get(1)?.toIntOrNull()?.takeIf { it > 0 })
}

private fun percentDecoded(text: String): String =
    try {
        // URLDecoder is for forms, where a plus is a space.
        URLDecoder.decode(text.replace("+", "%2B"), "UTF-8")
    } catch (_: IllegalArgumentException) {
        text // A plain percent sign in a name, not an escape.
    }

/** The file inline code such as `src/app.ts:12` names, or null when it reads like something else. */
fun fileInCode(code: String): FileLink? =
    if (CODE_PATH.matches(code) || FILE_URL.matches(code)) linkedFile(code) else null

/** [link] as written inside the document [from], whose relative links start at its own folder. */
fun fileLinkedFrom(from: String, link: FileLink): FileLink {
    // Up to and with the last separator, which is a backslash in Windows paths.
    val folder = from.substring(0, from.lastIndexOfAny(charArrayOf('/', '\\')) + 1)
    val rooted = link.path.startsWith("/") || link.path.startsWith("~") || WINDOWS_DRIVE.matches(link.path)
    return if (rooted) link else link.copy(path = folder + link.path)
}

private val IMAGE_EXTENSIONS = setOf("png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico")
private val MARKDOWN_EXTENSIONS = setOf("md", "markdown")

private fun extension(path: String) = path.substringAfterLast('.', "").lowercase()

/** An image Android can draw. It cannot draw SVG, which opens as its source instead. */
fun isImageFile(path: String): Boolean = extension(path) in IMAGE_EXTENSIONS

fun isMarkdownFile(path: String): Boolean = extension(path) in MARKDOWN_EXTENSIONS

private const val MAX_IMAGE_SIDE = 8192
private const val MAX_IMAGE_PIXELS = 16_000_000L

/** How far to shrink an image while decoding, so a huge one neither exhausts memory nor fails to draw. */
fun imageSampleSize(width: Int, height: Int): Int {
    var sample = 1
    while (maxOf(width, height) / sample > MAX_IMAGE_SIDE ||
        (width / sample).toLong() * (height / sample) > MAX_IMAGE_PIXELS
    ) {
        sample *= 2
    }
    return sample
}
