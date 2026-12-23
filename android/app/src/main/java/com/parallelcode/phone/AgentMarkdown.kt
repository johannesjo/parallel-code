package com.parallelcode.phone

import android.content.ActivityNotFoundException
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import com.mikepenz.markdown.compose.LazyMarkdownSuccess
import com.mikepenz.markdown.compose.MarkdownSuccess
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownTypography
import com.mikepenz.markdown.model.MarkdownAnnotator
import com.mikepenz.markdown.model.markdownAnnotator
import com.mikepenz.markdown.model.rememberMarkdownState
import org.intellij.markdown.IElementType
import org.intellij.markdown.MarkdownElementTypes
import org.intellij.markdown.ast.ASTNode
import org.intellij.markdown.ast.getTextInNode

private val WEB_LINK = Regex("^(?:https?://|mailto:).*", RegexOption.IGNORE_CASE)

/** Opens web links as before, and links to files on the computer with [openFile]. */
@Composable
private fun rememberLinkHandler(openFile: (FileLink) -> Unit): UriHandler {
    val system = LocalUriHandler.current
    val currentOpenFile by rememberUpdatedState(openFile)
    return remember(system) {
        object : UriHandler {
            override fun openUri(uri: String) {
                if (!WEB_LINK.matches(uri)) {
                    // Arbitrary app schemes name no file, so they stay closed.
                    linkedFile(uri)?.let { currentOpenFile(it) }
                    return
                }
                try {
                    system.openUri(uri)
                } catch (_: IllegalArgumentException) {
                    // Malformed links or a missing URL handler must not close the conversation.
                } catch (_: ActivityNotFoundException) {
                    // No installed app can handle this link.
                }
            }
        }
    }
}

/**
 * Links what names a file but is no link: inline code, as agents mostly cite files that
 * way, and embedded images, which show as their description. [openCited] takes the first,
 * [openLinked] the second, as only the second is relative to the document it is in.
 */
internal fun fileAnnotator(
    codeStyle: SpanStyle,
    imageStyle: SpanStyle?,
    openCited: (FileLink) -> Unit,
    openLinked: (FileLink) -> Unit,
): MarkdownAnnotator = markdownAnnotator(
    annotate = { content, child ->
        fun link(label: String, file: FileLink?, style: SpanStyle?, open: (FileLink) -> Unit): Boolean {
            if (file == null || isInLink(child)) return false
            withLink(LinkAnnotation.Clickable(file.path, TextLinkStyles(style)) { open(file) }) { append(label) }
            return true
        }
        when (child.type) {
            MarkdownElementTypes.CODE_SPAN -> {
                val code = child.getTextInNode(content).trim('`', ' ').toString()
                link(code, fileInCode(code), codeStyle, openCited)
            }
            MarkdownElementTypes.IMAGE -> {
                val target = child.textOf(MarkdownElementTypes.LINK_DESTINATION, content)
                val file = target?.let { linkedFile(it) }
                val description = child.textOf(MarkdownElementTypes.LINK_TEXT, content)
                val label = description?.removeSurrounding("[", "]")?.ifBlank { null } ?: file?.path.orEmpty()
                link(label, file, imageStyle, openLinked)
            }
            else -> false
        }
    },
)

/** The source text of the first [type] anywhere inside this node. */
private fun ASTNode.textOf(type: IElementType, content: String): String? =
    if (this.type == type) getTextInNode(content).toString() else children.firstNotNullOfOrNull { it.textOf(type, content) }

/** The renderer copies what a link wraps, and the copies no longer lead up to the document. */
private fun isInLink(node: ASTNode): Boolean =
    generateSequence(node.parent) { it.parent }.none { it.type == MarkdownElementTypes.MARKDOWN_FILE }

/**
 * Text an agent wrote, with its links. For a whole file, [document] is its path: links in it
 * start at its folder, and only what is on screen is laid out.
 */
@Composable
internal fun AgentMarkdown(text: String, openFile: (FileLink) -> Unit, modifier: Modifier, document: String? = null) {
    val typography = markdownTypography(
        h1 = MaterialTheme.typography.headlineSmall,
        h2 = MaterialTheme.typography.titleLarge,
        h3 = MaterialTheme.typography.titleMedium,
        h4 = MaterialTheme.typography.titleSmall,
        h5 = MaterialTheme.typography.titleSmall,
        h6 = MaterialTheme.typography.titleSmall,
        text = MaterialTheme.typography.bodyMedium,
        paragraph = MaterialTheme.typography.bodyMedium,
        ordered = MaterialTheme.typography.bodyMedium,
        bullet = MaterialTheme.typography.bodyMedium,
        list = MaterialTheme.typography.bodyMedium,
    )
    val openLinked = { link: FileLink -> openFile(if (document == null) link else fileLinkedFrom(document, link)) }
    val currentOpenFile by rememberUpdatedState(openFile)
    val currentOpenLinked by rememberUpdatedState(openLinked)
    val imageStyle = typography.textLink.style
    val codeStyle = typography.inlineCode.toSpanStyle().merge(imageStyle)
    val annotator = remember(codeStyle, imageStyle) {
        fileAnnotator(codeStyle, imageStyle, { currentOpenFile(it) }, { currentOpenLinked(it) })
    }
    CompositionLocalProvider(LocalUriHandler provides rememberLinkHandler(openLinked)) {
        SelectionContainer {
            Markdown(
                // Keep the previous rendering visible while a streamed update parses.
                markdownState = rememberMarkdownState(text, retainState = true),
                modifier = modifier,
                typography = typography,
                annotator = annotator,
                success = { state, components, inner ->
                    if (document != null) LazyMarkdownSuccess(state, components, inner, PaddingValues(16.dp))
                    else MarkdownSuccess(state, components, inner)
                },
                error = { Text(text, style = MaterialTheme.typography.bodyMedium) },
            )
        }
    }
}
