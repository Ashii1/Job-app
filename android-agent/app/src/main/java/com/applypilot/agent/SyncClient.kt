package com.applypilot.agent

import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

data class SyncOutcome(
    val ok: Boolean,
    val message: String,
    val mergedJobs: Int = 0,
    val mergedTrace: Int = 0
)

/**
 * Bidirectional authenticated sync between the Android ApplyPilot Agent
 * and the ApplyPilot Web Preview / Published Server.
 * Uses Bearer token authentication (no API keys stored on device).
 */
object SyncClient {

    private fun cleanUrl(raw: String): String = raw.trim().trimEnd('/')

    private fun isAllowedUrl(url: String): Boolean =
        url.startsWith("https://") || url.startsWith("http://127.0.0.1")

    fun pushAndPull(rules: CandidateRules): SyncOutcome {
        val base = cleanUrl(rules.aiServerUrl)
        val token = rules.syncToken.trim()
        if (base.isBlank() || !isAllowedUrl(base)) {
            return SyncOutcome(false, "Set your Published HTTPS Server URL in Resume first.")
        }
        if (token.length < 24) {
            return SyncOutcome(false, "Paste your Device Sync Token from the Web Preview.")
        }

        var conn: HttpURLConnection? = null
        return try {
            val payload = JSONObject().apply {
                put("origin", "android")
                put("keywords", rules.keywords)
                put("locationFilter", rules.locationFilter)
                put("profile", JSONObject().apply {
                    put("fullName", rules.fullName)
                    put("email", rules.email)
                    put("phone", rules.phone)
                    put("currentLocation", rules.currentLocation)
                    put("preferredLocations", rules.preferredLocations)
                    put("totalExperienceYears", rules.experienceYears.toDoubleOrNull() ?: 3.0)
                    put("currentCompany", rules.currentCompany)
                    put("currentTitle", rules.currentTitle)
                    put("currentCtc", rules.currentCtc)
                    put("expectedCtc", rules.expectedCtc)
                    put("noticePeriodDays", rules.noticePeriodDays.toIntOrNull() ?: 30)
                    put("skillsText", rules.skills)
                    put("resumeText", rules.resumeText.take(5000))
                    put("linkedinUrl", rules.linkedinUrl)
                    put("githubUrl", rules.githubUrl)
                    put("willingToRelocate", rules.willingToRelocate)
                    put("requiresSponsorship", rules.requiresSponsorship)
                })
                put("jobs", AgentState.toSyncJobsJson())
                put("trace", AgentState.toSyncTraceJson())
            }

            conn = (URL("$base/api/agent/sync").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 6000
                readTimeout = 8000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Authorization", "Bearer $token")
            }
            conn.outputStream.bufferedWriter().use { it.write(payload.toString()) }

            if (conn.responseCode == 401) {
                return SyncOutcome(false, "Sync token rejected — copy the latest token from Web Preview.")
            }
            if (conn.responseCode !in 200..299) {
                return SyncOutcome(false, "Sync server returned HTTP ${conn.responseCode}.")
            }

            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val resp = JSONObject(body)
            val jobsArr = resp.optJSONArray("jobs") ?: JSONArray()
            val traceArr = resp.optJSONArray("trace") ?: JSONArray()
            val profileObj = resp.optJSONObject("profile")
            val remoteKeywords = resp.optString("keywords", "")
            val remoteLoc = resp.optString("locationFilter", "")

            val stats = AgentState.applyRemoteSync(
                remoteProfile = profileObj,
                remoteKeywords = remoteKeywords,
                remoteLocation = remoteLoc,
                remoteJobs = jobsArr,
                remoteTrace = traceArr
            )
            SyncOutcome(
                ok = true,
                message = "Synced ${stats.first} job(s) & ${stats.second} agent step(s).",
                mergedJobs = stats.first,
                mergedTrace = stats.second
            )
        } catch (e: Exception) {
            SyncOutcome(false, "Sync failed: ${e.message?.take(60) ?: "network error"}")
        } finally {
            conn?.disconnect()
        }
    }
}
