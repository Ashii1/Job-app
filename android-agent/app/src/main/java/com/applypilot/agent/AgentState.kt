package com.applypilot.agent

import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

data class JobItem(
    val company: String,
    val role: String,
    val platform: String,
    val jobUrl: String,
    val location: String,
    val status: MutableState<String> = mutableStateOf("Ready")
)

data class CandidateRules(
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
    val isServiceConnected = mutableStateOf(false)
    val isRunning = mutableStateOf(false)
    val autoSubmit = mutableStateOf(true)
    val rules = mutableStateOf(CandidateRules())
    val activeIndex = mutableStateOf(0)
    val appliedCount = mutableStateOf(0)
    val jobs = mutableStateListOf<JobItem>(

    )
    val logs = mutableStateListOf<String>()

    fun log(msg: String) {
        val time = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
        logs.add(0, "$time — $msg")
        if (logs.size > 40) logs.removeAt(logs.lastIndex)
    }

    fun answerForHint(hintRaw: String): String {
        val h = hintRaw.lowercase(Locale.getDefault())
        val r = rules.value
        return when {
            h.contains("email") -> r.email
            h.contains("phone") || h.contains("mobile") || h.contains("contact") -> r.phone
            h.contains("full name") || (h.contains("name") && !h.contains("company")) -> r.fullName
            (h.contains("react") || h.contains("next") || h.contains("frontend") || h.contains("ui") || h.contains("javascript") || h.contains("typescript")) &&
                (h.contains("year") || h.contains("exp")) -> r.experienceYears
            h.contains("total exp") || h.contains("years of exp") || h.contains("overall exp") -> r.experienceYears
            h.contains("notice") || h.contains("how soon") -> if (r.noticePeriodDays == "0") "Immediate" else r.noticePeriodDays
            h.contains("current ctc") || h.contains("current salary") -> r.currentCtc
            h.contains("expected ctc") || h.contains("expected salary") || h.contains("expectation") -> r.expectedCtc
            h.contains("current company") || h.contains("employer") -> r.currentCompany
            h.contains("designation") || h.contains("title") -> r.currentTitle
            h.contains("preferred location") -> r.preferredLocations
            h.contains("location") || h.contains("city") -> r.currentLocation
            h.contains("linkedin") -> r.linkedinUrl
            h.contains("github") || h.contains("portfolio") -> r.githubUrl
            h.contains("skill") -> r.skills
            h.contains("relocat") || h.contains("chennai") || h.contains("bengaluru") || h.contains("bangalore") ||
                h.contains("kochi") || h.contains("trivandrum") || h.contains("kerala") -> if (r.willingToRelocate) "Yes" else "No"
            h.contains("sponsor") || h.contains("visa") -> if (r.requiresSponsorship) "Yes" else "No"
            else -> ""
        }
    }
}
