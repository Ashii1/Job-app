package com.applypilot.agent

import android.graphics.Rect
import android.os.Build
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

enum class ElementKind { INPUT, BUTTON, OPTION, DROPDOWN, TEXT }

enum class PageType {
    LOADING,
    SENSITIVE_AUTH,
    CONFIRMATION,
    ALREADY_APPLIED,
    POPUP_OR_COOKIE,
    APPLICATION_FORM,
    JOB_DETAIL,
    UNKNOWN
}

data class PageElement(
    val id: Int,
    val kind: ElementKind,
    val label: String,
    val currentValue: String,
    val checked: Boolean,
    val viewId: String,
    val bounds: Rect,
    val node: AccessibilityNodeInfo,
    val clickableTarget: AccessibilityNodeInfo?,
    val errorMessage: String = "",
    val questionContext: String = ""
)

data class PageSnapshot(
    val packageName: String,
    val pageType: PageType,
    val elements: List<PageElement>,
    val inputs: List<PageElement>,
    val buttons: List<PageElement>,
    val options: List<PageElement>,
    val dropdowns: List<PageElement> = emptyList(),
    val headings: List<String>,
    val errorMessages: List<String> = emptyList(),
    val screenHash: String
) {
    fun portalLabel(): String = when {
        packageName.contains("linkedin") -> "LinkedIn"
        packageName.contains("naukri") -> "Naukri"
        packageName.contains("indeed") -> "Indeed"
        packageName.contains("chrome") -> "Chrome"
        packageName.contains("sbrowser") -> "Samsung Browser"
        packageName.contains("brave") -> "Brave"
        packageName.contains("emmx") || packageName.contains("edge") -> "Edge"
        packageName.contains("firefox") || packageName.contains("mozilla") -> "Firefox"
        else -> "Portal"
    }

    fun toSafeJson(): JSONObject {
        val elsArr = JSONArray()
        (inputs.take(20) + dropdowns.take(12) + options.take(12) + buttons.take(20)).forEach { el ->
            elsArr.put(
                JSONObject().apply {
                    put("id", el.id)
                    put("kind", el.kind.name.lowercase(Locale.getDefault()))
                    put("label", el.label.take(120))
                    if (el.questionContext.isNotBlank() && el.questionContext != el.label) {
                        put("question", el.questionContext.take(160))
                    }
                    if (el.currentValue.isNotBlank()) put("value", el.currentValue.take(80))
                    if (el.errorMessage.isNotBlank()) put("error", el.errorMessage.take(100))
                    if (el.checked) put("checked", true)
                }
            )
        }
        return JSONObject().apply {
            put("portal", portalLabel())
            put("pageType", pageType.name.lowercase(Locale.getDefault()))
            put("headings", JSONArray(headings.take(10)))
            put("errors", JSONArray(errorMessages.take(8)))
            put("elements", elsArr)
        }
    }
}

object PageAnalyzer {

    private const val MAX_NODES = 450
    private const val MAX_DEPTH = 28

    fun analyze(root: AccessibilityNodeInfo, packageName: String): PageSnapshot {
        val elements = mutableListOf<PageElement>()
        val rawTextNodes = mutableListOf<Pair<String, Rect>>()
        val headings = mutableListOf<String>()
        var nextId = 1
        var visited = 0
        var hasPassword = false

        fun walk(node: AccessibilityNodeInfo, depth: Int) {
            if (visited >= MAX_NODES || depth > MAX_DEPTH) return
            visited++
            if (!node.isVisibleToUser) return

            if (node.isPassword) {
                hasPassword = true
                return
            }

            val cls = node.className?.toString().orEmpty()
            val ownText = (node.text?.toString() ?: "").trim()
            val ownDesc = (node.contentDescription?.toString() ?: "").trim()
            val ownHint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                (node.hintText?.toString() ?: "").trim()
            } else {
                ""
            }
            val viewId = node.viewIdResourceName.orEmpty().substringAfterLast("/")
            val rect = Rect()
            node.getBoundsInScreen(rect)
            val hasArea = rect.width() > 6 && rect.height() > 6

            val isInput = cls == "android.widget.EditText" ||
                cls == "android.widget.AutoCompleteTextView" ||
                cls == "android.widget.MultiAutoCompleteTextView" ||
                (node.isEditable && !cls.contains("Button"))

            if (isInput && hasArea) {
                val directLabel = listOf(ownHint, ownDesc, viewId)
                    .filter { it.isNotBlank() && it.lowercase(Locale.getDefault()) != ownText.lowercase(Locale.getDefault()) }
                    .joinToString(" ")
                    .trim()
                elements.add(
                    PageElement(
                        id = nextId++,
                        kind = ElementKind.INPUT,
                        label = directLabel,
                        currentValue = ownText,
                        checked = false,
                        viewId = viewId,
                        bounds = rect,
                        node = node,
                        clickableTarget = findClickableAncestor(node)
                    )
                )
            } else if (cls == "android.widget.RadioButton" || cls == "android.widget.CheckBox" || cls == "android.widget.Switch") {
                if (hasArea) {
                    val label = ownText.ifBlank { ownDesc }.ifBlank { collectDescendantText(node) }
                    elements.add(
                        PageElement(
                            id = nextId++,
                            kind = ElementKind.OPTION,
                            label = label.take(160),
                            currentValue = "",
                            checked = node.isChecked,
                            viewId = viewId,
                            bounds = rect,
                            node = node,
                            clickableTarget = findClickableAncestor(node) ?: node
                        )
                    )
                }
            } else {
                val combinedText = ownText.ifBlank { ownDesc }
                if (combinedText.isNotBlank() && hasArea) {
                    if (combinedText.length in 2..140) {
                        rawTextNodes.add(combinedText to rect)
                    }
                    if (combinedText.length in 3..90 && headings.size < 14 && !headings.contains(combinedText)) {
                        headings.add(combinedText)
                    }
                }

                // Detect native Spinner / custom "Select an option" dropdown triggers (LinkedIn, Naukri, Greenhouse, Lever).
                val isSpinnerClass = cls == "android.widget.Spinner" || cls.endsWith("Spinner")
                val dropdownLabel = combinedText.ifBlank {
                    if (isSpinnerClass) collectDescendantText(node) else ""
                }.trim()
                val looksLikeUnselectedDropdown = isSpinnerClass ||
                    isDropdownPlaceholder(dropdownLabel) ||
                    (cls.contains("DropDown") && dropdownLabel.length <= 24)

                if (hasArea && looksLikeUnselectedDropdown) {
                    val clickableAncestor = findClickableAncestor(node)
                    val dupDrop = elements.any {
                        it.kind == ElementKind.DROPDOWN && rectsOverlapStrongly(it.bounds, rect)
                    }
                    if (!dupDrop) {
                        elements.add(
                            PageElement(
                                id = nextId++,
                                kind = ElementKind.DROPDOWN,
                                label = dropdownLabel.ifBlank { "Select an option" }.take(80),
                                currentValue = dropdownLabel.take(80),
                                checked = false,
                                viewId = viewId,
                                bounds = rect,
                                node = node,
                                clickableTarget = clickableAncestor ?: node
                            )
                        )
                    }
                } else {
                    // Treat ANY node with short visible text OR clickable button role as a potential action target
                    // (even when the text lives on a non-clickable TextView inside a clickable container!).
                    val isBtnClass = cls.contains("Button") || cls.contains("ImageButton")
                    val hasClickAction = node.actionList?.any { it.id == AccessibilityNodeInfo.ACTION_CLICK } == true
                    val candidateLabel = ownText.ifBlank { ownDesc }.ifBlank {
                        if (node.isClickable || hasClickAction || isBtnClass) collectDescendantText(node) else ""
                    }.trim()

                    if (hasArea && candidateLabel.length in 2..70) {
                        val clickableAncestor = findClickableAncestor(node)
                        val isKnownActionText = isActionKeyword(candidateLabel)
                        val parentCls = node.parent?.className?.toString().orEmpty()
                        val isListRowItem = cls == "android.widget.CheckedTextView" ||
                            parentCls.contains("ListView") ||
                            parentCls.contains("RecyclerView") ||
                            parentCls.contains("DropDownListView")
                        if (node.isClickable || hasClickAction || isBtnClass || clickableAncestor != null || isKnownActionText || isListRowItem) {
                            val duplicate = elements.any {
                                it.kind == ElementKind.BUTTON &&
                                    it.label.equals(candidateLabel, ignoreCase = true) &&
                                    rectsOverlapStrongly(it.bounds, rect)
                            }
                            if (!duplicate) {
                                elements.add(
                                    PageElement(
                                        id = nextId++,
                                        kind = ElementKind.BUTTON,
                                        label = candidateLabel,
                                        currentValue = "",
                                        checked = node.isChecked,
                                        viewId = viewId,
                                        bounds = rect,
                                        node = node,
                                        clickableTarget = clickableAncestor ?: node
                                    )
                                )
                            }
                        }
                    }
                }
            }

            for (i in 0 until node.childCount) {
                val child = node.getChild(i) ?: continue
                walk(child, depth + 1)
            }
        }

        walk(root, 0)

        // Spatial label, question context, & inline validation error enrichment:
        // - INPUTs get nearest label above/left AND any red error text directly below.
        // - OPTIONs (RadioButton/CheckBox/Switch) get their exact nearest question above
        //   so multiple Yes/No questions on one screen are NEVER mixed together!
        val inputRects = elements.filter { it.kind == ElementKind.INPUT }.map { it.bounds }
        val errorNodes = rawTextNodes.filter { (txt, _) -> isValidationErrorText(txt) }
        val enriched = elements.map { el ->
            when (el.kind) {
                ElementKind.INPUT -> {
                    val spatial = findSpatialLabelForInput(el.bounds, rawTextNodes, inputRects)
                    val errMsg = findSpatialErrorForInput(el.bounds, errorNodes)
                    val nextLabel = when {
                        el.label.isBlank() && spatial.isNotBlank() -> spatial
                        spatial.isNotBlank() && el.label.length < 4 -> "${el.label} $spatial".trim()
                        else -> el.label
                    }
                    el.copy(label = nextLabel, errorMessage = errMsg, questionContext = nextLabel)
                }
                ElementKind.OPTION -> {
                    val qCtx = findQuestionAboveOption(el.bounds, rawTextNodes)
                    el.copy(questionContext = qCtx)
                }
                ElementKind.DROPDOWN -> {
                    val qCtx = findQuestionAboveOption(el.bounds, rawTextNodes)
                    val errMsg = findSpatialErrorForInput(el.bounds, errorNodes)
                    el.copy(
                        questionContext = qCtx,
                        errorMessage = errMsg,
                        label = qCtx.ifBlank { el.label }
                    )
                }
                else -> el
            }
        }

        val inputs = enriched.filter { it.kind == ElementKind.INPUT }
        val buttons = enriched.filter { it.kind == ElementKind.BUTTON }
        val options = enriched.filter { it.kind == ElementKind.OPTION }
        val dropdowns = enriched.filter { it.kind == ElementKind.DROPDOWN }
        val allTextLow = rawTextNodes.joinToString(" | ") { it.first }.lowercase(Locale.getDefault())
        val buttonLabelsLow = buttons.map { it.label.lowercase(Locale.getDefault()) }
        val errorMessages = errorNodes.map { it.first }.distinct()

        val pageType = classifyPage(hasPassword, allTextLow, buttonLabelsLow, inputs.size + dropdowns.size, visited)
        val screenHash = (
            allTextLow.take(400) + "|" +
                buttonLabelsLow.take(12).joinToString(",") + "|" +
                dropdowns.joinToString(",") { "${it.label}:${it.currentValue.take(12)}:${it.errorMessage.take(10)}" } + "|" +
                inputs.joinToString(",") { "${it.label}:${it.currentValue.take(12)}:${it.errorMessage.take(12)}" }
            ).hashCode().toString()

        return PageSnapshot(
            packageName = packageName,
            pageType = pageType,
            elements = enriched,
            inputs = inputs,
            buttons = buttons,
            options = options,
            dropdowns = dropdowns,
            headings = headings,
            errorMessages = errorMessages,
            screenHash = screenHash
        )
    }

    fun isDropdownPlaceholder(labelRaw: String): Boolean {
        val l = labelRaw.trim().lowercase(Locale.getDefault())
        return l.isEmpty() ||
            l == "select an option" ||
            l == "select option" ||
            l == "select..." ||
            l == "select" ||
            l == "choose an option" ||
            l == "choose..." ||
            l == "please select" ||
            l == "tap to select" ||
            l == "pick an option" ||
            l == "select one" ||
            l == "none selected" ||
            l == "-- select --" ||
            l == "--"
    }

    private fun classifyPage(
        hasPassword: Boolean,
        allTextLow: String,
        buttonLabelsLow: List<String>,
        inputCount: Int,
        visitedNodes: Int
    ): PageType {
        if (visitedNodes <= 6 && allTextLow.length < 15) return PageType.LOADING

        if (
            hasPassword ||
            allTextLow.contains("enter otp") ||
            allTextLow.contains("one-time password") ||
            allTextLow.contains("verification code") ||
            allTextLow.contains("verify you are human") ||
            allTextLow.contains("i'm not a robot") ||
            allTextLow.contains("captcha") ||
            allTextLow.contains("sign in to apply") ||
            allTextLow.contains("log in to apply") ||
            allTextLow.contains("enter your password")
        ) {
            return PageType.SENSITIVE_AUTH
        }

        if (
            allTextLow.contains("application sent") ||
            allTextLow.contains("applied successfully") ||
            allTextLow.contains("successfully applied") ||
            allTextLow.contains("application submitted") ||
            allTextLow.contains("application received") ||
            allTextLow.contains("thank you for applying") ||
            allTextLow.contains("you've applied") ||
            allTextLow.contains("your application was sent") ||
            allTextLow.contains("we received your application") ||
            (allTextLow.contains("application status") && allTextLow.contains("submitted"))
        ) {
            return PageType.CONFIRMATION
        }

        if (
            allTextLow.contains("already applied") ||
            (allTextLow.contains("applied") && allTextLow.contains("ago") && allTextLow.contains("view resume")) ||
            buttonLabelsLow.any { it == "applied" || it == "you applied" }
        ) {
            return PageType.ALREADY_APPLIED
        }

        val hasCookieBtn = buttonLabelsLow.any {
            it == "accept all" ||
                it == "accept cookies" ||
                it == "allow all" ||
                it == "accept" ||
                it == "reject all" ||
                it == "reject" ||
                it == "got it" ||
                it == "not now" ||
                it == "maybe later"
        }
        if (hasCookieBtn && (allTextLow.contains("cookie") || allTextLow.contains("privacy") || allTextLow.contains("notification") || allTextLow.contains("turn on") || allTextLow.contains("personal data"))) {
            return PageType.POPUP_OR_COOKIE
        }

        val hasSubmitOrResume = buttonLabelsLow.any {
            it.contains("submit application") ||
                it.contains("submit your application") ||
                it == "submit" ||
                it == "review" ||
                it == "review your application"
        } ||
            allTextLow.contains("resume/cv") ||
            allTextLow.contains("apply for this job") ||
            allTextLow.contains("additional questions") ||
            allTextLow.contains("invalid input") ||
            allTextLow.contains("this field is required") ||
            Regex("""\b\d+\s*/\s*\d+\s*pages?\b""").containsMatchIn(allTextLow)

        if (inputCount >= 1 && (hasSubmitOrResume || buttonLabelsLow.any { it == "next" || it == "continue" || it == "review" })) {
            return PageType.APPLICATION_FORM
        }
        if (inputCount >= 2 || hasSubmitOrResume) return PageType.APPLICATION_FORM

        val hasApplyBtn = buttonLabelsLow.any {
            it == "easy apply" ||
                it == "apply now" ||
                it == "apply" ||
                it == "easily apply" ||
                it == "get started" ||
                it.contains("apply on company") ||
                it.contains("apply externally") ||
                it.contains("quick apply") ||
                it.contains("easy apply")
        }
        if (hasApplyBtn) return PageType.JOB_DETAIL

        return PageType.UNKNOWN
    }

    private fun findClickableAncestor(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        var cur: AccessibilityNodeInfo? = node
        repeat(8) {
            if (cur == null) return null
            val hasClick = cur!!.actionList?.any { it.id == AccessibilityNodeInfo.ACTION_CLICK } == true
            if ((cur!!.isClickable || hasClick) && cur!!.isEnabled) return cur
            cur = cur!!.parent
        }
        return null
    }

    private fun isActionKeyword(label: String): Boolean {
        val l = label.trim().lowercase(Locale.getDefault())
        return l in setOf(
            "apply",
            "apply now",
            "easy apply",
            "easily apply",
            "quick apply",
            "apply externally",
            "apply on company site",
            "apply on company website",
            "apply for this job",
            "get started",
            "next",
            "next question",
            "continue",
            "continue to apply",
            "continue to application",
            "save and continue",
            "save & continue",
            "review",
            "review application",
            "review your application",
            "submit",
            "submit application",
            "submit your application",
            "send application",
            "confirm and apply",
            "save and apply",
            "save & apply",
            "apply and submit",
            "send",
            "done",
            "enter manually",
            "accept all",
            "accept cookies",
            "allow all",
            "accept",
            "reject all",
            "reject",
            "got it",
            "not now",
            "maybe later",
            "no thanks"
        )
    }

    private fun collectDescendantText(node: AccessibilityNodeInfo): String {
        val parts = mutableListOf<String>()
        fun walk(n: AccessibilityNodeInfo, depth: Int) {
            if (depth > 4 || parts.size >= 4) return
            val t = (n.text?.toString() ?: n.contentDescription?.toString() ?: "").trim()
            if (t.isNotBlank() && !parts.contains(t)) parts.add(t)
            for (i in 0 until n.childCount) {
                val c = n.getChild(i) ?: continue
                walk(c, depth + 1)
            }
        }
        walk(node, 0)
        return parts.joinToString(" ").trim()
    }

    private fun isValidationErrorText(txt: String): Boolean {
        val l = txt.trim().lowercase(Locale.getDefault())
        if (l.length !in 4..120) return false
        return l.contains("invalid input") ||
            l.contains("invalid email") ||
            l.contains("invalid phone") ||
            l.contains("invalid url") ||
            l.contains("invalid number") ||
            l.contains("enter a whole number") ||
            l.contains("must be a whole number") ||
            l.contains("whole number") ||
            l.contains("no decimal") ||
            l.contains("must be an integer") ||
            l.contains("enter a valid") ||
            l.contains("please enter a valid") ||
            l.contains("must be a number") ||
            l.contains("only numbers") ||
            l.contains("numeric value") ||
            l.contains("this field is required") ||
            l.contains("field is required") ||
            l.contains("answer is required") ||
            l.contains("cannot be empty") ||
            l.contains("make a selection") ||
            l.contains("please answer") ||
            l.contains("please select an option")
    }

    private fun findQuestionAboveOption(
        optionRect: Rect,
        textNodes: List<Pair<String, Rect>>
    ): String {
        var bestQuestion = ""
        var bestGap = Int.MAX_VALUE
        for ((txt, tr) in textNodes) {
            val cleaned = txt.trim()
            val low = cleaned.lowercase(Locale.getDefault())
            // Skip tiny option labels ("Yes", "No", "Male", etc.) and validation errors.
            if (cleaned.length < 10 || isValidationErrorText(cleaned)) continue
            if (low == "additional questions" || low.matches(Regex("""\d+\s*/\s*\d+\s*pages?"""))) continue
            val gapAbove = optionRect.top - tr.bottom
            if (gapAbove in -8..520) {
                val isStrongQuestion = cleaned.contains("?") || cleaned.endsWith("*") || cleaned.length >= 20
                val penalty = if (isStrongQuestion) 0 else 250
                val score = gapAbove + penalty
                if (score < bestGap) {
                    bestGap = score
                    bestQuestion = cleaned
                }
            }
        }
        return bestQuestion
    }

    private fun findSpatialErrorForInput(
        inputRect: Rect,
        errorNodes: List<Pair<String, Rect>>
    ): String {
        var bestText = ""
        var bestGap = Int.MAX_VALUE
        for ((txt, er) in errorNodes) {
            val hOverlap = minOf(inputRect.right, er.right) - maxOf(inputRect.left, er.left)
            val gapBelow = er.top - inputRect.bottom
            if (gapBelow in -12..140 && hOverlap > 0) {
                val dist = kotlin.math.abs(gapBelow)
                if (dist < bestGap) {
                    bestGap = dist
                    bestText = txt
                }
            }
        }
        return bestText
    }

    private fun findSpatialLabelForInput(
        inputRect: Rect,
        textNodes: List<Pair<String, Rect>>,
        allInputs: List<Rect>
    ): String {
        var bestText = ""
        var bestScore = Int.MAX_VALUE

        for ((txt, tr) in textNodes) {
            if (txt.length > 90) continue
            if (isValidationErrorText(txt)) continue
            val low = txt.trim().lowercase(Locale.getDefault())
            if (
                low == "attach" ||
                low == "dropbox" ||
                low == "google drive" ||
                low == "enter manually" ||
                low.startsWith("accepted file types") ||
                low.startsWith("* indicates a required")
            ) {
                continue
            }
            // Case A: Label directly above the input with horizontal overlap
            val hOverlap = minOf(inputRect.right, tr.right) - maxOf(inputRect.left, tr.left)
            val gapAbove = inputRect.top - tr.bottom
            if (gapAbove in -8..150 && hOverlap > 0) {
                // Ensure no other input sits closer below this label
                val belongsToOther = allInputs.any { other ->
                    other != inputRect &&
                        other.top >= tr.bottom - 8 &&
                        other.top < inputRect.top - 10 &&
                        (minOf(other.right, tr.right) - maxOf(other.left, tr.left)) > 0
                }
                if (!belongsToOther) {
                    val dx = kotlin.math.abs(inputRect.left - tr.left)
                    val score = gapAbove * 2 + dx
                    if (score < bestScore) {
                        bestScore = score
                        bestText = txt
                    }
                }
            }
            // Case B: Label directly to the left on the same row
            val vOverlap = minOf(inputRect.bottom, tr.bottom) - maxOf(inputRect.top, tr.top)
            val gapLeft = inputRect.left - tr.right
            if (gapLeft in -6..220 && vOverlap > 8) {
                val score = gapLeft * 3 + 40
                if (score < bestScore) {
                    bestScore = score
                    bestText = txt
                }
            }
        }
        return bestText
    }

    private fun rectsOverlapStrongly(a: Rect, b: Rect): Boolean {
        val ix = (minOf(a.right, b.right) - maxOf(a.left, b.left)).coerceAtLeast(0)
        val iy = (minOf(a.bottom, b.bottom) - maxOf(a.top, b.top)).coerceAtLeast(0)
        val inter = ix * iy
        val minArea = minOf(a.width() * a.height(), b.width() * b.height()).coerceAtLeast(1)
        return inter.toFloat() / minArea.toFloat() > 0.5f
    }
}
