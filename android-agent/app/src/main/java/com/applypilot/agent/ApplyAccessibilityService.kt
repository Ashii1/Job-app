package com.applypilot.agent

import android.accessibilityservice.AccessibilityService
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.util.Locale

class ApplyAccessibilityService : AccessibilityService() {

    private var lastActionAt = 0L

    override fun onServiceConnected() {
        super.onServiceConnected()
        AgentState.init(applicationContext)
        AgentState.isServiceConnected.value = true
        AgentState.log("Accessibility Agent connected (Naukri, LinkedIn, Indeed & Chrome).")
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
        val pkg = event?.packageName?.toString().orEmpty()
        if (pkg == applicationContext.packageName) return

        val now = System.currentTimeMillis()
        if (now - lastActionAt < 900L) return

        val root = rootInActiveWindow ?: return
        val job = AgentState.activeJob()

        // Safety cap to prevent runaway looping on unexpected portal screens.
        if (AgentState.actionCountThisJob.value >= 35) {
            AgentState.stopAgent("Paused after 35 automatic steps — review remaining required fields manually.")
            return
        }

        // 1. Pause safely on login, password, OTP, or CAPTCHA screens.
        if (containsSensitivePrompt(root)) {
            if (job != null) AgentState.setJobStatus(job, JobStatus.PAUSED)
            AgentState.isRunning.value = false
            AgentState.log("Paused on login / OTP / CAPTCHA — complete it once, then tap Open & Auto-Apply again.")
            return
        }

        // 2. Detect confirmed application submission.
        val confirmPhrases = listOf(
            "application sent",
            "applied successfully",
            "successfully applied",
            "application submitted",
            "thank you for applying",
            "you've applied",
            "your application was sent"
        )
        if (hasAnyText(root, confirmPhrases)) {
            if (job != null && job.status.value != JobStatus.APPLIED) {
                AgentState.setJobStatus(job, JobStatus.APPLIED)
                AgentState.log("Confirmed Applied: ${job.company}!")
            }
            AgentState.isRunning.value = false
            lastActionAt = now
            return
        }

        // 3. Detect already-applied roles cleanly.
        if (hasExactText(root, listOf("already applied", "you applied"))) {
            if (job != null && job.status.value != JobStatus.APPLIED) {
                AgentState.setJobStatus(job, JobStatus.ALREADY_APPLIED)
                AgentState.log("Skipped already-applied role: ${job.company}.")
            }
            AgentState.isRunning.value = false
            lastActionAt = now
            return
        }

        // 4. If we just typed "India" into a Country dropdown combobox, select the popup option now.
        if (AgentState.awaitingCountryPickThisJob.value) {
            val targetCountry = AgentState.rules.value.country.ifBlank { "India" }.lowercase(Locale.getDefault())
            val option = findClickableOptionContaining(root, listOf("$targetCountry +91", "$targetCountry (+91)", targetCountry))
            if (option != null && option.isEnabled && option.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                AgentState.awaitingCountryPickThisJob.value = false
                AgentState.actionCountThisJob.value += 1
                AgentState.log("Selected country option: ${AgentState.rules.value.country.ifBlank { "India" }}.")
                lastActionAt = now
                return
            }
        }

        // 5. Fill empty fields (AND repair obvious Country/First Name/Last Name mismatches).
        val filled = fillAndRepairInputs(root)
        if (filled > 0) {
            AgentState.actionCountThisJob.value += 1
            AgentState.log("Auto-filled $filled form field(s).")
            lastActionAt = now
            return
        }

        // 6. On Greenhouse / Lever forms, click "Enter manually" under required Resume/CV (never Cover Letter!)
        // so the agent can paste plain-text resume without needing Chrome's system file picker.
        if (!AgentState.resumeManualClickedThisJob.value && AgentState.rules.value.resumeText.isNotBlank()) {
            val manualResumeBtn = findResumeEnterManuallyButton(root)
            if (manualResumeBtn != null && manualResumeBtn.isEnabled && manualResumeBtn.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                AgentState.resumeManualClickedThisJob.value = true
                AgentState.actionCountThisJob.value += 1
                AgentState.log("Opened Resume 'Enter manually' to paste your saved resume.")
                lastActionAt = now
                return
            }
        }

        // 7. Auto-answer unchecked Yes/No radio groups & screening toggles.
        if (answerYesNoPrompts(root)) {
            AgentState.actionCountThisJob.value += 1
            lastActionAt = now
            return
        }

        // 8. Click Submit (only when autoSubmit is enabled).
        if (AgentState.autoSubmit.value) {
            val submitLabels = listOf(
                "submit application",
                "submit your application",
                "save and apply",
                "confirm and apply",
                "submit"
            )
            if (clickButtonMatching(root, submitLabels)) {
                AgentState.actionCountThisJob.value += 1
                AgentState.log("Clicked Submit button for ${job?.company ?: "job"}.")
                lastActionAt = now
                return
            }
        }

        // 9. Advance multi-step buttons & Naukri chatbot replies.
        val stepLabels = listOf(
            "review your application",
            "review",
            "save and continue",
            "continue to apply",
            "continue",
            "next question",
            "next",
            "send",
            "save",
            "done",
            "easy apply",
            "apply for this job",
            "apply on company site",
            "apply now",
            "apply"
        )
        if (clickButtonMatching(root, stepLabels)) {
            AgentState.actionCountThisJob.value += 1
            AgentState.log("Clicked Apply / Next step automatically.")
            lastActionAt = now
            return
        }

        // 10. Scroll down up to 8 times on long Greenhouse/Lever/Workday application forms to reach Submit.
        if (AgentState.scrollCountThisJob.value < 8) {
            val scrollable = findScrollableNode(root)
            if (scrollable != null && scrollable.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) {
                AgentState.scrollCountThisJob.value += 1
                AgentState.actionCountThisJob.value += 1
                AgentState.log("Scrolling down (${AgentState.scrollCountThisJob.value}/8) to fill & submit...")
                lastActionAt = now
            }
        }
    }

    private fun containsSensitivePrompt(node: AccessibilityNodeInfo): Boolean {
        if (node.isPassword) return true
        val t = (node.text?.toString() ?: "").lowercase(Locale.getDefault())
        if (
            t.contains("enter otp") ||
            t.contains("one-time password") ||
            t.contains("verification code") ||
            t.contains("verify you are human") ||
            t.contains("captcha") ||
            t.contains("sign in to apply") ||
            t.contains("enter your password")
        ) {
            return true
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            if (containsSensitivePrompt(child)) return true
        }
        return false
    }

    private fun resolveOwnLabel(node: AccessibilityNodeInfo): String {
        val hintVal = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            node.hintText?.toString()
        } else {
            null
        }
        return listOfNotNull(
            hintVal,
            node.contentDescription?.toString(),
            node.viewIdResourceName
        ).joinToString(" ").trim()
    }

    private fun resolveFallbackLabel(node: AccessibilityNodeInfo): String {
        val parent = node.parent ?: return ""
        // Find node's index in its parent and inspect ONLY the immediately preceding label
        // (avoids merging unrelated side-by-side columns like Country * and Phone *).
        var selfIdx = -1
        for (i in 0 until parent.childCount) {
            if (parent.getChild(i) == node) {
                selfIdx = i
                break
            }
        }
        if (selfIdx > 0) {
            val prev = parent.getChild(selfIdx - 1)
            val txt = prev?.text?.toString()?.trim().orEmpty()
            if (txt.length in 2..90 && prev?.className?.toString() != "android.widget.EditText") {
                return txt
            }
        }
        // Only if the parent is a tight single-field wrapper (<= 2 children), check its non-EditText child.
        if (parent.childCount <= 2) {
            for (i in 0 until parent.childCount) {
                val sib = parent.getChild(i) ?: continue
                if (sib != node && sib.className?.toString() != "android.widget.EditText") {
                    val txt = sib.text?.toString()?.trim().orEmpty()
                    if (txt.length in 2..90) return txt
                }
            }
        }
        return ""
    }

    private fun shouldRepairMisfilledValue(labelLow: String, existing: String, desired: String): Boolean {
        if (existing.isEmpty() || existing == desired) return false
        val fullNameLow = AgentState.rules.value.fullName.lowercase(Locale.getDefault())
        val existingLow = existing.lowercase(Locale.getDefault())
        // Fix First/Preferred First/Last Name if previously filled with the full name.
        if ((labelLow.contains("first name") || labelLow.contains("preferred first") || labelLow.contains("last name")) &&
            existingLow == fullNameLow
        ) {
            return true
        }
        // Fix Country field if a phone number (+91-9585...) was accidentally typed into it.
        if (labelLow.contains("country") && !labelLow.contains("code") && existing.any { it.isDigit() }) {
            return true
        }
        return false
    }

    private fun fillAndRepairInputs(node: AccessibilityNodeInfo): Int {
        var count = 0
        if (node.className?.toString() == "android.widget.EditText" && node.isEditable) {
            val existing = node.text?.toString()?.trim().orEmpty()
            val ownLabel = resolveOwnLabel(node)
            var effectiveLabel = ownLabel
            var ans = AgentState.answerForHint(ownLabel)
            if (ans.isBlank()) {
                val fb = resolveFallbackLabel(node)
                if (fb.isNotBlank()) {
                    effectiveLabel = "$ownLabel $fb".trim()
                    ans = AgentState.answerForHint(fb)
                }
            }
            val labelLow = effectiveLabel.lowercase(Locale.getDefault())

            if (ans.isNotBlank() && (existing.isEmpty() || shouldRepairMisfilledValue(labelLow, existing, ans))) {
                val args = Bundle().apply {
                    putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, ans)
                }
                if (node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
                    count++
                    if (labelLow.contains("country") && !labelLow.contains("code")) {
                        AgentState.awaitingCountryPickThisJob.value = true
                    }
                }
            }
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            count += fillAndRepairInputs(child)
        }
        return count
    }

    private fun findResumeEnterManuallyButton(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        var inResumeSection = false
        var found: AccessibilityNodeInfo? = null

        fun walk(node: AccessibilityNodeInfo) {
            if (found != null) return
            val txt = (node.text?.toString() ?: node.contentDescription?.toString() ?: "")
                .trim()
                .lowercase(Locale.getDefault())
            if (txt.startsWith("resume/cv") || txt == "resume" || txt == "resume *") {
                inResumeSection = true
            } else if (txt.startsWith("cover letter")) {
                inResumeSection = false
            }
            if (inResumeSection && txt == "enter manually" && node.isClickable) {
                found = node
                return
            }
            for (i in 0 until node.childCount) {
                val child = node.getChild(i) ?: continue
                walk(child)
                if (found != null) return
            }
        }

        walk(root)
        return found
    }

    private fun findClickableOptionContaining(node: AccessibilityNodeInfo, phrases: List<String>): AccessibilityNodeInfo? {
        val text = (node.text?.toString() ?: "").trim().lowercase(Locale.getDefault())
        val desc = (node.contentDescription?.toString() ?: "").trim().lowercase(Locale.getDefault())
        if (node.isClickable && node.className?.toString() != "android.widget.EditText") {
            if (phrases.any { text == it || text.startsWith(it) || desc == it }) {
                return node
            }
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            val hit = findClickableOptionContaining(child, phrases)
            if (hit != null) return hit
        }
        return null
    }

    private fun answerYesNoPrompts(node: AccessibilityNodeInfo): Boolean {
        if (node.childCount in 2..6) {
            var hasYes = false
            var hasNo = false
            var yesNode: AccessibilityNodeInfo? = null
            var noNode: AccessibilityNodeInfo? = null
            var alreadyChecked = false
            val contextTexts = mutableListOf<String>()

            for (i in 0 until node.childCount) {
                val c = node.getChild(i) ?: continue
                val t = (c.text?.toString() ?: c.contentDescription?.toString() ?: "").trim()
                val low = t.lowercase(Locale.getDefault())
                if (c.isChecked) alreadyChecked = true
                if (low == "yes" && c.isClickable) {
                    hasYes = true
                    yesNode = c
                } else if (low == "no" && c.isClickable) {
                    hasNo = true
                    noNode = c
                } else if (t.length in 4..180) {
                    contextTexts.add(t)
                }
            }

            if (hasYes && hasNo && !alreadyChecked) {
                val qContext = contextTexts.joinToString(" ") + " " + resolveFallbackLabel(node)
                val choice = AgentState.yesNoPreferenceForQuestion(qContext)
                val target = if (choice == "Yes") yesNode else if (choice == "No") noNode else null
                if (target != null && target.isEnabled && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                    AgentState.log("Auto-selected '$choice' for screening question.")
                    return true
                }
            }
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            if (answerYesNoPrompts(child)) return true
        }
        return false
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
        val text = (node.text?.toString() ?: "").trim().lowercase(Locale.getDefault())
        val desc = (node.contentDescription?.toString() ?: "").trim().lowercase(Locale.getDefault())
        val exactMatch = text == targetLower || desc == targetLower
        val containsMatch = targetLower.length > 5 && (text.contains(targetLower) || desc.contains(targetLower))
        if ((exactMatch || containsMatch) && node.isClickable) {
            return node
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            val hit = findClickableByLabel(child, targetLower)
            if (hit != null) return hit
        }
        return null
    }

    private fun findScrollableNode(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (node.isScrollable) return node
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            val hit = findScrollableNode(child)
            if (hit != null) return hit
        }
        return null
    }

    private fun hasAnyText(node: AccessibilityNodeInfo, phrases: List<String>): Boolean {
        val t = (node.text?.toString() ?: "").lowercase(Locale.getDefault())
        if (phrases.any { t.contains(it) }) return true
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            if (hasAnyText(child, phrases)) return true
        }
        return false
    }

    private fun hasExactText(node: AccessibilityNodeInfo, phrases: List<String>): Boolean {
        val t = (node.text?.toString() ?: "").trim().lowercase(Locale.getDefault())
        if (phrases.any { t == it }) return true
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            if (hasExactText(child, phrases)) return true
        }
        return false
    }
}
