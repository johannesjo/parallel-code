package com.parallelcode.phone

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/**
 * Model and reasoning level for the next message, as on the desktop composer's bottom edge.
 * Hidden when the desktop reports no models; the level is hidden for a model without levels.
 */
@Composable
internal fun ChatModelPicker(chat: ChatState, enabled: Boolean, onSelect: (model: String, effort: String?) -> Unit) {
    if (chat.models.isEmpty()) return
    val selected = chat.selectedModel
    Row {
        ChoiceMenu(
            name = "Model",
            value = selected?.displayName ?: chat.model,
            options = chat.models.map { it.model to it.displayName },
            selected = chat.model,
            enabled = enabled,
            modifier = Modifier.weight(1f, fill = false),
        ) { onSelect(it, null) }
        if (selected != null && selected.reasoningEfforts.isNotEmpty()) {
            val effort = chat.effectiveReasoningEffort
            ChoiceMenu(
                name = "Reasoning level",
                value = effort?.let(::reasoningEffortLabel),
                options = selected.reasoningEfforts.map { it to reasoningEffortLabel(it) },
                selected = effort,
                enabled = enabled,
            ) { onSelect(selected.model, it) }
        }
    }
}

/** Display form of a reasoning level, which the agents report lowercase. */
internal fun reasoningEffortLabel(effort: String): String = effort.replaceFirstChar { it.uppercaseChar() }

/** A quiet button showing [value], or [name] while there is none, that lists [options] (id to label). */
@Composable
private fun ChoiceMenu(
    name: String,
    value: String?,
    options: List<Pair<String, String>>,
    selected: String?,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    onPick: (String) -> Unit,
) {
    // Keyed on enabled: a menu cut off by the agent starting work must not reopen once it is done.
    var open by remember(enabled) { mutableStateOf(false) }
    Box(modifier) {
        TextButton(
            onClick = { open = true },
            enabled = enabled,
            colors = ButtonDefaults.textButtonColors(contentColor = AppTheme.extra.textMuted),
            contentPadding = PaddingValues(start = 8.dp, end = 2.dp),
            modifier = Modifier.semantics { contentDescription = if (value == null) name else "$name: $value" },
        ) {
            Text(
                value ?: name,
                Modifier.weight(1f, fill = false),
                style = MaterialTheme.typography.bodySmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Icon(Icons.Filled.ArrowDropDown, contentDescription = null)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            options.forEach { (id, label) ->
                DropdownMenuItem(
                    text = { Text(label) },
                    trailingIcon = if (id == selected) {
                        { Icon(Icons.Filled.Check, contentDescription = "Selected") }
                    } else {
                        null
                    },
                    onClick = {
                        // The closing menu still takes taps while it animates out: pick only once.
                        if (!open) return@DropdownMenuItem
                        open = false
                        if (id != selected) onPick(id)
                    },
                )
            }
        }
    }
}
