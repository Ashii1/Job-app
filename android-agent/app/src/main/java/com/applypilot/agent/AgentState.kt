package com.applypilot.agent

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

enum class JobStatus(val label: String) {
    MATCHED("Pending Approval"),
    APPROVED("Approved"),
    APPLYING("Applying..."),
    APPLIED("Applied"),
    ALREADY_APPLIED("Already Applied"),
    PAUSED("Paused (Login/OTP)"),
    SKIPPED("Skipped")
}

data class JobItem(
    val id: String,
    val company: String,
    val role: String,
    val platform: String,
    val jobUrl: String,
    val location: String,
    val source: String = platform.replaceFirstChar { it.uppercase() },
    val status: MutableState<JobStatus> = mutableStateOf(JobStatus.MATCHED)
) {
    fun targetAppLabel(): String = when (platform.lowercase(Locale.getDefault())) {
        "linkedin" -> "LinkedIn App"
        "naukri" -> "Naukri App"
        "indeed" -> "Indeed App"
        else -> "Chrome Browser"
    }
}

data class CandidateRules(
    val keywords: String = "React.js, Frontend, UI Developer, Next.js, TypeScript",
    val locationFilter: String = "south_india",
    val firstName: String = "Mohamed",
    val lastName: String = "Ashiq A",
    val fullName: String = "Mohamed Ashiq A",
    val email: String = "ashiiqash@gmail.com",
    val country: String = "India",
    val phone: String = "9585486743",
    val currentLocation: String = "Chennai, India",
    val preferredLocations: String = "Chennai, Bengaluru, Coimbatore, Kochi, Trivandrum",
    val experienceYears: String = "3.2",
    val currentCompany: String = "Techswing Solutions",
    val currentTitle: String = "Lead UI Engineer",
    val currentCtc: String = "",
    val expectedCtc: String = "",
    val noticePeriodDays: String = "30",
    val skills: String = "React.js, Next.js, TypeScript, JavaScript, Tailwind CSS, Material UI, AG Grid",
    val linkedinUrl: String = "",
    val githubUrl: String = "",
    val aiServerUrl: String = "",
    val resumeText: String = DEFAULT_RESUME_TEXT,
    val willingToRelocate: Boolean = true,
    val requiresSponsorship: Boolean = false
)

private const val DEFAULT_RESUME_TEXT = """MOHAMED ASHIQ A
Frontend Engineer | React.js, Next.js, TypeScript | Fintech & Banking
Chennai, India | +91-9585486743 | ashiiqash@gmail.com

SUMMARY
Lead UI Engineer with 3+ years of experience building banking and fintech web applications in React.js, Next.js and TypeScript. Work includes ATM/POS transaction reconciliation, debit card management and mPOS merchant portals. Mentor developers, review code and define frontend architecture and coding standards.

SKILLS
Frontend: React.js, Next.js, TypeScript, JavaScript (ES6+), HTML5, CSS3, React Hooks, State Management, Responsive Design, Cross-Browser Compatibility, Accessibility (WCAG)
Backend: Node.js, REST API Design and Integration, MongoDB
Libraries and tools: Tailwind CSS, Material UI, AG Grid, Formik, React Hook Form, Git

EXPERIENCE
Lead UI Engineer | Techswing Solutions | May 2026 - Present
- Define frontend architecture and coding standards for React.js, Next.js and TypeScript banking and fintech products.
- Mentor frontend developers and review code to keep component design consistent across product teams.

Software Developer | Techswing Solutions | Jan 2024 - Apr 2026
- Built frontend for a debit card management product covering card lifecycle, PIN configuration and card number customization.
- Led end-to-end frontend development of mPOS merchant and operations portals with real-time transaction management.
- Built a dispute resolution module and reusable component libraries across multiple product teams.

Software Developer Intern | Sacrosys Technology | Oct 2023 - Jan 2024
- Developed a billing web application with responsive React.js components and REST API integration.

EDUCATION
MCA | Narayanaguru College of Engineering, Anna University | 2020 - 2022 | CGPA 7.8
BCA | Noorul Islam College of Arts and Science, MS University | 2017 - 2020 | CGPA 8.51"""

object AgentState {
    private const val PREFS_NAME = "applypilot_agent_prefs"
    private const val KEY_RULES = "candidate_rules_v3"
    private const val KEY_JOBS = "saved_jobs_v2"
    private const val KEY_AUTO_SUBMIT = "auto_submit_v2"

    private var initialized = false
    private var prefs: SharedPreferences? = null

    val isServiceConnected = mutableStateOf(false)
    val isRunning = mutableStateOf(false)
    val queueMode = mutableStateOf(false)
    val autoSubmit = mutableStateOf(true)
    val rules = mutableStateOf(CandidateRules())
    val activeJobId = mutableStateOf<String?>(null)
    val appliedCount = mutableStateOf(0)
    val actionCountThisJob = mutableStateOf(0)
    val scrollCountThisJob = mutableStateOf(0)
    val resumeManualClickedThisJob = mutableStateOf(false)
    val awaitingCountryPickThisJob = mutableStateOf(false)
    val liveStatusText = mutableStateOf("Idle")
    val lastSearchSummary = mutableStateOf("")
    var lastScreenHash: String = ""
    var unchangedScrolls: Int = 0
    var loadingWaits: Int = 0
    val attemptedKeysThisJob = mutableSetOf<String>()
    val jobs = mutableStateListOf<JobItem>()
    val logs = mutableStateListOf<String>()

    fun init(context: Context) {
        if (initialized) return
        initialized = true
        val p = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs = p
        autoSubmit.value = p.getBoolean(KEY_AUTO_SUBMIT, true)
        loadRules(p)
        loadJobs(p)
    }

    private fun loadRules(p: SharedPreferences) {
        val raw = p.getString(KEY_RULES, null) ?: return
        runCatching {
            val o = JSONObject(raw)
            val d = CandidateRules()
            rules.value = CandidateRules(
                keywords = o.optString("keywords", d.keywords),
                locationFilter = o.optString("locationFilter", d.locationFilter),
                firstName = o.optString("firstName", d.firstName),
                lastName = o.optString("lastName", d.lastName),
                fullName = o.optString("fullName", d.fullName),
                email = o.optString("email", d.email),
                country = o.optString("country", d.country),
                phone = o.optString("phone", d.phone),
                currentLocation = o.optString("currentLocation", d.currentLocation),
                preferredLocations = o.optString("preferredLocations", d.preferredLocations),
                experienceYears = o.optString("experienceYears", d.experienceYears),
                currentCompany = o.optString("currentCompany", d.currentCompany),
                currentTitle = o.optString("currentTitle", d.currentTitle),
                currentCtc = o.optString("currentCtc", d.currentCtc),
                expectedCtc = o.optString("expectedCtc", d.expectedCtc),
                noticePeriodDays = o.optString("noticePeriodDays", d.noticePeriodDays),
                skills = o.optString("skills", d.skills),
                linkedinUrl = o.optString("linkedinUrl", d.linkedinUrl),
                githubUrl = o.optString("githubUrl", d.githubUrl),
                aiServerUrl = o.optString("aiServerUrl", d.aiServerUrl),
                resumeText = o.optString("resumeText", d.resumeText),
                willingToRelocate = o.optBoolean("willingToRelocate", d.willingToRelocate),
                requiresSponsorship = o.optBoolean("requiresSponsorship", d.requiresSponsorship)
            )
        }
    }

    fun saveRules(updated: CandidateRules) {
        val cleaned = updated.copy(
            fullName = "${updated.firstName.trim()} ${updated.lastName.trim()}".trim().ifBlank { updated.fullName.trim() }
        )
        rules.value = cleaned
        val o = JSONObject().apply {
            put("keywords", cleaned.keywords)
            put("locationFilter", cleaned.locationFilter)
            put("firstName", cleaned.firstName)
            put("lastName", cleaned.lastName)
            put("fullName", cleaned.fullName)
            put("email", cleaned.email)
            put("country", cleaned.country)
            put("phone", cleaned.phone)
            put("currentLocation", cleaned.currentLocation)
            put("preferredLocations", cleaned.preferredLocations)
            put("experienceYears", cleaned.experienceYears)
            put("currentCompany", cleaned.currentCompany)
            put("currentTitle", cleaned.currentTitle)
            put("currentCtc", cleaned.currentCtc)
            put("expectedCtc", cleaned.expectedCtc)
            put("noticePeriodDays", cleaned.noticePeriodDays)
            put("skills", cleaned.skills)
            put("linkedinUrl", cleaned.linkedinUrl)
            put("githubUrl", cleaned.githubUrl)
            put("aiServerUrl", cleaned.aiServerUrl)
            put("resumeText", cleaned.resumeText)
            put("willingToRelocate", cleaned.willingToRelocate)
            put("requiresSponsorship", cleaned.requiresSponsorship)
        }
        prefs?.edit()?.putString(KEY_RULES, o.toString())?.apply()
    }

    fun setAutoSubmit(enabled: Boolean) {
        autoSubmit.value = enabled
        prefs?.edit()?.putBoolean(KEY_AUTO_SUBMIT, enabled)?.apply()
    }

    private fun loadJobs(p: SharedPreferences) {
        val raw = p.getString(KEY_JOBS, null) ?: return
        runCatching {
            val arr = JSONArray(raw)
            jobs.clear()
            var applied = 0
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                val statusName = o.optString("status", JobStatus.MATCHED.name)
                val st = runCatching { JobStatus.valueOf(statusName) }.getOrDefault(JobStatus.MATCHED)
                if (st == JobStatus.APPLIED) applied++
                jobs.add(
                    JobItem(
                        id = o.optString("id", "job_$i"),
                        company = o.optString("company", "Company"),
                        role = o.optString("role", "Developer"),
                        platform = o.optString("platform", "company"),
                        jobUrl = o.optString("jobUrl", ""),
                        location = o.optString("location", "India"),
                        source = o.optString("source", "Job Board"),
                        status = mutableStateOf(st)
                    )
                )
            }
            appliedCount.value = applied
        }
    }

    fun persistJobs() {
        val arr = JSONArray()
        jobs.take(80).forEach { j ->
            val o = JSONObject().apply {
                put("id", j.id)
                put("company", j.company)
                put("role", j.role)
                put("platform", j.platform)
                put("jobUrl", j.jobUrl)
                put("location", j.location)
                put("source", j.source)
                put("status", j.status.value.name)
            }
            arr.put(o)
        }
        prefs?.edit()?.putString(KEY_JOBS, arr.toString())?.apply()
    }

    fun activeJob(): JobItem? {
        val id = activeJobId.value ?: return null
        return jobs.firstOrNull { it.id == id }
    }

    fun mergeDiscoveredJobs(found: List<JobItem>): Int {
        val existingUrls = jobs.map { it.jobUrl.trim().lowercase(Locale.getDefault()) }.toMutableSet()
        var added = 0
        for (item in found) {
            val norm = item.jobUrl.trim().lowercase(Locale.getDefault())
            if (norm.isBlank() || existingUrls.contains(norm)) continue
            existingUrls.add(norm)
            jobs.add(0, item)
            added++
        }
        while (jobs.size > 80) {
            jobs.removeAt(jobs.lastIndex)
        }
        persistJobs()
        return added
    }

    fun setJobStatus(job: JobItem, status: JobStatus) {
        val wasApplied = job.status.value == JobStatus.APPLIED
        job.status.value = status
        if (!wasApplied && status == JobStatus.APPLIED) {
            appliedCount.value += 1
        } else if (wasApplied && status != JobStatus.APPLIED) {
            appliedCount.value = (appliedCount.value - 1).coerceAtLeast(0)
        }
        persistJobs()
    }

    fun approveAllMatched(): Int {
        var count = 0
        jobs.forEach { job ->
            if (job.status.value == JobStatus.MATCHED) {
                job.status.value = JobStatus.APPROVED
                count++
            }
        }
        if (count > 0) persistJobs()
        return count
    }

    fun nextApprovedJob(excludeId: String? = null): JobItem? {
        return jobs.firstOrNull { it.status.value == JobStatus.APPROVED && it.id != excludeId }
    }

    fun isPlaceholderValue(value: String): Boolean {
        val v = value.trim().lowercase(Locale.getDefault())
        return v.isEmpty() ||
            v == "select" ||
            v == "select..." ||
            v == "select an option" ||
            v == "choose..." ||
            v == "choose an option" ||
            v == "please select" ||
            v == "type here" ||
            v == "enter value" ||
            v == "none" ||
            v == "--"
    }

    fun armJob(job: JobItem, enableQueue: Boolean = false) {
        if (enableQueue) queueMode.value = true
        activeJobId.value = job.id
        actionCountThisJob.value = 0
        scrollCountThisJob.value = 0
        resumeManualClickedThisJob.value = false
        awaitingCountryPickThisJob.value = false
        lastScreenHash = ""
        unchangedScrolls = 0
        loadingWaits = 0
        attemptedKeysThisJob.clear()
        val remaining = jobs.count { it.status.value == JobStatus.APPROVED && it.id != job.id }
        liveStatusText.value = if (queueMode.value && remaining > 0) {
            "Opening ${job.company} (+$remaining queued)..."
        } else {
            "Opening ${job.targetAppLabel()}..."
        }
        job.status.value = JobStatus.APPLYING
        isRunning.value = true
        persistJobs()
        log("Armed AI Agent for ${job.company} (${job.targetAppLabel()})${if (queueMode.value) " [Queue Mode]" else ""}.")
    }

    fun stopAgent(reason: String? = null) {
        isRunning.value = false
        queueMode.value = false
        if (!reason.isNullOrBlank()) liveStatusText.value = reason.take(42)
        val current = activeJob()
        if (current != null && current.status.value == JobStatus.APPLYING) {
            current.status.value = JobStatus.APPROVED
            persistJobs()
        }
        if (!reason.isNullOrBlank()) log(reason)
    }

    fun log(msg: String) {
        val time = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
        logs.add(0, "$time — $msg")
        if (logs.size > 50) logs.removeAt(logs.lastIndex)
    }

    fun wholeNumberYears(raw: String): String {
        val cleaned = raw.trim()
        val num = Regex("""\d+(\.\d+)?""").find(cleaned)?.value?.toDoubleOrNull()
        return if (num != null) {
            kotlin.math.floor(num).toInt().coerceIn(0, 40).toString()
        } else {
            "3"
        }
    }

    fun answerForHint(hintRaw: String): String {
        val h = hintRaw.lowercase(Locale.getDefault())
        val r = rules.value
        val intYears = wholeNumberYears(r.experienceYears)
        val digitsOnlyPhone = r.phone.replace(Regex("[^0-9]"), "").let {
            if (it.length > 10 && it.startsWith("91")) it.substring(2) else it
        }
        val skillsHay = "${r.skills} ${r.resumeText}".lowercase(Locale.getDefault())

        return when {
            h.contains("preferred first") || h.contains("preferred name") || h.contains("first name") || h.contains("first_name") || h.contains("given name") -> r.firstName
            h.contains("last name") || h.contains("last_name") || h.contains("surname") || h.contains("family name") -> r.lastName
            h.contains("country code") || h.contains("dial code") || h.contains("calling code") || h.contains("phone_code") -> "+91"
            h.contains("country") -> r.country.ifBlank { "India" }
            h.contains("email") -> r.email
            h.contains("phone") || h.contains("mobile") || h.contains("contact number") || h.contains("whatsapp") || h.contains("telephone") -> digitsOnlyPhone.ifBlank { r.phone }
            h.contains("cover letter") -> ""
            h.contains("resume") || h.contains("curriculum vitae") || h.contains("resume_text") -> r.resumeText
            h.contains("full name") || (h.contains("name") && !h.contains("company") && !h.contains("employer") && !h.contains("college") && !h.contains("university") && !h.contains("file")) -> r.fullName
            h.contains("how many") && (h.contains("year") || h.contains("experience") || h.contains("exp")) -> {
                val coreTech = listOf(
                    "react", "next", "frontend", "front end", "front-end", "ui",
                    "javascript", "typescript", "html", "css", "tailwind", "node",
                    "rest", "api", "mongodb", "git", "material ui", "ag grid",
                    "formik", "hook", "web", "software", "wcag", "accessibility",
                    "fintech", "banking", "state management", "responsive", "redux"
                )
                val knownSkillMentioned = coreTech.any { h.contains(it) } ||
                    r.skills.split(",").map { it.trim().lowercase(Locale.getDefault()) }.any { it.length >= 2 && h.contains(it) }
                if (knownSkillMentioned || h.contains("work experience") && !h.contains("with ")) {
                    intYears
                } else {
                    // Check if a skill name after "with " appears in the candidate's resume text.
                    val topic = Regex("""(?:with|in|of)\s+([a-z0-9.#+/\- ]{2,28})""").find(h)?.groupValues?.get(1)?.trim().orEmpty()
                    val firstWord = topic.split(" ").firstOrNull().orEmpty().trim('?', '.', ',')
                    if (firstWord.length >= 2 && skillsHay.contains(firstWord)) intYears else "0"
                }
            }
            h.contains("total exp") || h.contains("years of exp") || h.contains("years of work") || h.contains("overall exp") || h.contains("relevant exp") || h.contains("experience") -> intYears
            h.contains("notice") || h.contains("how soon") || h.contains("join in") || h.contains("availability to join") ->
                if (r.noticePeriodDays == "0") "0" else Regex("""\d+""").find(r.noticePeriodDays)?.value ?: r.noticePeriodDays
            h.contains("current ctc") || h.contains("current salary") || h.contains("current compensation") || h.contains("present ctc") -> r.currentCtc
            h.contains("expected ctc") || h.contains("expected salary") || h.contains("expected compensation") || h.contains("salary expectation") -> r.expectedCtc
            h.contains("current company") || h.contains("current employer") || h.contains("present company") || h.contains("organization") -> r.currentCompany
            h.contains("designation") || h.contains("current title") || h.contains("current role") -> r.currentTitle
            h.contains("preferred location") || h.contains("preferred city") -> r.preferredLocations
            h.contains("current location") || h.contains("current city") || h.contains("location") || h.contains("city") -> r.currentLocation
            h.contains("linkedin") -> r.linkedinUrl
            h.contains("github") || h.contains("portfolio") || h.contains("website") -> r.githubUrl
            h.contains("skill") || h.contains("tech stack") -> r.skills
            h.contains("degree") || h.contains("qualification") -> "MCA"
            h.contains("sponsor") || h.contains("visa") || h.contains("work permit") -> if (r.requiresSponsorship) "Yes" else "No"
            h.contains("authorized") || h.contains("legally") || h.contains("eligible to work") -> "Yes"
            h.contains("relocat") || h.contains("chennai") || h.contains("bengaluru") || h.contains("bangalore") ||
                h.contains("kochi") || h.contains("trivandrum") || h.contains("thiruvananthapuram") ||
                h.contains("coimbatore") || h.contains("kerala") || h.contains("tamil nadu") ||
                h.contains("hybrid") || h.contains("onsite") || h.contains("work from office") ||
                h.contains("wfo") || h.contains("comfortable") || h.contains("willing") ->
                if (r.willingToRelocate) "Yes" else "No"
            else -> ""
        }
    }

    fun yesNoPreferenceForQuestion(questionRaw: String): String? {
        val q = questionRaw.lowercase(Locale.getDefault())
        val r = rules.value
        return when {
            q.contains("phd") || q.contains("doctorate") -> "No"
            q.contains("bachelor") || q.contains("master") || q.contains("bca") || q.contains("mca") ||
                q.contains("completed the following level of education") || q.contains("degree") -> "Yes"
            q.contains("sponsor") || q.contains("visa") || q.contains("work permit") ->
                if (r.requiresSponsorship) "Yes" else "No"
            q.contains("authorized") || q.contains("legally") || q.contains("eligible to work") -> "Yes"
            q.contains("relocat") || q.contains("commute") || q.contains("comfortable") ||
                q.contains("willing") || q.contains("hybrid") || q.contains("onsite") ||
                q.contains("remote") || q.contains("office") || q.contains("chennai") ||
                q.contains("bengaluru") || q.contains("bangalore") || q.contains("kochi") ||
                q.contains("trivandrum") || q.contains("immediate") || q.contains("agree") ->
                if (r.willingToRelocate) "Yes" else "No"
            else -> null
        }
    }
}
