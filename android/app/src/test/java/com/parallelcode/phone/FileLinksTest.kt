package com.parallelcode.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FileLinksTest {
    @Test
    fun readsTheFileAndLineALinkNames() {
        assertEquals(FileLink("docs/plan.md"), linkedFile("docs/plan.md"))
        assertEquals(FileLink("src/app.ts", 12), linkedFile("src/app.ts:12:3"))
        assertEquals(FileLink("src/app.ts", 12), linkedFile("src/app.ts:12-20"))
        assertEquals(FileLink("src/app.ts", 12), fileInCode("src/app.ts:12-20"))
        assertEquals(FileLink("README.md", 4), linkedFile("README.md:4"))
        assertEquals(FileLink("src/app.ts", 7), linkedFile("src/app.ts#L7-L9"))
        assertEquals(FileLink("docs/plan.md"), linkedFile("docs/plan.md#goals"))
        assertEquals(FileLink("/home/me/a b+c.png"), linkedFile("file:///home/me/a%20b+c.png?x=1"))
        assertEquals(FileLink("C:/work/a.md", 2), linkedFile("file:///C:/work/a.md:2"))
        assertEquals(FileLink("C:\\work\\a.md"), linkedFile("C:\\work\\a.md"))
        assertEquals(FileLink("100%.md"), linkedFile("<100%.md>"))
    }

    @Test
    fun leavesOtherLinksAlone() {
        listOf(
            "", "#goals", "https://example.com/a.md", "mailto:a@b.c", "javascript:alert(1)",
            "intent://x", "localhost:3000", "//host/share.md", "\\\\host\\share.md", "file://host/share.md",
            "www.example.com", "www.example.com/a.md", "127.0.0.1:3000", "192.168.0.2/a.md",
        ).forEach { assertNull(it, linkedFile(it)) }
    }

    @Test
    fun linksInlineCodeOnlyWhenItNamesAFileInAFolder() {
        listOf("src/app.ts", "src/app.ts:12", "/tmp/shot.png", "./a/b.md", ".github/workflows/ci.yml", "file:///tmp/a.md",
            "src/routes/[id]/page.tsx:3", "app/(group)/page.tsx", "pages/[...slug].tsx")
            .forEach { assertNotNull(it, fileInCode(it)) }
        listOf("Node.js", "props.task", "npm run check", "origin/main", "../up/a.md", "a/b", "v1/2.3", "https://a.b/c.md", "www.a.b/c.md", "~/notes/a.md", "load(a/b.js)")
            .forEach { assertNull(it, fileInCode(it)) }
    }

    @Test
    fun resolvesALinkAgainstTheDocumentItIsIn() {
        assertEquals("docs/../src/a.ts", fileLinkedFrom("docs/plan.md", FileLink("../src/a.ts")).path)
        assertEquals("/w/docs/b.md", fileLinkedFrom("/w/docs/plan.md", FileLink("b.md")).path)
        assertEquals("C:\\w\\docs\\b.md", fileLinkedFrom("C:\\w\\docs\\plan.md", FileLink("b.md")).path)
        assertEquals("b.md", fileLinkedFrom("README.md", FileLink("b.md")).path)
        assertEquals("/tmp/b.md", fileLinkedFrom("docs/plan.md", FileLink("/tmp/b.md")).path)
    }

    @Test
    fun shrinksOnlyImagesTooBigToDraw() {
        assertEquals(1, imageSampleSize(1200, 8000))
        assertEquals(2, imageSampleSize(1000, 9000))
        assertEquals(2, imageSampleSize(8000, 6000))
    }

    @Test
    fun tellsImagesAndMarkdownApartFromOtherText() {
        assertTrue(isImageFile("shots/Home.PNG"))
        assertFalse(isImageFile("logo.svg"))
        assertTrue(isMarkdownFile("docs/plan.md"))
        assertFalse(isMarkdownFile("src/app.ts"))
    }

    @Test
    fun readsTheDesktopsAnswer() {
        assertEquals(TaskFile("hi", true), TaskFile.from(JSONObject("""{"content":"hi","truncated":true}""")))
    }
}
