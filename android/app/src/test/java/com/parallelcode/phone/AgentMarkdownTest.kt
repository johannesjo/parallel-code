package com.parallelcode.phone

import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import com.mikepenz.markdown.annotator.DefaultAnnotatorSettings
import com.mikepenz.markdown.annotator.buildMarkdownAnnotatedString
import org.junit.Assert.assertEquals
import org.junit.Test

class AgentMarkdownTest {
    /** Renders [markdown], taps every file it links by itself, and tells what each tap opens. */
    private fun tapAll(markdown: String): List<String> {
        val opened = mutableListOf<String>()
        val annotator = fileAnnotator(
            SpanStyle(), SpanStyle(),
            openCited = { opened += "cited ${it.path}:${it.line}" },
            openLinked = { opened += "linked ${it.path}" },
        )
        val text = markdown.buildMarkdownAnnotatedString(TextStyle(), DefaultAnnotatorSettings(TextLinkStyles(), SpanStyle(), annotator))
        text.getLinkAnnotations(0, text.length).forEach { range ->
            val link = range.item
            if (link is LinkAnnotation.Clickable) {
                opened += text.substring(range.start, range.end)
                link.linkInteractionListener?.onClick(link)
            }
        }
        return opened
    }

    @Test
    fun opensAPathInInlineCodeFromTheTaskFolder() {
        assertEquals(listOf("src/app.ts:12", "cited src/app.ts:12"), tapAll("See **`src/app.ts:12`** and `npm test`."))
    }

    @Test
    fun opensAnEmbeddedImageAsALinkWithItsDescription() {
        assertEquals(listOf("Home page", "linked shots/a b.png"), tapAll("![Home page](shots/a%20b.png)"))
        assertEquals(listOf("shots/a.png", "linked shots/a.png"), tapAll("Done: ![](shots/a.png)"))
    }

    @Test
    fun leavesRealLinksAndWebImagesToTheirOwnHandling() {
        assertEquals(emptyList<String>(), tapAll("[`src/app.ts`](https://a.b/c) [**`src/b.ts`**](src/b.ts) ![x](https://a.b/c.png)"))
    }
}
