package com.parallelcode.phone

import org.json.JSONArray
import org.json.JSONObject

/** A model the desktop lets a phone pick for an agent; [label] is what to show, [efforts] its reasoning levels. */
data class AgentModel(val id: String, val label: String, val efforts: List<String> = emptyList())

/**
 * An agent the phone may start a task with. [models] is empty for an agent that
 * only runs with the model its desktop settings configure. [efforts] are the
 * reasoning levels it takes while no model is picked; older desktops list none.
 * [configuredModel] and [configuredEffort] are what "Default" keeps, empty when unknown.
 */
data class MobileAgentChoice(
    val id: String,
    val name: String,
    val isDefault: Boolean,
    val models: List<AgentModel>,
    val efforts: List<String> = emptyList(),
    val configuredModel: String = "",
    val configuredEffort: String = "",
) {
    /** The reasoning levels on offer with [modelId] picked; empty means the default model. */
    fun effortsFor(modelId: String): List<String> = models.find { it.id == modelId }?.efforts ?: efforts
}

private fun JSONObject.strings(key: String): List<String> {
    val list = optJSONArray(key) ?: return emptyList()
    return List(list.length()) { list.getString(it) }
}

/** Parsing for the desktop's agent list (GET /api/mobile/agents). */
internal fun parseAgentChoices(raw: String): List<MobileAgentChoice> {
    val list = JSONArray(raw)
    return List(list.length()) { i ->
        val agent = list.getJSONObject(i)
        val models = agent.optJSONArray("models") ?: JSONArray()
        MobileAgentChoice(
            id = agent.getString("id"),
            name = agent.getString("name"),
            isDefault = agent.optBoolean("isDefault", false),
            models = List(models.length()) { j ->
                val model = models.getJSONObject(j)
                val id = model.getString("id")
                AgentModel(id, model.optString("label").ifEmpty { id }, model.strings("efforts"))
            },
            efforts = agent.strings("efforts"),
            configuredModel = agent.optString("configuredModel"),
            configuredEffort = agent.optString("configuredEffort"),
        )
    }
}
