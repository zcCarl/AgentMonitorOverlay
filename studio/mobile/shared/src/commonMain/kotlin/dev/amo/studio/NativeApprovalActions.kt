package dev.amo.studio

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

@OptIn(ExperimentalLayoutApi::class)
@Composable internal fun NativeApprovalActions(item: JSONObject, choices: List<NativeApprovalChoice>, enabled: Boolean, onChoose: (String) -> Unit) {
    var confirming by rememberSaveable(item.str("id")) { mutableStateOf<String?>(null) }
    FlowRow(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        for (choice in choices) {
            SecondaryButton(choice.label, "approval-option-${choice.id}", enabled) {
                if (choice.warning == null) onChoose(choice.id) else confirming = choice.id
            }
        }
    }
    val choice = choices.firstOrNull { it.id == confirming }
    if (choice?.warning != null) {
        AlertDialog(
            onDismissRequest = { confirming = null },
            title = { Text(choice.label) },
            text = { Text(choice.warning) },
            confirmButton = {
                PrimaryButton("确认", "approval-confirm-option", enabled) {
                    confirming = null
                    onChoose(choice.id)
                }
            },
            dismissButton = { SecondaryButton("返回", "approval-back") { confirming = null } },
        )
    }
}
