package com.applypilot.agent

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Color
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.LinearLayout
import android.widget.TextView
import java.util.Locale
import java.util.concurrent.Executors

class ApplyAccessibilityService : AccessibilityService() {

    private val mainHandler = Handler(Looper.getMainLooper())
    private val aiExecutor = Executors.newSingleThreadExecutor()
    private var aiInFlight = false
    private var lastTickAt = 0L

    private var overlayView: LinearLayout? = null
    private var overlayText: TextView? = null
    private var windowManager: WindowManager? = null

    private val tickRunnable = object : Runnable {
        override fun run() {
            if (AgentState.isRunning.value) {
                runAgentCycle()
                mainHandler.postDelayed(this, 1100L)
            } else {
                hideOverlay()
                mainHandler.postDelayed(this, 1500L)
            }
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        AgentState.init(applicationContext)
        AgentState.isServiceConnected.value = true
        windowManager = getSystemService(WINDOW_SERVICE) as? WindowManager
        AgentState.log("AI Accessibility Agent connected (Page Analyzer + Gesture Tap + Overlay).")
        mainHandler.removeCallbacks(tickRunnable)
        mainHandler.postDelayed(tickRunnable, 900L)
    }

    override fun onDestroy() {
        mainHandler.removeCallbacks(tickRunnable)
        aiExecutor.shutdownNow()
        hideOverlay()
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
        if (pkg == applicationContext.packageName) {
            hideOverlay()
            return
        }
        if (isIgnoredSystemPackage(pkg)) return
        val now = System.currentTimeMillis()
        if (now - lastTickAt >= 650L) {
            runAgentCycle()
        }
    }

    private fun isIgnoredSystemPackage(pkg: String): Boolean {
        if (pkg.isBlank()) return true
        val p = pkg.lowercase(Locale.getDefault())
        return p == applicationContext.packageName.lowercase(Locale.getDefault()) ||
            p == "com.android.systemui" ||
            p.contains("launcher") ||
            p.contains("inputmethod") ||
            p.contains("honeyboard") ||
            p.contains("gboard") ||
            p.contains("swiftkey") ||
            p.contains("permissioncontroller")
    }

    private fun runAgentCycle() {
        if (!AgentState.isRunning.value || aiInFlight) return
        val root = rootInActiveWindow ?: return
        val pkg = root.packageName?.toString().orEmpty()
        if (pkg == applicationContext.packageName) {
            hideOverlay()
            return
        }
        if (isIgnoredSystemPackage(pkg)) return

        lastTickAt = System.currentTimeMillis()
        val job = AgentState.activeJob()
        val snapshot = PageAnalyzer.analyze(root, pkg)
        showOverlay(AgentState.liveStatusText.value)

        // Track scroll effectiveness so we never endlessly scroll at bottom of page.
        if (snapshot.screenHash != AgentState.lastScreenHash) {
            AgentState.lastScreenHash = snapshot.screenHash
            AgentState.unchangedScrolls = 0
        }

        if (AgentState.actionCountThisJob.value >= 38) {
            stopWithStatus("Paused after 38 steps — check page manually.")
            return
        }

        // 0. Wait politely while portal finishes loading spinner.
        if (snapshot.pageType == PageType.LOADING) {
            AgentState.loadingWaits += 1
            updateStatus("Loading ${snapshot.portalLabel()}...")
            if (AgentState.loadingWaits >= 6) {
                AgentState.loadingWaits = 0
                tryScrollForward(root, snapshot, "Waiting finished — scanning page...")
            }
            return
        }
        AgentState.loadingWaits = 0

        // 1. Hard safety stop on Password / OTP / CAPTCHA / Login screens.
        if (snapshot.pageType == PageType.SENSITIVE_AUTH) {
            if (job != null) AgentState.setJobStatus(job, JobStatus.PAUSED)
            AgentState.isRunning.value = false
            updateStatus("Paused: Complete Login/OTP")
            AgentState.log("[${snapshot.portalLabel()}] SENSITIVE_AUTH detected — paused for you to sign in or pass OTP/CAPTCHA.")
            return
        }

        // 2. Confirmed application submitted.
        if (snapshot.pageType == PageType.CONFIRMATION) {
            if (job != null && job.status.value != JobStatus.APPLIED) {
                AgentState.setJobStatus(job, JobStatus.APPLIED)
            }
            AgentState.log("[${snapshot.portalLabel()}] Confirmation detected — marked ${job?.company ?: "job"} as Applied!")
            advanceOrStop("Applied to ${job?.company ?: "job"}!", 2000L, job?.id)
            return
        }

        // 3. Already applied.
        if (snapshot.pageType == PageType.ALREADY_APPLIED) {
            if (job != null && job.status.value != JobStatus.APPLIED) {
                AgentState.setJobStatus(job, JobStatus.ALREADY_APPLIED)
            }
            AgentState.log("[${snapshot.portalLabel()}] Already applied to ${job?.company ?: "job"} — skipped.")
            advanceOrStop("Already applied — next...", 1600L, job?.id)
            return
        }

        // 4. Dismiss cookie / notification popups blocking the job page.
        if (snapshot.pageType == PageType.POPUP_OR_COOKIE) {
            val dismissBtn = findBestButton(snapshot.buttons, listOf("accept all", "accept cookies", "allow all", "got it", "not now", "maybe later", "no thanks"))
            if (dismissBtn != null) {
                AgentState.actionCountThisJob.value += 1
                updateStatus("Dismissing popup...")
                AgentState.log("[${snapshot.portalLabel()}] Dismissing '${dismissBtn.label}'.")
                tapElement(dismissBtn)
                return
            }
        }

        // 5. If we just typed "India" into a Country combobox, pick the matching dropdown option.
        if (AgentState.awaitingCountryPickThisJob.value) {
            val targetCountry = AgentState.rules.value.country.ifBlank { "India" }.lowercase(Locale.getDefault())
            val option = snapshot.buttons.firstOrNull { btn ->
                val l = btn.label.lowercase(Locale.getDefault())
                l == targetCountry || l.startsWith("$targetCountry +") || l.startsWith("$targetCountry (")
            }
            if (option != null) {
                AgentState.awaitingCountryPickThisJob.value = false
                AgentState.actionCountThisJob.value += 1
                updateStatus("Picking $targetCountry...")
                AgentState.log("[${snapshot.portalLabel()}] Selecting country option '${option.label}'.")
                tapElement(option)
                return
            }
        }

        // 5.5. PRIORITY: Repair any field showing a validation error (e.g. LinkedIn "Invalid input" on decimal 3.2666!).
        for (input in snapshot.inputs) {
            if (input.errorMessage.isNotBlank()) {
                val repaired = repairValueForError(input)
                if (repaired != null && repaired != input.currentValue) {
                    val repairKey = "repair:${input.label.lowercase(Locale.getDefault()).take(24)}:$repaired"
                    if (!AgentState.attemptedKeysThisJob.contains(repairKey)) {
                        AgentState.attemptedKeysThisJob.add(repairKey)
                        AgentState.actionCountThisJob.value += 1
                        val shortName = input.label.take(20).ifBlank { "field" }
                        updateStatus("Fixing $shortName -> $repaired")
                        AgentState.log("[${snapshot.portalLabel()}] Error '${input.errorMessage}' on '$shortName' (was '${input.currentValue}') -> updating to '$repaired'.")
                        fillElement(input, repaired)
                        if (input.label.lowercase(Locale.getDefault()).contains("country") &&
                            !input.label.lowercase(Locale.getDefault()).contains("code")
                        ) {
                            AgentState.awaitingCountryPickThisJob.value = true
                        }
                        return
                    }
                }
            }
        }

        // 6. Smart fill empty, placeholder, decimal-year, OR mis-filled INPUT fields using spatial labels.
        for (input in snapshot.inputs) {
            val labelLow = input.label.lowercase(Locale.getDefault())
            val ans = AgentState.answerForHint(input.label)
            if (ans.isBlank()) continue
            val attemptKey = "fill:${snapshot.screenHash}:${input.id}:${labelLow.take(24)}"
            if (AgentState.attemptedKeysThisJob.contains(attemptKey)) continue

            val needsRepair = shouldRepairMisfilledValue(labelLow, input.currentValue, ans)
            val isEmptyOrPlaceholder = AgentState.isPlaceholderValue(input.currentValue)
            if (isEmptyOrPlaceholder || needsRepair) {
                AgentState.attemptedKeysThisJob.add(attemptKey)
                AgentState.actionCountThisJob.value += 1
                val shortName = input.label.take(22).ifBlank { "field" }
                updateStatus("Filling $shortName...")
                AgentState.log("[${snapshot.portalLabel()}] ${snapshot.pageType}: Filling '$shortName' -> '$ans'.")
                fillElement(input, ans)
                if (labelLow.contains("country") && !labelLow.contains("code")) {
                    AgentState.awaitingCountryPickThisJob.value = true
                }
                return
            }
        }

        // 7. On Greenhouse/Lever, click "Enter manually" under required Resume/CV (never Cover Letter!).
        if (!AgentState.resumeManualClickedThisJob.value && AgentState.rules.value.resumeText.isNotBlank()) {
            val manualResume = findResumeEnterManuallyButton(root)
            if (manualResume != null) {
                AgentState.resumeManualClickedThisJob.value = true
                AgentState.actionCountThisJob.value += 1
                updateStatus("Opening Resume text box...")
                AgentState.log("[${snapshot.portalLabel()}] Clicking Resume 'Enter manually' to paste resume.")
                tapRawNode(manualResume)
                return
            }
        }

        // 8. Answer unchecked Yes/No options matching candidate rules.
        if (answerYesNoOptions(snapshot)) {
            return
        }

        // 9. Prioritized action buttons — NEVER click Save / Bookmark / Follow / Share!
        val applyLabels = listOf(
            "easy apply",
            "easily apply",
            "apply for this job",
            "apply on company site",
            "apply on company website",
            "apply externally",
            "quick apply",
            "apply now",
            "apply"
        )
        val submitLabels = listOf(
            "submit application",
            "submit your application",
            "send application",
            "confirm and apply",
            "save and apply",
            "save & apply",
            "apply and submit",
            "submit"
        )
        val formStepLabels = listOf(
            "review your application",
            "review application",
            "review",
            "save and continue",
            "save & continue",
            "continue to application",
            "continue to apply",
            "continue",
            "next question",
            "next",
            "send",
            "done"
        )

        val safeButtons = snapshot.buttons.filterNot { isNonApplyButton(it.label) }

        if (snapshot.pageType == PageType.JOB_DETAIL) {
            val applyBtn = findBestButton(safeButtons, applyLabels)
            if (applyBtn != null) {
                val key = "click:${snapshot.screenHash}:${applyBtn.label.lowercase(Locale.getDefault())}"
                if (!AgentState.attemptedKeysThisJob.contains(key)) {
                    AgentState.attemptedKeysThisJob.add(key)
                    AgentState.actionCountThisJob.value += 1
                    updateStatus("Tapping ${applyBtn.label.take(18)}...")
                    AgentState.log("[${snapshot.portalLabel()}] JOB_DETAIL -> Tapping '${applyBtn.label}'.")
                    tapElement(applyBtn)
                    return
                }
            }
        }

        if (AgentState.autoSubmit.value) {
            val submitBtn = findBestButton(safeButtons, submitLabels)
            if (submitBtn != null) {
                val key = "click:${snapshot.screenHash}:${submitBtn.label.lowercase(Locale.getDefault())}"
                if (!AgentState.attemptedKeysThisJob.contains(key)) {
                    AgentState.attemptedKeysThisJob.add(key)
                    AgentState.actionCountThisJob.value += 1
                    updateStatus("Submitting...")
                    AgentState.log("[${snapshot.portalLabel()}] Tapping '${submitBtn.label}'.")
                    tapElement(submitBtn)
                    return
                }
            }
        }

        val orderedStepTargets = if (snapshot.pageType == PageType.APPLICATION_FORM) {
            formStepLabels + applyLabels
        } else {
            applyLabels + formStepLabels
        }
        val stepBtn = findBestButton(safeButtons, orderedStepTargets)
        if (stepBtn != null) {
            val key = "click:${snapshot.screenHash}:${stepBtn.label.lowercase(Locale.getDefault())}"
            if (!AgentState.attemptedKeysThisJob.contains(key)) {
                AgentState.attemptedKeysThisJob.add(key)
                AgentState.actionCountThisJob.value += 1
                updateStatus("Tapping ${stepBtn.label.take(18)}...")
                AgentState.log("[${snapshot.portalLabel()}] ${snapshot.pageType} (${snapshot.inputs.size} in, ${safeButtons.size} btn) -> Tapping '${stepBtn.label}'.")
                tapElement(stepBtn)
                return
            }
        }

        // 10. Optional Gemini Cloud AI reasoning for unfamiliar custom portals when AI Backend URL is configured.
        val serverUrl = AgentState.rules.value.aiServerUrl.trim()
        if (serverUrl.isNotBlank() && !aiInFlight && (snapshot.inputs.isNotEmpty() || snapshot.buttons.isNotEmpty())) {
            val aiKey = "ai:${snapshot.screenHash}"
            if (!AgentState.attemptedKeysThisJob.contains(aiKey)) {
                AgentState.attemptedKeysThisJob.add(aiKey)
                val snapshotJson = snapshot.toSafeJson()
                val currentRules = AgentState.rules.value
                aiInFlight = true
                updateStatus("AI analyzing page...")
                AgentState.log("[${snapshot.portalLabel()}] Asking AI agent to analyze ${snapshot.pageType} (${snapshot.inputs.size} in, ${snapshot.buttons.size} btn)...")
                aiExecutor.execute {
                    val decision = AiDecisionClient.requestDecision(serverUrl, snapshotJson, currentRules)
                    mainHandler.post {
                        aiInFlight = false
                        if (!AgentState.isRunning.value) return@post
                        if (decision != null) {
                            applyAiDecision(decision, snapshot, root)
                        } else {
                            AgentState.log("[${snapshot.portalLabel()}] AI server unavailable — using local analyzer.")
                            tryScrollForward(root, snapshot, "No visible button — scrolling down...")
                        }
                    }
                }
                return
            }
        }

        // 11. Smart scroll (ONLY as last resort, stops cleanly at bottom of page and auto-advances in queue mode!).
        if (AgentState.unchangedScrolls >= 3 || AgentState.scrollCountThisJob.value >= 12) {
            AgentState.log("[${snapshot.portalLabel()}] Reached bottom or no actionable button left (${snapshot.inputs.size} in, ${snapshot.buttons.size} btn).")
            if (AgentState.queueMode.value) {
                job?.let { AgentState.setJobStatus(it, JobStatus.PAUSED) }
                advanceOrStop("Paused — moving to next...", 1800L, job?.id)
            } else {
                stopWithStatus("Finished scan — review page")
            }
            return
        }
        tryScrollForward(root, snapshot, "Scanning further down...")
    }

    private fun applyAiDecision(decision: AiDecision, snapshot: PageSnapshot, root: AccessibilityNodeInfo) {
        when (decision.action) {
            "pause_login" -> {
                AgentState.activeJob()?.let { AgentState.setJobStatus(it, JobStatus.PAUSED) }
                stopWithStatus("Paused: ${decision.reason.take(28)}")
            }
            "done_applied" -> {
                AgentState.activeJob()?.let { AgentState.setJobStatus(it, JobStatus.APPLIED) }
                AgentState.isRunning.value = false
                updateStatus("Applied!")
                AgentState.log("[AI] Marked Applied: ${decision.reason}")
                mainHandler.postDelayed({ hideOverlay() }, 3000L)
            }
            "click" -> {
                val target = snapshot.elements.firstOrNull { it.id == decision.elementId }
                if (target != null && !isDangerousLabel(target.label)) {
                    AgentState.actionCountThisJob.value += 1
                    updateStatus("AI: ${target.label.take(18)}")
                    AgentState.log("[AI] Clicking '${target.label}' (${decision.reason})")
                    tapElement(target)
                }
            }
            "fill" -> {
                val target = snapshot.inputs.firstOrNull { it.id == decision.elementId }
                if (target != null && decision.value.isNotBlank()) {
                    AgentState.actionCountThisJob.value += 1
                    updateStatus("AI: Filling ${target.label.take(16)}")
                    AgentState.log("[AI] Filling '${target.label}' (${decision.reason})")
                    fillElement(target, decision.value)
                }
            }
            "scroll_down" -> tryScrollForward(root, snapshot, "AI: Scrolling down...")
            else -> updateStatus("AI: Waiting...")
        }
    }

    private fun isNonApplyButton(label: String): Boolean {
        val l = label.trim().lowercase(Locale.getDefault())
        return l == "save" ||
            l == "saved" ||
            l == "bookmark" ||
            l == "follow" ||
            l == "following" ||
            l == "share" ||
            l == "report" ||
            l == "more" ||
            l.contains("save job") ||
            l.contains("unsave") ||
            isDangerousLabel(l)
    }

    private fun isDangerousLabel(label: String): Boolean {
        val l = label.lowercase(Locale.getDefault())
        return l.contains("delete") || l.contains("sign out") || l.contains("log out") || l.contains("withdraw") || l.contains("uninstall") || l.contains("unsubscribe")
    }

    private fun findBestButton(buttons: List<PageElement>, orderedTargets: List<String>): PageElement? {
        for (target in orderedTargets) {
            // Exact match first (highest precision)
            val exact = buttons.firstOrNull { it.label.trim().equals(target, ignoreCase = true) }
            if (exact != null) return exact
        }
        for (target in orderedTargets) {
            if (target.length < 5) continue
            val partial = buttons.firstOrNull { it.label.lowercase(Locale.getDefault()).contains(target) }
            if (partial != null) return partial
        }
        return null
    }

    private fun tapElement(el: PageElement): Boolean {
        val target = el.clickableTarget
        if (target != null && target.isEnabled) {
            val clicked = runCatching { target.performAction(AccessibilityNodeInfo.ACTION_CLICK) }.getOrDefault(false)
            if (clicked) return true
        }
        return dispatchTapAtBounds(el.bounds)
    }

    private fun tapRawNode(node: AccessibilityNodeInfo): Boolean {
        var cur: AccessibilityNodeInfo? = node
        repeat(4) {
            if (cur != null && cur!!.isClickable && cur!!.isEnabled) {
                if (runCatching { cur!!.performAction(AccessibilityNodeInfo.ACTION_CLICK) }.getOrDefault(false)) {
                    return true
                }
            }
            cur = cur?.parent
        }
        val r = Rect()
        node.getBoundsInScreen(r)
        return dispatchTapAtBounds(r)
    }

    private fun dispatchTapAtBounds(rect: Rect): Boolean {
        if (rect.width() <= 0 || rect.height() <= 0) return false
        val cx = rect.exactCenterX().coerceAtLeast(1f)
        val cy = rect.exactCenterY().coerceAtLeast(1f)
        val path = Path().apply { moveTo(cx, cy) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0L, 90L))
            .build()
        return runCatching { dispatchGesture(gesture, null, null) }.getOrDefault(false)
    }

    private fun fillElement(el: PageElement, value: String) {
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value)
        }
        runCatching { el.node.performAction(AccessibilityNodeInfo.ACTION_FOCUS) }
        val ok = runCatching { el.node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args) }.getOrDefault(false)
        if (!ok) {
            // Focus via tap, then retry ACTION_SET_TEXT, and finally clipboard ACTION_PASTE for stubborn WebViews.
            tapElement(el)
            mainHandler.postDelayed({
                val retried = runCatching { el.node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args) }.getOrDefault(false)
                if (!retried) {
                    pasteViaClipboard(el.node, value)
                }
            }, 220L)
        }
    }

    private fun pasteViaClipboard(node: AccessibilityNodeInfo, value: String) {
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
        val previous = runCatching { cm.primaryClip }.getOrNull()
        runCatching {
            cm.setPrimaryClip(ClipData.newPlainText("applypilot_field", value))
            node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            node.performAction(AccessibilityNodeInfo.ACTION_PASTE)
        }
        mainHandler.postDelayed({
            if (previous != null) {
                runCatching { cm.setPrimaryClip(previous) }
            }
        }, 500L)
    }

    private fun repairValueForError(input: PageElement): String? {
        val labelLow = input.label.lowercase(Locale.getDefault())
        val current = input.currentValue.trim()
        val r = AgentState.rules.value
        val errLow = input.errorMessage.lowercase(Locale.getDefault())

        // 1. Numeric / decimal validation error (e.g., LinkedIn Easy Apply "3.2666" -> "3").
        val isNumericQuestion = labelLow.contains("year") ||
            labelLow.contains("how many") ||
            labelLow.contains("experience") ||
            labelLow.contains("notice") ||
            Regex("""^\d+\.\d+$""").matches(current)
        if (isNumericQuestion && (current.contains(".") || errLow.contains("invalid") || errLow.contains("whole") || errLow.contains("integer") || errLow.contains("number"))) {
            val candidate = if (labelLow.contains("notice")) {
                Regex("""\d+""").find(r.noticePeriodDays)?.value ?: "30"
            } else {
                AgentState.wholeNumberYears(current.ifBlank { r.experienceYears })
            }
            if (candidate != current) return candidate
        }

        // 2. Phone / mobile error -> clean 10 digits only.
        if (labelLow.contains("phone") || labelLow.contains("mobile") || labelLow.contains("whatsapp")) {
            val digits = r.phone.replace(Regex("[^0-9]"), "").let {
                if (it.length > 10 && it.startsWith("91")) it.substring(2) else it
            }
            if (digits.isNotBlank() && digits != current) return digits
        }

        // 3. Email error -> trimmed profile email.
        if (labelLow.contains("email") && r.email.isNotBlank() && r.email != current) {
            return r.email.trim()
        }

        // 4. Country error -> clean country name without phone digits.
        if (labelLow.contains("country") && !labelLow.contains("code")) {
            return r.country.ifBlank { "India" }
        }

        // 5. CTC / salary error -> digits only.
        if (labelLow.contains("ctc") || labelLow.contains("salary") || labelLow.contains("compensation")) {
            val digitsOnly = current.replace(Regex("[^0-9]"), "")
            if (digitsOnly.isNotBlank() && digitsOnly != current) return digitsOnly
        }

        // 6. URL error -> ensure https:// prefix.
        if (labelLow.contains("linkedin") || labelLow.contains("github") || labelLow.contains("url") || labelLow.contains("website")) {
            if (current.isNotBlank() && !current.startsWith("http")) return "https://$current"
        }

        // 7. Generic fallback from saved rules.
        val fromRules = AgentState.answerForHint(input.label)
        return fromRules.takeIf { it.isNotBlank() && it != current }
    }

    private fun shouldRepairMisfilledValue(labelLow: String, existing: String, desired: String): Boolean {
        if (existing.isEmpty() || existing == desired) return false
        val fullNameLow = AgentState.rules.value.fullName.lowercase(Locale.getDefault())
        val existingLow = existing.lowercase(Locale.getDefault())
        if ((labelLow.contains("first name") || labelLow.contains("preferred first") || labelLow.contains("last name")) &&
            existingLow == fullNameLow
        ) {
            return true
        }
        if (labelLow.contains("country") && !labelLow.contains("code") && existing.any { it.isDigit() }) {
            return true
        }
        // LinkedIn Easy Apply rejects decimal numbers (like "3.2666" or "3.2") in experience fields.
        if ((labelLow.contains("year") || labelLow.contains("how many") || labelLow.contains("experience")) &&
            Regex("""^\d+\.\d+$""").matches(existing.trim())
        ) {
            return true
        }
        return false
    }

    private fun answerYesNoOptions(snapshot: PageSnapshot): Boolean {
        val contextJoined = snapshot.headings.joinToString(" ").lowercase(Locale.getDefault())
        val choice = AgentState.yesNoPreferenceForQuestion(contextJoined) ?: return false
        val unchecked = snapshot.options.firstOrNull {
            !it.checked && it.label.trim().equals(choice, ignoreCase = true)
        }
        if (unchecked != null) {
            val key = "opt:${snapshot.screenHash}:${unchecked.id}"
            if (!AgentState.attemptedKeysThisJob.contains(key)) {
                AgentState.attemptedKeysThisJob.add(key)
                AgentState.actionCountThisJob.value += 1
                updateStatus("Selecting '$choice'...")
                AgentState.log("[${snapshot.portalLabel()}] Selected '$choice' for screening question.")
                tapElement(unchecked)
                return true
            }
        }
        return false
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
            if (inResumeSection && txt == "enter manually") {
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

    private fun tryScrollForward(root: AccessibilityNodeInfo, snapshot: PageSnapshot, status: String) {
        val scrollable = findScrollableNode(root)
        val scrolledNode = scrollable != null &&
            runCatching { scrollable.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD) }.getOrDefault(false)
        val swiped = if (!scrolledNode) dispatchSwipeUpGesture() else true
        if (scrolledNode || swiped) {
            AgentState.scrollCountThisJob.value += 1
            AgentState.unchangedScrolls += 1
            AgentState.actionCountThisJob.value += 1
            updateStatus(status)
            AgentState.log("[${snapshot.portalLabel()}] ${if (scrolledNode) "Scrolled" else "Swiped"} (${AgentState.scrollCountThisJob.value}/12) — ${snapshot.inputs.size} in, ${snapshot.buttons.size} btn visible.")
        } else {
            AgentState.unchangedScrolls += 2
            updateStatus("No scroll left — check page")
        }
    }

    private fun dispatchSwipeUpGesture(): Boolean {
        val metrics = resources.displayMetrics
        val cx = metrics.widthPixels * 0.5f
        val startY = metrics.heightPixels * 0.76f
        val endY = metrics.heightPixels * 0.28f
        val path = Path().apply {
            moveTo(cx, startY)
            lineTo(cx, endY)
        }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0L, 320L))
            .build()
        return runCatching { dispatchGesture(gesture, null, null) }.getOrDefault(false)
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

    private fun advanceOrStop(statusMsg: String, delayMs: Long, completedJobId: String?) {
        if (AgentState.queueMode.value) {
            val next = AgentState.nextApprovedJob(completedJobId)
            if (next != null) {
                AgentState.isRunning.value = false
                updateStatus("$statusMsg Next: ${next.company.take(14)}")
                mainHandler.postDelayed({
                    if (!AgentState.queueMode.value) return@postDelayed
                    AgentState.armJob(next, enableQueue = true)
                    val launched = AppLauncher.openJobInSourceApp(this, next)
                    if (!launched) {
                        AgentState.setJobStatus(next, JobStatus.PAUSED)
                        advanceOrStop("Skip ${next.company}...", 800L, next.id)
                    }
                }, delayMs)
                return
            } else {
                AgentState.queueMode.value = false
                AgentState.isRunning.value = false
                updateStatus("Queue complete!")
                AgentState.log("Finished all approved jobs in queue.")
                mainHandler.postDelayed({ hideOverlay() }, 3000L)
                return
            }
        }
        AgentState.isRunning.value = false
        updateStatus(statusMsg)
        mainHandler.postDelayed({ hideOverlay() }, 3000L)
    }

    private fun stopWithStatus(msg: String) {
        AgentState.stopAgent(msg)
        updateStatus(msg)
        mainHandler.postDelayed({ hideOverlay() }, 3200L)
    }

    private fun updateStatus(msg: String) {
        AgentState.liveStatusText.value = msg
        mainHandler.post { overlayText?.text = msg }
    }

    private fun showOverlay(initialText: String) {
        mainHandler.post {
            val wm = windowManager ?: return@post
            if (overlayView != null) {
                overlayText?.text = initialText
                return@post
            }
            runCatching {
                val container = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(dp(12), dp(8), dp(10), dp(8))
                    background = GradientDrawable().apply {
                        setColor(Color.parseColor("#E60F172A"))
                        cornerRadius = dp(24).toFloat()
                    }
                }
                val label = TextView(this).apply {
                    text = initialText
                    setTextColor(Color.WHITE)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                    maxLines = 1
                    setPadding(0, 0, dp(10), 0)
                }
                val skipBtn = TextView(this).apply {
                    text = "Skip"
                    setTextColor(Color.parseColor("#93C5FD"))
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                    setPadding(dp(4), dp(2), dp(8), dp(2))
                    setOnClickListener {
                        val current = AgentState.activeJob()
                        if (current != null) AgentState.setJobStatus(current, JobStatus.PAUSED)
                        if (AgentState.queueMode.value) {
                            advanceOrStop("Skipped...", 500L, current?.id)
                        } else {
                            AgentState.stopAgent("Skipped job.")
                            hideOverlay()
                        }
                    }
                }
                val stopBtn = TextView(this).apply {
                    text = "Stop"
                    setTextColor(Color.parseColor("#FCA5A5"))
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                    setPadding(dp(4), dp(2), dp(4), dp(2))
                    setOnClickListener {
                        AgentState.stopAgent("Stopped from floating pill.")
                        hideOverlay()
                    }
                }
                container.addView(label)
                container.addView(skipBtn)
                container.addView(stopBtn)

                val params = WindowManager.LayoutParams(
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                    PixelFormat.TRANSLUCENT
                ).apply {
                    gravity = Gravity.BOTTOM or Gravity.END
                    x = dp(16)
                    y = dp(96)
                }
                wm.addView(container, params)
                overlayView = container
                overlayText = label
            }
        }
    }

    private fun hideOverlay() {
        mainHandler.post {
            val view = overlayView ?: return@post
            runCatching { windowManager?.removeView(view) }
            overlayView = null
            overlayText = null
        }
    }

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics
        ).toInt()
    }
}
