package com.parallelcode.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TaskNotesTest {
    @Test
    fun aRefusedSaveCarriesTheNotesOnTheComputer() {
        val body = JSONObject("""{"error":"These notes changed on your computer.","notes":"Newer","version":"v2"}""")
        assertEquals(TaskNotes("Newer", "v2"), newerNotes(ApiException("changed", 409, body)))
    }

    @Test
    fun otherFailuresAreNotConflicts() {
        assertNull(newerNotes(ApiException("Request failed (409).", 409)))
        assertNull(newerNotes(ApiException("offline")))
        assertNull(newerNotes(ApiException("failed", 500, JSONObject("""{"error":"x","notes":"y"}"""))))
    }

    @Test
    fun anOlderDesktopSendsNoVersion() {
        assertEquals(TaskNotes("Text", null), parseTaskNotes(JSONObject("""{"notes":"Text"}""")))
        assertNull(parseTaskNotes(JSONObject("""{"ok":true}""")).version)
    }
}
