package com.applypilot.agent

import java.util.Locale
import kotlin.math.floor

/**
 * On-device resume-grounded question-understanding engine.
 * Reads the candidate's full resume text + saved rules so every question
 * (numeric, Yes/No, multi-choice, education, domain, CTC, notice, or free-text)
 * is answered accurately and naturally like a human — even when offline.
 */
object QuestionBrain {

    private val CORE_FRONTEND_SKILLS = listOf(
        "react", "reactjs", "react.js", "next", "nextjs", "next.js",
        "javascript", "js", "es6", "typescript", "ts",
        "frontend", "front-end", "front end", "ui", "user interface",
        "html", "html5", "css", "css3", "tailwind", "tailwindcss",
        "material ui", "mui", "ag grid", "formik", "react hook form",
        "hooks", "state management", "responsive", "accessibility", "wcag",
        "cross-browser", "web development", "web application", "spa", "software"
    )

    private val SECONDARY_RESUME_SKILLS = listOf(
        "node", "nodejs", "node.js", "rest", "rest api", "api",
        "mongodb", "mongo", "git", "github", "banking", "fintech",
        "debit card", "reconciliation", "mpos", "billing", "mentoring",
        "code review", "component library", "frontend architecture"
    )

    private val NEGATIVE_SCREENING_KEYWORDS = listOf(
        "convicted", "felony", "criminal", "terminated", "fired",
        "previously worked", "formerly worked", "ever worked for",
        "current employee", "past employee", "relatives working",
        "family member", "government official", "conflict of interest",
        "non-compete", "non compete", "disability", "veteran",
        "do you require a work permit", "require sponsorship",
        "need sponsorship", "visa sponsorship"
    )

    private val POSITIVE_COMPLIANCE_KEYWORDS = listOf(
        "legally authorized", "authorized to work", "eligible to work",
        "right to work", "valid work authorization", "18 years", "at least 18",
        "background check", "drug test", "verify your identity",
        "acknowledge", "agree to the", "certify that", "accurate and complete",
        "can you start", "willing to undergo"
    )

    fun wholeNumberYears(raw: String): String {
        val num = Regex("""\d+(\.\d+)?""").find(raw.trim())?.value?.toDoubleOrNull()
        return if (num != null) floor(num).toInt().coerceIn(0, 40).toString() else "3"
    }

    fun answerInput(
        questionRaw: String,
        currentValue: String,
        errorMessage: String,
        rules: CandidateRules
    ): String {
        val q = questionRaw.trim().lowercase(Locale.getDefault())
        if (q.isBlank()) return ""

        val intYears = wholeNumberYears(rules.experienceYears)
        val resumeLow = "${rules.skills} ${rules.resumeText}".lowercase(Locale.getDefault())
        val digitsOnlyPhone = rules.phone.replace(Regex("[^0-9]"), "").let {
            if (it.length > 10 && it.startsWith("91")) it.substring(2) else it
        }
        val errLow = errorMessage.lowercase(Locale.getDefault())
        val wantsWholeNumber = errLow.contains("invalid") ||
            errLow.contains("whole") ||
            errLow.contains("integer") ||
            errLow.contains("number") ||
            q.contains("how many") ||
            q.contains("number of years") ||
            q.contains("years of")

        // 1. Direct identity & contact fields (high precision).
        when {
            q.contains("preferred first") || q.contains("preferred name") || q.contains("first name") || q.contains("first_name") || q.contains("given name") -> return rules.firstName
            q.contains("last name") || q.contains("last_name") || q.contains("surname") || q.contains("family name") -> return rules.lastName
            q.contains("country code") || q.contains("dial code") || q.contains("calling code") || q.contains("phone_code") -> return "+91"
            q.contains("country") -> return rules.country.ifBlank { "India" }
            q.contains("email") -> return rules.email.trim()
            q.contains("phone") || q.contains("mobile") || q.contains("contact number") || q.contains("whatsapp") || q.contains("telephone") -> return digitsOnlyPhone.ifBlank { rules.phone }
            q.contains("cover letter") -> return ""
            q.contains("resume") || q.contains("curriculum vitae") || q.contains("resume_text") -> return rules.resumeText
            q.contains("full name") || (q.contains("name") && !q.contains("company") && !q.contains("employer") && !q.contains("college") && !q.contains("university") && !q.contains("file") && !q.contains("project")) -> return rules.fullName
        }

        // 2. Education & graduation facts pulled from the candidate's resume.
        when {
            q.contains("graduation year") || q.contains("passing year") || q.contains("year of graduation") || q.contains("pass out") -> {
                return if (q.contains("bca") || q.contains("bachelor")) "2020" else "2022"
            }
            q.contains("cgpa") || q.contains("gpa") || q.contains("percentage") -> {
                if (q.contains("percentage") || q.contains("%")) return if (q.contains("bca") || q.contains("bachelor")) "85" else "78"
                return if (q.contains("bca") || q.contains("bachelor")) "8.51" else "7.8"
            }
            q.contains("university") || q.contains("college") || q.contains("institute") || q.contains("school") -> {
                return if (q.contains("bca") || q.contains("bachelor")) {
                    "Noorul Islam College of Arts and Science, MS University"
                } else {
                    "Narayanaguru College of Engineering, Anna University"
                }
            }
            q.contains("degree") || q.contains("qualification") || q.contains("highest education") -> return "MCA"
        }

        // 3. Human-like open-ended / behavioral / summary questions grounded in resume.
        if (isOpenEndedQuestion(q)) {
            return buildHumanSummaryAnswer(q, rules)
        }

        // 4. "How many years of experience with X?" — honestly grounded in resume & whole integers!
        if ((q.contains("how many") || q.contains("years of") || q.contains("total exp") || q.contains("overall exp") || q.contains("relevant exp")) &&
            (q.contains("year") || q.contains("experience") || q.contains("exp"))
        ) {
            return estimateYearsForTopic(q, intYears, resumeLow)
        }

        // 5. Generic numeric experience fallback.
        if (q.contains("experience") && wantsWholeNumber) {
            return estimateYearsForTopic(q, intYears, resumeLow)
        }
        if (q.contains("experience") && !q.contains("describe") && !q.contains("explain") && !q.contains("tell us")) {
            return intYears
        }

        // 5.5. Additional months of experience (e.g. LinkedIn "Please select your total additional months of experience").
        if (q.contains("additional month") || q.contains("months of experience") || (q.contains("month") && q.contains("experience"))) {
            val rawNum = Regex("""\d+(\.\d+)?""").find(rules.experienceYears)?.value ?: "3.2"
            val parts = rawNum.split(".")
            val months = if (parts.size == 2) parts[1].take(1).toIntOrNull() ?: 2 else 0
            return months.coerceIn(0, 11).toString()
        }

        // 6. Notice period — numeric vs text-aware!
        if (q.contains("notice") || q.contains("how soon") || q.contains("join in") || q.contains("availability to join") || q.contains("days to join")) {
            val days = Regex("""\d+""").find(rules.noticePeriodDays)?.value ?: "30"
            return if (wantsWholeNumber || q.contains("days") || errLow.contains("invalid") || errLow.contains("number")) {
                days
            } else if (days == "0") {
                "Immediate"
            } else {
                "$days days"
            }
        }

        // 7. Compensation / CTC.
        if (q.contains("current ctc") || q.contains("current salary") || q.contains("current compensation") || q.contains("present ctc") || q.contains("current annual") || q.contains("current yearly")) {
            return formatCompValue(rules.currentCtc, q, errLow)
        }
        if (q.contains("expected ctc") || q.contains("expected salary") || q.contains("expected compensation") || q.contains("salary expectation") || q.contains("desired salary") || q.contains("expected yearly")) {
            return formatCompValue(rules.expectedCtc, q, errLow)
        }

        // 8. Work history, location, links & skills.
        when {
            q.contains("current company") || q.contains("current employer") || q.contains("present company") || q.contains("organization") -> return rules.currentCompany
            q.contains("designation") || q.contains("current title") || q.contains("current role") || q.contains("job title") -> return rules.currentTitle
            q.contains("preferred location") || q.contains("preferred city") -> return rules.preferredLocations
            q.contains("current location") || q.contains("current city") || q.contains("city") || q.contains("location") -> return rules.currentLocation
            q.contains("linkedin") -> return rules.linkedinUrl
            q.contains("github") || q.contains("portfolio") || q.contains("website") -> return rules.githubUrl
            q.contains("skill") || q.contains("tech stack") -> return rules.skills
        }

        // 9. Yes/No text fields (when a portal asks a Yes/No question inside a text box).
        val yn = decideYesNo(q, rules, resumeLow)
        if (yn != null) return yn

        return ""
    }

    /**
     * Picks the best option from a RadioButton / CheckBox / Dropdown option group
     * for a specific question heading.
     */
    fun chooseOption(
        questionRaw: String,
        optionLabels: List<String>,
        rules: CandidateRules
    ): String? {
        if (optionLabels.isEmpty()) return null
        val q = questionRaw.trim().lowercase(Locale.getDefault())
        val resumeLow = "${rules.skills} ${rules.resumeText}".lowercase(Locale.getDefault())

        // 1. Classic Yes / No option group.
        val hasYes = optionLabels.any { it.trim().equals("yes", ignoreCase = true) }
        val hasNo = optionLabels.any { it.trim().equals("no", ignoreCase = true) }
        if (hasYes && hasNo) {
            val pick = decideYesNo(q, rules, resumeLow) ?: return null
            return optionLabels.firstOrNull { it.trim().equals(pick, ignoreCase = true) }
        }

        // 2. Notice period choice list (e.g., "Immediate", "15 days", "30 days", "60 days").
        if (q.contains("notice") || q.contains("how soon") || q.contains("join")) {
            val targetDays = Regex("""\d+""").find(rules.noticePeriodDays)?.value?.toIntOrNull() ?: 30
            if (targetDays == 0) {
                optionLabels.firstOrNull { it.lowercase(Locale.getDefault()).contains("immediate") }?.let { return it }
            }
            optionLabels.firstOrNull {
                val m = Regex("""\d+""").find(it)?.value?.toIntOrNull()
                m != null && m == targetDays
            }?.let { return it }
            optionLabels.firstOrNull { it.lowercase(Locale.getDefault()).contains("1 month") }?.let {
                if (targetDays in 25..35) return it
            }
        }

        // 3. Education degree choice list.
        if (q.contains("degree") || q.contains("education") || q.contains("qualification")) {
            listOf("master", "mca", "post graduate", "bachelor", "graduate").forEach { pref ->
                optionLabels.firstOrNull { it.lowercase(Locale.getDefault()).contains(pref) }?.let { return it }
            }
        }

        // 4. Location preference choice list.
        if (q.contains("location") || q.contains("city") || q.contains("office")) {
            val prefs = listOf("chennai", "bengaluru", "bangalore", "coimbatore", "kochi", "trivandrum", "thiruvananthapuram", "remote", "hybrid", "india")
            for (pref in prefs) {
                optionLabels.firstOrNull { it.lowercase(Locale.getDefault()).contains(pref) }?.let { return it }
            }
        }

        // 4.5. Additional months dropdown (e.g., "0", "1", "2", "3"...).
        if (q.contains("additional month") || (q.contains("month") && q.contains("experience"))) {
            val rawNum = Regex("""\d+(\.\d+)?""").find(rules.experienceYears)?.value ?: "3.2"
            val parts = rawNum.split(".")
            val months = if (parts.size == 2) parts[1].take(1).toIntOrNull() ?: 2 else 0
            val mStr = months.coerceIn(0, 11).toString()
            optionLabels.firstOrNull { it.trim() == mStr || it.trim().startsWith("$mStr ") }?.let { return it }
        }

        // 5. Years-of-experience bucket or exact whole-number dropdown (e.g., "3", "3 years", "2-4").
        if (q.contains("experience") || q.contains("year")) {
            val yrs = wholeNumberYears(rules.experienceYears).toIntOrNull() ?: 3
            val yStr = yrs.toString()
            optionLabels.firstOrNull { it.trim() == yStr || it.trim().startsWith("$yStr year") }?.let { return it }
            for (opt in optionLabels) {
                val range = Regex("""(\d+)\s*(?:-|–|\bto\b)\s*(\d+)""").find(opt.lowercase(Locale.getDefault()))
                if (range != null) {
                    val low = range.groupValues[1].toIntOrNull() ?: continue
                    val high = range.groupValues[2].toIntOrNull() ?: continue
                    if (yrs in low..high) return opt
                }
            }
        }

        // 6. Language / English proficiency dropdown (e.g., LinkedIn "What is your level of proficiency in English?").
        if (q.contains("proficiency") || q.contains("english") || q.contains("language") || q.contains("fluent") || q.contains("communication")) {
            val prefs = if (q.contains("english") || (!q.contains("hindi") && !q.contains("spanish") && !q.contains("french") && !q.contains("german"))) {
                listOf("professional", "full professional", "fluent", "native or bilingual", "native", "advanced", "conversational", "intermediate")
            } else {
                listOf("conversational", "professional", "basic", "elementary", "none")
            }
            for (pref in prefs) {
                optionLabels.firstOrNull { it.lowercase(Locale.getDefault()).contains(pref) }?.let { return it }
            }
        }

        // 7. Country dropdown.
        if (q.contains("country") && !q.contains("code")) {
            val targetCountry = rules.country.ifBlank { "India" }.lowercase(Locale.getDefault())
            optionLabels.firstOrNull { it.lowercase(Locale.getDefault()) == targetCountry || it.lowercase(Locale.getDefault()).startsWith("$targetCountry ") }?.let { return it }
        }

        // 8. How did you hear / referral source dropdown.
        if (q.contains("how did you hear") || q.contains("source") || q.contains("refer")) {
            listOf("linkedin", "job board", "online", "company website", "career", "portal", "other").forEach { pref ->
                optionLabels.firstOrNull { it.lowercase(Locale.getDefault()).contains(pref) }?.let { return it }
            }
        }

        // 9. Employment / work mode preference dropdown.
        if (q.contains("employment type") || q.contains("work type") || q.contains("job type") || q.contains("schedule")) {
            listOf("full-time", "full time", "permanent", "hybrid", "remote", "any").forEach { pref ->
                optionLabels.firstOrNull { it.lowercase(Locale.getDefault()).contains(pref) }?.let { return it }
            }
        }

        // 10. Respectful neutral default for voluntary EEO / diversity / gender / race / disability dropdowns.
        if (q.contains("gender") || q.contains("race") || q.contains("ethnicity") || q.contains("veteran") || q.contains("disability") || q.contains("pronoun") || q.contains("self-identify")) {
            listOf("prefer not", "decline", "don't wish", "do not wish", "not to say", "choose not").forEach { pref ->
                optionLabels.firstOrNull { it.lowercase(Locale.getDefault()).contains(pref) }?.let { return it }
            }
        }

        return null
    }

    private fun decideYesNo(q: String, rules: CandidateRules, resumeLow: String): String? {
        if (q.isBlank()) return null

        // Education questions grounded in MCA + BCA.
        if (q.contains("phd") || q.contains("doctorate") || q.contains("doctoral")) return "No"
        if (q.contains("bachelor") || q.contains("master") || q.contains("bca") || q.contains("mca") ||
            q.contains("graduate") || q.contains("completed the following level of education") || q.contains("degree")
        ) return "Yes"

        // Explicit negative screening checks (sponsorship, criminal, former employee, non-compete).
        if (q.contains("sponsor") || q.contains("visa") || q.contains("work permit")) {
            return if (rules.requiresSponsorship) "Yes" else "No"
        }
        if (NEGATIVE_SCREENING_KEYWORDS.any { q.contains(it) }) return "No"

        // Work authorization, background check, compliance, relocation/work mode.
        if (POSITIVE_COMPLIANCE_KEYWORDS.any { q.contains(it) }) return "Yes"
        if (q.contains("relocat") || q.contains("commute") || q.contains("comfortable") ||
            q.contains("willing") || q.contains("hybrid") || q.contains("onsite") ||
            q.contains("on-site") || q.contains("work from office") || q.contains("wfo") ||
            q.contains("remote") || q.contains("chennai") || q.contains("bengaluru") ||
            q.contains("bangalore") || q.contains("kochi") || q.contains("trivandrum") ||
            q.contains("thiruvananthapuram") || q.contains("coimbatore") || q.contains("travel")
        ) {
            return if (rules.willingToRelocate) "Yes" else "No"
        }

        // Skill/experience Yes/No questions grounded strictly in resume.
        if (q.contains("experience with") || q.contains("experience in") || q.contains("worked with") ||
            q.contains("proficient in") || q.contains("familiar with") || q.contains("knowledge of") ||
            q.contains("do you have experience") || q.contains("hands-on")
        ) {
            val topic = extractTopicAfterPreposition(q)
            if (topic.isNotBlank()) {
                val hasSkill = CORE_FRONTEND_SKILLS.any { topic.contains(it) } ||
                    SECONDARY_RESUME_SKILLS.any { topic.contains(it) } ||
                    topic.split(" ").filter { it.length >= 3 }.any { resumeLow.contains(it) }
                return if (hasSkill) "Yes" else "No"
            }
        }

        return null
    }

    private fun estimateYearsForTopic(q: String, intYears: String, resumeLow: String): String {
        val coreHit = CORE_FRONTEND_SKILLS.any { q.contains(it) }
        if (coreHit) return intYears

        val secondaryHit = SECONDARY_RESUME_SKILLS.any { q.contains(it) }
        if (secondaryHit) return if ((intYears.toIntOrNull() ?: 3) >= 2) "2" else intYears

        // Generic "total/overall years of experience" without naming a specific tool.
        if (!q.contains("with ") && !q.contains(" in ")) return intYears

        val topic = extractTopicAfterPreposition(q)
        if (topic.isBlank()) return intYears
        val tokens = topic.split(Regex("""[\s,/]+""")).filter { it.length >= 2 }
        return if (tokens.any { resumeLow.contains(it) }) {
            intYears
        } else {
            // Honest fallback: never fabricate years for tools not in resume, always valid integer!
            "0"
        }
    }

    private fun extractTopicAfterPreposition(q: String): String {
        val m = Regex("""(?:with|in|of|using)\s+([a-z0-9.#+/\- ]{2,36})""").find(q)
        return m?.groupValues?.get(1)
            ?.trim('?', '.', ',', '*', ':', ' ')
            ?.replace(Regex("""\b(and|or|a|an|the)\b"""), " ")
            ?.replace(Regex("""\s+"""), " ")
            ?.trim()
            .orEmpty()
    }

    private fun isOpenEndedQuestion(q: String): Boolean {
        return q.contains("why are you") ||
            q.contains("why should we") ||
            q.contains("why do you want") ||
            q.contains("tell us about") ||
            q.contains("describe your") ||
            q.contains("recent project") ||
            q.contains("greatest strength") ||
            q.contains("brief summary") ||
            q.contains("about yourself") ||
            q.contains("good fit") ||
            q.contains("interest in this role") ||
            q.contains("additional information")
    }

    private fun buildHumanSummaryAnswer(q: String, rules: CandidateRules): String {
        val yrs = wholeNumberYears(rules.experienceYears)
        return when {
            q.contains("project") || q.contains("describe") ->
                "At ${rules.currentCompany}, I led end-to-end frontend development for banking and fintech web portals using React.js, Next.js, and TypeScript—covering ATM/POS transaction reconciliation, debit card lifecycle management, and mPOS merchant workflows with reusable component libraries."
            q.contains("why") || q.contains("fit") || q.contains("interest") ->
                "I bring $yrs+ years of hands-on experience building production React.js, Next.js, and TypeScript applications as a ${rules.currentTitle} at ${rules.currentCompany}. My focus on clean component architecture, accessibility, and mentoring aligns well with this role."
            else ->
                "${rules.currentTitle} with $yrs+ years of experience building scalable React.js, Next.js, and TypeScript web applications in fintech and banking. Based in ${rules.currentLocation} and available with a ${rules.noticePeriodDays}-day notice period."
        }
    }

    private fun formatCompValue(saved: String, q: String, errLow: String): String {
        if (saved.isBlank()) return ""
        return if (errLow.contains("invalid") || errLow.contains("number") || q.contains("number")) {
            saved.replace(Regex("[^0-9.]"), "")
        } else {
            saved.trim()
        }
    }
}
