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
    val fullName: String = "Mohamed Ashiq A",
    val email: String = "ashiiqash@gmail.com",
    val phone: String = "+91-9585486743",
    val currentLocation: String = "Chennai, India",
    val preferredLocations: String = "Chennai, Bengaluru, Coimbatore, Kochi, Trivandrum",
    val experienceYears: String = "3.2",
    val currentCompany: String = "Techswing Solutions",
    val currentTitle: String = "Lead UI Engineer",
    val currentCtc: String = "",
    val expectedCtc: String = "",
    val noticePeriodDays: String = "10",
    val skills: String = "React.js, Next.js, TypeScript, JavaScript, Tailwind CSS, Material UI, AG Grid",
    val linkedinUrl: String = "",
    val githubUrl: String = "",
    val willingToRelocate: Boolean = true,
    val requiresSponsorship: Boolean = false
)

object AgentState {
    private const val PREFS_NAME = "applypilot_agent_prefs"
    private const val KEY_RULES = "candidate_rules_v2"
    private const val KEY_JOBS = "saved_jobs_v2"
    private const val KEY_AUTO_SUBMIT = "auto_submit_v2"

    private var initialized = false
    private var prefs: SharedPreferences? = null

    val isServiceConnected = mutableStateOf(false)
    val isRunning = mutableStateOf(false)
    val autoSubmit = mutableStateOf(true)
    val rules = mutableStateOf(CandidateRules())
    val activeJobId = mutableStateOf<String?>(null)
    val appliedCount = mutableStateOf(0)
    val actionCountThisJob = mutableStateOf(0)
    val scrollCountThisJob = mutableStateOf(0)
    val lastSearchSummary = mutableStateOf("")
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
                fullName = o.optString("fullName", d.fullName),
                email = o.optString("email", d.email),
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
                willingToRelocate = o.optBoolean("willingToRelocate", d.willingToRelocate),
                requiresSponsorship = o.optBoolean("requiresSponsorship", d.requiresSponsorship)
            )
        }
    }

    fun saveRules(updated: CandidateRules) {
        rules.value = updated
        val o = JSONObject().apply {
            put("keywords", updated.keywords)
            put("locationFilter", updated.locationFilter)
            put("fullName", updated.fullName)
            put("email", updated.email)
            put("phone", updated.phone)
            put("currentLocation", updated.currentLocation)
            put("preferredLocations", updated.preferredLocations)
            put("experienceYears", updated.experienceYears)
            put("currentCompany", updated.currentCompany)
            put("currentTitle", updated.currentTitle)
            put("currentCtc", updated.currentCtc)
            put("expectedCtc", updated.expectedCtc)
            put("noticePeriodDays", updated.noticePeriodDays)
            put("skills", updated.skills)
            put("linkedinUrl", updated.linkedinUrl)
            put("githubUrl", updated.githubUrl)
            put("willingToRelocate", updated.willingToRelocate)
            put("requiresSponsorship", updated.requiresSponsorship)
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

    fun armJob(job: JobItem) {
        activeJobId.value = job.id
        actionCountThisJob.value = 0
        scrollCountThisJob.value = 0
        job.status.value = JobStatus.APPLYING
        isRunning.value = true
        persistJobs()
        log("Armed Agent for ${job.company} (${job.targetAppLabel()}).")
    }

    fun stopAgent(reason: String? = null) {
        isRunning.value = false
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

    fun answerForHint(hintRaw: String): String {
        val h = hintRaw.lowercase(Locale.getDefault())
        val r = rules.value
        val parts = r.fullName.trim().split(Regex("\\s+")).filter { it.isNotBlank() }
        val firstName = parts.firstOrNull().orEmpty()
        val lastName = if (parts.size > 1) parts.last() else ""

        return when {
            h.contains("email") -> r.email
            h.contains("phone") || h.contains("mobile") || h.contains("contact number") || h.contains("whatsapp") -> r.phone
            h.contains("first name") -> firstName
            h.contains("last name") || h.contains("surname") -> lastName
            h.contains("full name") || (h.contains("name") && !h.contains("company") && !h.contains("employer") && !h.contains("college") && !h.contains("university")) -> r.fullName
            (h.contains("react") || h.contains("next") || h.contains("frontend") || h.contains("front end") ||
                h.contains("front-end") || h.contains("ui") || h.contains("javascript") || h.contains("typescript") ||
                h.contains("tailwind") || h.contains("html") || h.contains("css")) &&
                (h.contains("year") || h.contains("exp") || h.contains("how many")) -> r.experienceYears
            h.contains("total exp") || h.contains("years of exp") || h.contains("overall exp") || h.contains("relevant exp") || h.contains("experience") -> r.experienceYears
            h.contains("notice") || h.contains("how soon") || h.contains("join in") || h.contains("availability to join") ->
                if (r.noticePeriodDays == "0") "Immediate" else r.noticePeriodDays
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
