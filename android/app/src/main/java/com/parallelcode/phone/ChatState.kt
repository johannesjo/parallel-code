package com.parallelcode.phone

import org.json.JSONArray
import org.json.JSONObject

// Mirrors AgentChatState in electron/shared/agent-chat-types.ts: the parts the phone shows.

data class ChatActivity(val type: String, val label: String, val status: String, val command: String?)

data class ChatItem(val id: String, val kind: String, val text: String, val activity: ChatActivity?)

data class ChatOption(val label: String, val description: String)

data class ChatQuestion(
    val id: String,
    val question: String,
    val isSecret: Boolean,
    val multiSelect: Boolean,
    val options: List<ChatOption>,
)

/** One file's proposed change: unified-diff lines, and the counts for the whole change. */
data class ChatDiff(val path: String, val diff: String, val added: Int, val removed: Int)

/**
 * [id] keeps the desktop's type (string or number): the respond action must send it back as is.
 * [partial] says that [text] leaves out some of the call's arguments, which only [details] shows; older desktops never set it.
 */
data class ChatRequest(
    val id: Any,
    val kind: String,
    val text: String,
    val action: String?,
    val details: String?,
    val questions: List<ChatQuestion>,
    val defaultToNo: Boolean,
    val canAlwaysAllow: Boolean,
    val alwaysAllowNote: String?,
    val diffs: List<ChatDiff>,
    val partial: Boolean = false,
)

/** A model the running chat can switch to, with the reasoning levels it accepts (none for some). */
data class ChatModel(
    val model: String,
    val displayName: String,
    val defaultReasoningEffort: String?,
    val reasoningEfforts: List<String>,
)

/** [models] is empty when the chat or an older desktop reports no choices. */
data class ChatState(
    val status: String,
    val model: String?,
    val reasoningEffort: String?,
    val models: List<ChatModel>,
    val items: List<ChatItem>,
    val requests: List<ChatRequest>,
    val error: String?,
) {
    /** The entry for the model the next message would use, if the desktop lists it. */
    val selectedModel: ChatModel? get() = models.find { it.model == model }

    /** The level the next message would use: the explicit choice, else the model's own default. */
    val effectiveReasoningEffort: String? get() = reasoningEffort ?: selectedModel?.defaultReasoningEffort
}

private fun JSONObject.stringOrNull(key: String): String? =
    if (has(key) && !isNull(key)) optString(key) else null

private inline fun <T> JSONArray?.mapObjects(transform: (JSONObject) -> T): List<T> =
    if (this == null) emptyList() else List(length()) { transform(getJSONObject(it)) }

fun parseChatState(json: JSONObject) = ChatState(
    status = json.optString("status", "starting"),
    model = json.stringOrNull("model"),
    reasoningEffort = json.stringOrNull("reasoningEffort"),
    models = json.optJSONArray("models").mapObjects { model ->
        val id = model.optString("model")
        ChatModel(
            model = id,
            displayName = model.optString("displayName").ifEmpty { id },
            defaultReasoningEffort = model.stringOrNull("defaultReasoningEffort")?.ifEmpty { null },
            reasoningEfforts = model.optJSONArray("supportedReasoningEfforts").mapObjects { it.optString("reasoningEffort") },
        )
    },
    items = json.optJSONArray("items").mapObjects { item ->
        ChatItem(
            id = item.optString("id"),
            kind = item.optString("kind"),
            text = item.optString("text"),
            activity = item.optJSONObject("activity")?.let {
                ChatActivity(it.optString("type"), it.optString("label"), it.optString("status"), it.stringOrNull("command"))
            },
        )
    },
    requests = json.optJSONArray("requests").mapObjects { request ->
        ChatRequest(
            id = request.get("id"),
            kind = request.optString("kind"),
            text = request.optString("text"),
            action = request.stringOrNull("action"),
            details = request.stringOrNull("details"),
            questions = request.optJSONArray("questions").mapObjects { q ->
                ChatQuestion(
                    id = q.optString("id"),
                    question = q.optString("question"),
                    isSecret = q.optBoolean("isSecret"),
                    multiSelect = q.optBoolean("multiSelect"),
                    options = q.optJSONArray("options").mapObjects { ChatOption(it.optString("label"), it.optString("description")) },
                )
            },
            defaultToNo = request.optBoolean("defaultToNo"),
            canAlwaysAllow = request.optBoolean("canAlwaysAllow"),
            alwaysAllowNote = request.stringOrNull("alwaysAllowNote"),
            diffs = request.optJSONArray("diffs").mapObjects {
                ChatDiff(it.optString("path"), it.optString("diff"), it.optInt("added"), it.optInt("removed"))
            },
            partial = request.optBoolean("partial"),
        )
    },
    error = json.stringOrNull("error"),
)

/** The message for one of the desktop's chat actions; the sender adds its requestId. */
internal fun chatActionMessage(agentId: String, action: String, params: JSONObject): JSONObject = JSONObject()
    .put("type", "chat-action")
    .put("agentId", agentId)
    .put("action", action)
    .put("params", params)

/** Changes what the chat's next message uses. Without [reasoningEffort] the desktop picks the model's default. */
internal suspend fun PhoneClient.selectChatModel(agentId: String, model: String, reasoningEffort: String?) =
    // JSONObject.put drops the key for a null value, which is how the desktop expects "no choice".
    sendChatAction(agentId, "selectModel", JSONObject().put("model", model).put("reasoningEffort", reasoningEffort))
