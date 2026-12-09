package dev.amo.studio

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class NativeApprovalTest {
    @Test fun preservesProviderChoicesAndSendsTheExactNativeId() {
        val item = JSONObject("""{"approvalId":"a-1","choices":[{"id":"allow","label":"仅允许这次"},{"id":"vendor: allow with scope","label":"对此会话始终允许","warning":"这会保存对此会话的授权"},{"id":"amo:cancel","label":"取消操作"}]}""")
        val choices = nativeApprovalChoices(item)
        assertEquals(listOf("仅允许这次", "对此会话始终允许", "取消操作"), choices.map { it.label })
        assertEquals("这会保存对此会话的授权", choices[1].warning)
        val request = nativeApprovalRequest(item, choices[1].id)
        assertEquals("a-1", request.str("approvalId"))
        assertEquals("vendor: allow with scope", request.optJSONObject("decision")?.str("optionId"))
        assertEquals("amo:cancel", nativeApprovalRequest(item, choices.last().id).optJSONObject("decision")?.str("optionId"))
    }

    @Test fun filtersMalformedAndDuplicateChoicesAndKeepsLegacyApprovals() {
        val bad = JSONObject("""{"choices":[{"id":"cmd","label":"确认"},{"id":"cmd","label":"重复"},{"id":"","label":"无编号"},{"id":"blank","label":""}]}""")
        assertEquals(listOf("cmd"), nativeApprovalChoices(bad).map { it.id })
        assertTrue(nativeApprovalChoices(JSONObject("""{"id":"old"}""")).isEmpty())
    }
}
