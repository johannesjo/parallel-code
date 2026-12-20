package com.parallelcode.phone

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatModelsTest {
    private fun state(extra: String) = parseChatState(JSONObject("""{"status":"ready","items":[],"requests":[]$extra}"""))

    private val models = """"models":[
        {"model":"gpt-a","displayName":"GPT A","defaultReasoningEffort":"medium",
         "supportedReasoningEfforts":[{"reasoningEffort":"low","description":"Quick"},{"reasoningEffort":"medium","description":""}]},
        {"model":"gpt-b","displayName":"","defaultReasoningEffort":"","supportedReasoningEfforts":[]}]"""

    /** Records the actions a screen sends, over the demo for everything else. */
    private class RecordingClient : PhoneClient by DemoSession() {
        val sent = mutableListOf<JSONObject>()
        override suspend fun sendChatAction(agentId: String, action: String, params: JSONObject) {
            sent += chatActionMessage(agentId, action, params)
        }
    }

    @Test
    fun parsesTheModelsAndLevelsTheDesktopReports() {
        val chat = state(""","model":"gpt-a","reasoningEffort":"low",$models""")
        assertEquals(
            listOf(
                ChatModel("gpt-a", "GPT A", "medium", listOf("low", "medium")),
                ChatModel("gpt-b", "gpt-b", null, emptyList()),
            ),
            chat.models,
        )
        assertEquals("GPT A", chat.selectedModel?.displayName)
        assertEquals("low", chat.effectiveReasoningEffort)
    }

    @Test
    fun fallsBackToTheModelsDefaultLevel() {
        assertEquals("medium", state(""","model":"gpt-a",$models""").effectiveReasoningEffort)
        assertNull(state(""","model":"gpt-b",$models""").effectiveReasoningEffort)
        assertNull(state(""","model":"unlisted",$models""").selectedModel)
    }

    @Test
    fun reportsNoChoicesForAnOlderDesktop() {
        val chat = state(""","model":"gpt-a"""")
        assertTrue(chat.models.isEmpty())
        assertNull(chat.selectedModel)
        assertNull(chat.effectiveReasoningEffort)
    }

    @Test
    fun sendsTheDesktopsSelectModelAction() = runBlocking<Unit> {
        val client = RecordingClient()
        client.selectChatModel("agent-1", "gpt-a", "low")
        client.selectChatModel("agent-1", "gpt-b", null)
        val (withLevel, modelOnly) = client.sent
        for (message in client.sent) {
            assertEquals("chat-action", message.getString("type"))
            assertEquals("agent-1", message.getString("agentId"))
            assertEquals("selectModel", message.getString("action"))
        }
        assertEquals("gpt-a", withLevel.getJSONObject("params").getString("model"))
        assertEquals("low", withLevel.getJSONObject("params").getString("reasoningEffort"))
        // The desktop rejects a null level: no choice must leave the key out.
        assertEquals("""{"model":"gpt-b"}""", modelOnly.getJSONObject("params").toString())
    }

    @Test
    fun labelsLevelsLikeTheDesktop() {
        assertEquals("High", reasoningEffortLabel("high"))
    }
}
