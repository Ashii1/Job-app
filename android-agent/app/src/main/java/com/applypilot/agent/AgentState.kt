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
    val syncToken: String = "",
    val aiFirstMode: Boolean = true,
    val resumeText: String = DEFAULT_RESUME_TEXT,
    val willingToRelocate: Boolean = true,
    val requiresSponsorship: Boolean = false
)

data class AgentTraceStep(
    val id: String,
    val ts: String,
    val phase: String, // OBSERVE | THINK | FILL | DROPDOWN | FIX | CLICK | VERIFY | PAUSED | DONE | BLOCKED
    val target: String,
    val value: String,
    val reason: String,
    val source: String, // gemini | phone | worker | local
    val jobCompany: String = ""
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
    private const val KEY_APPLIED_HISTORY = "applied_url_history_v1"
    private const val KEY_SEARCH_ROUND = "search_round_v1"

    private var initialized = false
    private var prefs: SharedPreferences? = null

    val isServiceConnected = mutableStateOf(false)
    val isRunning = mutableStateOf(false)
    val queueMode = mutableStateOf(false)
    val portalScanMode = mutableStateOf(false)
    val activeScanPortal = mutableStateOf("")
    val portalScannedTitles = mutableSetOf<String>()
    val autoSubmit = mutableStateOf(true)
    val rules = mutableStateOf(CandidateRules())
    val activeJobId = mutableStateOf<String?>(null)
    val appliedCount = mutableStateOf(0)
    val actionCountThisJob = mutableStateOf(0)
    val scrollCountThisJob = mutableStateOf(0)
    val resumeManualClickedThisJob = mutableStateOf(false)
    val awaitingCountryPickThisJob = mutableStateOf(false)
    var pendingDropdownQuestion: String = ""
    var pendingDropdownSince: Long = 0L
    val pausedForUserInput = mutableStateOf(false)
    val aiServerLive = mutableStateOf(false)
    val aiServerStatusMsg = mutableStateOf("AI Brain Offline — connect Published URL in Resume")
    val syncStatusMsg = mutableStateOf("Not synced yet")
    val lastSyncedAt = mutableStateOf("")
    val liveStatusText = mutableStateOf("Idle")
    val lastSearchSummary = mutableStateOf("")
    var searchRound: Int = 0
    val appliedUrlHistory = mutableSetOf<String>()
    var lastScreenHash: String = ""
    var unchangedScrolls: Int = 0
    var loadingWaits: Int = 0
    val attemptedKeysThisJob = mutableSetOf<String>()
    val aiActionHistory = mutableListOf<String>()
    val jobs = mutableStateListOf<JobItem>()
    val trace = mutableStateListOf<AgentTraceStep>()
    val logs = mutableStateListOf<String>()

    fun init(context: Context) {
        if (initialized) return
        initialized = true
        val p = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs = p
        autoSubmit.value = p.getBoolean(KEY_AUTO_SUBMIT, true)
        searchRound = p.getInt(KEY_SEARCH_ROUND, 0)
        loadAppliedHistory(p)
        loadRules(p)
        loadJobs(p)
    }

    fun normalizeJobUrl(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.isBlank()) return ""
        return runCatching {
            val u = java.net.URI(trimmed)
            val scheme = (u.scheme ?: "https").lowercase(Locale.getDefault())
            val host = (u.host ?: "").lowercase(Locale.getDefault())
            val path = (u.path ?: "").replace(Regex("/+$"), "")
            val keepQuery = (u.rawQuery ?: "")
                .split("&")
                .filter { pair ->
                    val k = pair.substringBefore("=").lowercase(Locale.getDefault())
                    k == "jk" || k == "vjk" || k == "gh_jid"
                }
                .joinToString("&")
            val qPart = if (keepQuery.isNotBlank()) "?$keepQuery" else ""
            "$scheme://$host$path$qPart".lowercase(Locale.getDefault())
        }.getOrElse {
            trimmed.substringBefore("#").replace(Regex("/+$"), "").lowercase(Locale.getDefault())
        }
    }

    private fun loadAppliedHistory(p: SharedPreferences) {
        appliedUrlHistory.clear()
        val raw = p.getString(KEY_APPLIED_HISTORY, null) ?: return
        runCatching {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val u = normalizeJobUrl(arr.optString(i))
                if (u.isNotBlank()) appliedUrlHistory.add(u)
            }
        }
    }

    private fun persistAppliedHistory() {
        val arr = JSONArray()
        appliedUrlHistory.toList().takeLast(500).forEach { arr.put(it) }
        prefs?.edit()?.putString(KEY_APPLIED_HISTORY, arr.toString())?.apply()
    }

    fun bumpSearchRound(): Int {
        searchRound = (searchRound + 1) % 20
        prefs?.edit()?.putInt(KEY_SEARCH_ROUND, searchRound)?.apply()
        return searchRound
    }

    fun allKnownExcludedUrls(): List<String> {
        val out = LinkedHashSet<String>()
        out.addAll(appliedUrlHistory)
        jobs.forEach { j ->
            val st = j.status.value
            if (st == JobStatus.APPLIED || st == JobStatus.ALREADY_APPLIED || st == JobStatus.SKIPPED) {
                val n = normalizeJobUrl(j.jobUrl)
                if (n.isNotBlank()) out.add(n)
            }
        }
        return out.toList().takeLast(400)
    }

    fun rememberExcludedUrl(url: String) {
        val n = normalizeJobUrl(url)
        if (n.isNotBlank() && appliedUrlHistory.add(n)) {
            persistAppliedHistory()
        }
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
                syncToken = o.optString("syncToken", d.syncToken),
                aiFirstMode = o.optBoolean("aiFirstMode", d.aiFirstMode),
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
            put("syncToken", cleaned.syncToken)
            put("aiFirstMode", cleaned.aiFirstMode)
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
                if (st == JobStatus.APPLIED || st == JobStatus.ALREADY_APPLIED) applied++
                val jobUrl = o.optString("jobUrl", "")
                if (st == JobStatus.APPLIED || st == JobStatus.ALREADY_APPLIED || st == JobStatus.SKIPPED) {
                    val norm = normalizeJobUrl(jobUrl)
                    if (norm.isNotBlank()) appliedUrlHistory.add(norm)
                }
                jobs.add(
                    JobItem(
                        id = o.optString("id", "job_$i"),
                        company = o.optString("company", "Company"),
                        role = o.optString("role", "Developer"),
                        platform = o.optString("platform", "company"),
                        jobUrl = jobUrl,
                        location = o.optString("location", "India"),
                        source = o.optString("source", "Job Board"),
                        status = mutableStateOf(st)
                    )
                )
            }
            appliedCount.value = applied
            persistAppliedHistory()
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
        val existingUrls = jobs.map { normalizeJobUrl(it.jobUrl) }.toMutableSet()
        existingUrls.addAll(appliedUrlHistory)
        val fresh = mutableListOf<JobItem>()
        for (item in found) {
            val norm = normalizeJobUrl(item.jobUrl)
            if (norm.isBlank() || existingUrls.contains(norm)) continue
            existingUrls.add(norm)
            fresh.add(item)
        }
        if (fresh.isNotEmpty()) {
            // Insert freshly discovered multi-portal jobs right at the top in interleaved order
            for (i in fresh.indices.reversed()) {
                jobs.add(0, fresh[i])
            }
        }
        // Keep active queued jobs safe; trim oldest finished jobs first while keeping their URLs in appliedUrlHistory
        while (jobs.size > 120) {
            val removableIdx = jobs.indexOfLast {
                it.status.value == JobStatus.APPLIED ||
                    it.status.value == JobStatus.ALREADY_APPLIED ||
                    it.status.value == JobStatus.SKIPPED
            }
            val dropIdx = if (removableIdx >= 0) removableIdx else jobs.lastIndex
            val dropped = jobs.removeAt(dropIdx)
            if (dropped.status.value == JobStatus.APPLIED ||
                dropped.status.value == JobStatus.ALREADY_APPLIED ||
                dropped.status.value == JobStatus.SKIPPED
            ) {
                rememberExcludedUrl(dropped.jobUrl)
            }
        }
        persistJobs()
        return fresh.size
    }

    fun setJobStatus(job: JobItem, status: JobStatus) {
        val wasApplied = job.status.value == JobStatus.APPLIED || job.status.value == JobStatus.ALREADY_APPLIED
        val nowApplied = status == JobStatus.APPLIED || status == JobStatus.ALREADY_APPLIED
        job.status.value = status
        if (nowApplied || status == JobStatus.SKIPPED) {
            rememberExcludedUrl(job.jobUrl)
        }
        if (!wasApplied && nowApplied) {
            appliedCount.value += 1
        } else if (wasApplied && !nowApplied) {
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
        pendingDropdownQuestion = ""
        pendingDropdownSince = 0L
        pausedForUserInput.value = false
        lastScreenHash = ""
        unchangedScrolls = 0
        loadingWaits = 0
        attemptedKeysThisJob.clear()
        aiActionHistory.clear()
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

    fun armPortalScan(portal: String) {
        portalScanMode.value = true
        queueMode.value = false
        activeScanPortal.value = portal.lowercase(Locale.getDefault())
        activeJobId.value = null
        actionCountThisJob.value = 0
        scrollCountThisJob.value = 0
        resumeManualClickedThisJob.value = false
        awaitingCountryPickThisJob.value = false
        pendingDropdownQuestion = ""
        pendingDropdownSince = 0L
        pausedForUserInput.value = false
        lastScreenHash = ""
        unchangedScrolls = 0
        loadingWaits = 0
        attemptedKeysThisJob.clear()
        aiActionHistory.clear()
        isRunning.value = true
        val label = portal.replaceFirstChar { it.uppercase() }
        liveStatusText.value = "Scanning $label for NEW jobs..."
        addTrace("OBSERVE", "$label App Scan", "Started", "Skipping already-applied cards and opening only new jobs.", "phone", label)
        log("Armed Direct Portal Scan on $label app (auto-skipping applied cards).")
    }

    fun stopAgent(reason: String? = null) {
        isRunning.value = false
        queueMode.value = false
        portalScanMode.value = false
        if (!reason.isNullOrBlank()) liveStatusText.value = reason.take(42)
        val current = activeJob()
        if (current != null && current.status.value == JobStatus.APPLYING) {
            current.status.value = JobStatus.APPROVED
            persistJobs()
        }
        if (!reason.isNullOrBlank()) log(reason)
    }

    fun recordAgentStep(step: String) {
        aiActionHistory.add(step.take(150))
        if (aiActionHistory.size > 10) aiActionHistory.removeAt(0)
    }

    fun addTrace(
        phase: String,
        target: String,
        value: String,
        reason: String,
        source: String = "phone",
        jobCompany: String = activeJob()?.company.orEmpty()
    ) {
        val time = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
        val step = AgentTraceStep(
            id = "tr_${System.currentTimeMillis()}_${(Math.random() * 9999).toInt()}",
            ts = time,
            phase = phase.uppercase(Locale.getDefault()).take(12),
            target = target.take(120),
            value = value.take(220),
            reason = reason.take(220),
            source = source.lowercase(Locale.getDefault()),
            jobCompany = jobCompany.take(80)
        )
        trace.add(0, step)
        if (trace.size > 60) trace.removeAt(trace.lastIndex)
    }

    fun toSyncJobsJson(): JSONArray {
        val arr = JSONArray()
        jobs.take(80).forEach { j ->
            val st = when (j.status.value) {
                JobStatus.APPLIED -> "applied"
                JobStatus.ALREADY_APPLIED -> "already_applied"
                JobStatus.APPLYING -> "applying"
                JobStatus.PAUSED -> "paused"
                JobStatus.SKIPPED -> "skipped"
                JobStatus.MATCHED -> "matched"
                JobStatus.APPROVED -> "approved"
            }
            arr.put(JSONObject().apply {
                put("id", j.id)
                put("company", j.company)
                put("role", j.role)
                put("platform", j.platform)
                put("jobUrl", j.jobUrl)
                put("location", j.location)
                put("source", j.source)
                put("status", st)
                put("updatedAt", System.currentTimeMillis())
            })
        }
        return arr
    }

    fun toSyncTraceJson(): JSONArray {
        val arr = JSONArray()
        trace.take(35).forEach { t ->
            arr.put(JSONObject().apply {
                put("id", t.id)
                put("ts", t.ts)
                put("phase", t.phase)
                put("target", t.target)
                put("value", t.value)
                put("reason", t.reason)
                put("source", t.source)
                put("jobCompany", t.jobCompany)
            })
        }
        return arr
    }

    fun applyRemoteSync(
        remoteProfile: JSONObject?,
        remoteKeywords: String,
        remoteLocation: String,
        remoteJobs: JSONArray,
        remoteTrace: JSONArray
    ): Pair<Int, Int> {
        // Merge remote profile without wiping local aiServerUrl / syncToken
        var cur = rules.value
        if (remoteProfile != null) {
            val full = remoteProfile.optString("fullName", cur.fullName).ifBlank { cur.fullName }
            val parts = full.trim().split(Regex("\\s+")).filter { it.isNotBlank() }
            val fName = parts.firstOrNull() ?: cur.firstName
            val lName = if (parts.size > 1) parts.drop(1).joinToString(" ") else cur.lastName
            val updated = cur.copy(
                keywords = remoteKeywords.ifBlank { cur.keywords },
                locationFilter = remoteLocation.ifBlank { cur.locationFilter },
                firstName = fName,
                lastName = lName,
                fullName = full,
                email = remoteProfile.optString("email", cur.email).ifBlank { cur.email },
                phone = remoteProfile.optString("phone", cur.phone).ifBlank { cur.phone },
                currentLocation = remoteProfile.optString("currentLocation", cur.currentLocation).ifBlank { cur.currentLocation },
                preferredLocations = remoteProfile.optString("preferredLocations", cur.preferredLocations).ifBlank { cur.preferredLocations },
                experienceYears = remoteProfile.optString("totalExperienceYears", cur.experienceYears).ifBlank { cur.experienceYears },
                currentCompany = remoteProfile.optString("currentCompany", cur.currentCompany).ifBlank { cur.currentCompany },
                currentTitle = remoteProfile.optString("currentTitle", cur.currentTitle).ifBlank { cur.currentTitle },
                currentCtc = remoteProfile.optString("currentCtc", cur.currentCtc),
                expectedCtc = remoteProfile.optString("expectedCtc", cur.expectedCtc),
                noticePeriodDays = remoteProfile.optString("noticePeriodDays", cur.noticePeriodDays).ifBlank { cur.noticePeriodDays },
                skills = remoteProfile.optString("skillsText", cur.skills).ifBlank { cur.skills },
                resumeText = remoteProfile.optString("resumeText", cur.resumeText).ifBlank { cur.resumeText },
                linkedinUrl = remoteProfile.optString("linkedinUrl", cur.linkedinUrl),
                githubUrl = remoteProfile.optString("githubUrl", cur.githubUrl),
                willingToRelocate = remoteProfile.optBoolean("willingToRelocate", cur.willingToRelocate),
                requiresSponsorship = remoteProfile.optBoolean("requiresSponsorship", cur.requiresSponsorship)
            )
            saveRules(updated)
            cur = updated
        }

        // Merge jobs by normalized URL, never re-opening ALREADY_APPLIED / APPLIED / SKIPPED jobs
        val existingByUrl = jobs.associateBy { normalizeJobUrl(it.jobUrl) }.toMutableMap()
        var mergedJobsCount = 0
        for (i in 0 until remoteJobs.length()) {
            val o = remoteJobs.optJSONObject(i) ?: continue
            val url = o.optString("jobUrl", "").trim()
            if (url.isBlank()) continue
            val key = normalizeJobUrl(url)
            val stRaw = o.optString("status", "approved").lowercase(Locale.getDefault())
            val mappedStatus = when (stRaw) {
                "applied", "submitted", "screening", "assessment", "interview", "offer" -> JobStatus.APPLIED
                "already_applied" -> JobStatus.ALREADY_APPLIED
                "paused", "changes_requested" -> JobStatus.PAUSED
                "applying" -> JobStatus.APPLYING
                "skipped", "rejected", "withdrawn" -> JobStatus.SKIPPED
                "matched", "pending_approval", "draft" -> JobStatus.MATCHED
                else -> JobStatus.APPROVED
            }
            if (mappedStatus == JobStatus.APPLIED || mappedStatus == JobStatus.ALREADY_APPLIED || mappedStatus == JobStatus.SKIPPED) {
                rememberExcludedUrl(url)
            }
            val existing = existingByUrl[key]
            if (existing == null) {
                // Skip bringing in remote "approved" copies of jobs already applied/skipped on this phone
                if (appliedUrlHistory.contains(key) && mappedStatus == JobStatus.APPROVED) {
                    continue
                }
                val item = JobItem(
                    id = o.optString("id", "sync_$i"),
                    company = o.optString("company", "Company"),
                    role = o.optString("role", "Developer"),
                    platform = o.optString("platform", "company"),
                    jobUrl = url,
                    location = o.optString("location", "India"),
                    source = o.optString("source", "Web Sync"),
                    status = mutableStateOf(mappedStatus)
                )
                jobs.add(item)
                existingByUrl[key] = item
                mergedJobsCount++
            } else {
                // Terminal states (APPLIED / ALREADY_APPLIED / SKIPPED) always win over stale APPROVED
                val existingTerminal = existing.status.value == JobStatus.APPLIED ||
                    existing.status.value == JobStatus.ALREADY_APPLIED
                val remoteTerminal = mappedStatus == JobStatus.APPLIED ||
                    mappedStatus == JobStatus.ALREADY_APPLIED
                if (!existingTerminal && remoteTerminal) {
                    setJobStatus(existing, mappedStatus)
                } else if (!existingTerminal && existing.status.value != JobStatus.SKIPPED && mappedStatus == JobStatus.SKIPPED) {
                    setJobStatus(existing, JobStatus.SKIPPED)
                }
                mergedJobsCount++
            }
        }
        appliedCount.value = jobs.count { it.status.value == JobStatus.APPLIED || it.status.value == JobStatus.ALREADY_APPLIED }
        persistJobs()

        // Merge trace steps by ID
        val existingTraceIds = trace.map { it.id }.toMutableSet()
        val incoming = mutableListOf<AgentTraceStep>()
        for (i in 0 until remoteTrace.length()) {
            val t = remoteTrace.optJSONObject(i) ?: continue
            val tid = t.optString("id", "")
            if (tid.isBlank() || existingTraceIds.contains(tid)) continue
            existingTraceIds.add(tid)
            incoming.add(
                AgentTraceStep(
                    id = tid,
                    ts = t.optString("ts", ""),
                    phase = t.optString("phase", "OBSERVE"),
                    target = t.optString("target", ""),
                    value = t.optString("value", ""),
                    reason = t.optString("reason", ""),
                    source = t.optString("source", "gemini"),
                    jobCompany = t.optString("jobCompany", "")
                )
            )
        }
        if (incoming.isNotEmpty()) {
            trace.addAll(0, incoming)
            while (trace.size > 60) trace.removeAt(trace.lastIndex)
        }

        val nowStr = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
        lastSyncedAt.value = nowStr
        syncStatusMsg.value = "Synced at $nowStr"
        return Pair(mergedJobsCount, incoming.size)
    }

    fun log(msg: String) {
        val time = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
        logs.add(0, "$time — $msg")
        if (logs.size > 50) logs.removeAt(logs.lastIndex)
    }

    fun wholeNumberYears(raw: String): String = QuestionBrain.wholeNumberYears(raw)

    fun answerForHint(hintRaw: String, currentValue: String = "", errorMessage: String = ""): String {
        return QuestionBrain.answerInput(hintRaw, currentValue, errorMessage, rules.value)
    }

    fun yesNoPreferenceForQuestion(questionRaw: String): String? {
        return QuestionBrain.chooseOption(questionRaw, listOf("Yes", "No"), rules.value)
    }
}
