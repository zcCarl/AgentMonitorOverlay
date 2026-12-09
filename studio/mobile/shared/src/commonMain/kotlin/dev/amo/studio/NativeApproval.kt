package dev.amo.studio

internal data class NativeApprovalChoice(val id: String, val label: String, val warning: String?)

internal fun nativeApprovalChoices(item: JSONObject): List<NativeApprovalChoice> =
    item.objects("choices").mapNotNull { choice ->
        val id = (choice.opt("id") as? String)?.takeIf { it.isNotEmpty() && it.length <= 512 }
        val label = (choice.opt("label") as? String)?.takeIf(String::isNotBlank)
        if (id == null || label == null) null
        else NativeApprovalChoice(id, label, (choice.opt("warning") as? String)?.takeIf(String::isNotBlank))
    }.distinctBy { it.id }

internal fun nativeApprovalRequest(item: JSONObject, optionId: String): JSONObject =
    JSONObject()
        .put("approvalId", item.str("approvalId", item.str("id")))
        .put("decision", JSONObject().put("optionId", optionId))
