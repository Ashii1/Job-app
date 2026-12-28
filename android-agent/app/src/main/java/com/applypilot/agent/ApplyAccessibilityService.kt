package com.applypilot.agent

import android.accessibilityservice.AccessibilityService
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

class ApplyAccessibilityService : AccessibilityService() {

    private var lastActionAt = 0L

    override fun onServiceConnected() {
        super.onServiceConnected()
        AgentState.isServiceConnected.value = true
        AgentState.log("Accessibility Agent connected (scoped to Naukri, LinkedIn, Indeed & Chrome).")
    }

    override fun onDestroy() {
        AgentState.isServiceConnected.value = false
        AgentState.isRunning.value = false
        super.onDestroy()
    }

    override fun onInterrupt() {
        AgentState.log("Agent interrupted by Android.")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (!AgentState.isRunning.value) return
        val now = System.currentTimeMillis()
        if (now - lastActionAt < 900L) return

        val root = rootInActiveWindow ?: return

        // Safety: Never automate password, OTP, or CAPTCHA screens.
        if (containsSensitivePrompt(root)) {
            AgentState.log("Paused on login / OTP / CAPTCHA screen — complete manually, then resume.")
            AgentState.isRunning.value = false
            return
        }

        // 1. Stop gracefully if portal confirms submission.
        if (hasAnyText(root, listOf("application sent", "applied successfully", "successfully applied", "application submitted"))) {
            val idx = AgentState.activeIndex.value
            if (idx in AgentState.jobs.indices) {
                AgentState.jobs[idx].status.value = "Applied"
                AgentState.appliedCount.value += 1
                AgentState.log("Confirmed Applied: " + AgentState.jobs[idx].company)
            }
            lastActionAt = now
            return
        }

        // 2. Skip already-applied roles cleanly.
        if (hasExactText(root, listOf("already applied", "applied"))) {
            val idx = AgentState.activeIndex.value
            if (idx in AgentState.jobs.indices && AgentState.jobs[idx].status.value == "Ready") {
                AgentState.jobs[idx].status.value = "Already Applied"
                AgentState.log("Skipped already-applied role: " + AgentState.jobs[idx].company)
            }
            lastActionAt = now
            return
        }

        // 3. Auto-fill empty EditText fields from saved CandidateRules.
        val filled = fillEmptyInputs(root)
        if (filled > 0) {
            AgentState.log("Auto-filled $filled field(s).")
            lastActionAt = now
            return
        }

        // 4. Advance multi-step buttons in order: Submit (only if autoSubmit ON) -> Review -> Next/Continue -> Apply.
        if (AgentState.autoSubmit.value) {
            if (clickButtonMatching(root, listOf("submit application", "submit your application", "save and apply", "submit"))) {
                val idx = AgentState.activeIndex.value
                if (idx in AgentState.jobs.indices) {
                    AgentState.jobs[idx].status.value = "Submitted"
                    AgentState.appliedCount.value += 1
                    AgentState.log("Clicked Submit for " + AgentState.jobs[idx].company)
                }
                lastActionAt = now
                return
            }
        }

        val stepLabels = listOf(
            "review your application",
            "review",
            "save and continue",
            "continue",
            "next",
            "easy apply",
            "apply now",
            "apply"
        )
        if (clickButtonMatching(root, stepLabels)) {
            AgentState.log("Clicked Apply / Next step automatically.")
            lastActionAt = now
        }
    }

    private fun containsSensitivePrompt(node: AccessibilityNodeInfo): Boolean {
        if (node.isPassword) return true
        val t = (node.text?.toString() ?: "").lowercase()
        if (t.contains("enter otp") || t.contains("verification code") || t.contains("verify you are human") || t.contains("captcha")) {
            return true
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            if (containsSensitivePrompt(child)) return true
        }
        return false
    }

    private fun fillEmptyInputs(node: AccessibilityNodeInfo): Int {
        var count = 0
        if (node.className?.toString() == "android.widget.EditText" && node.isEditable) {
            val existing = node.text?.toString()?.trim().orEmpty()
            if (existing.isEmpty()) {
                val hintVal = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    node.hintText?.toString()
                } else {
                    null
                }
                val hint = listOfNotNull(
                    hintVal,
                    node.contentDescription?.toString(),
                    node.viewIdResourceName
                ).joinToString(" ")
                val ans = AgentState.answerForHint(hint)
                if (ans.isNotBlank()) {
                    val args = Bundle()
                    args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, ans)
                    if (node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
                        count++
                    }
                }
            }
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            count += fillEmptyInputs(child)
        }
        return count
    }

    private fun clickButtonMatching(node: AccessibilityNodeInfo, labels: List<String>): Boolean {
        for (target in labels) {
            val matched = findClickableByLabel(node, target)
            if (matched != null && matched.isEnabled) {
                return matched.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            }
        }
        return false
    }

    private fun findClickableByLabel(node: AccessibilityNodeInfo, targetLower: String): AccessibilityNodeInfo? {
        val text = (node.text?.toString() ?: "").trim().lowercase()
        val desc = (node.contentDescription?.toString() ?: "").trim().lowercase()
        if ((text == targetLower || desc == targetLower || (targetLower.length > 5 && text.contains(targetLower))) && node.isClickable) {
            return node
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            val hit = findClickableByLabel(child, targetLower)
            if (hit != null) return hit
        }
        return null
    }

    private fun hasAnyText(node: AccessibilityNodeInfo, phrases: List<String>): Boolean {
        val t = (node.text?.toString() ?: "").lowercase()
        if (phrases.any { t.contains(it) }) return true
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            if (hasAnyText(child, phrases)) return true
        }
        return false
    }

    private fun hasExactText(node: AccessibilityNodeInfo, phrases: List<String>): Boolean {
        val t = (node.text?.toString() ?: "").trim().lowercase()
        if (phrases.any { t == it }) return true
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            if (hasExactText(child, phrases)) return true
        }
        return false
    }
}
