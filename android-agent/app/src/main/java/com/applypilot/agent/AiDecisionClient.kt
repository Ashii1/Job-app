package com.applypilot.agent

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

data class AiDecision(
    val action: String, // click | fill | scroll_down | pause_login | done_applied | wait
    val elementId: Int,
    val value: String,
    val reason: String
)

object AiDecisionClient {

    fun requestDecision(
        serverBaseUrl: String,
        snapshotJson: JSONObject,
        rules: CandidateRules
    ): AiDecision? {
        val cleanBase = serverBaseUrl.trim().trimEnd('/')
        if (cleanBase.isBlank()) return null
        if (!cleanBase.startsWith("https://") && !cleanBase.startsWith("http://127.0.0.1")) return null

        var conn: HttpURLConnection? = null
        return try {
            val payload = JSONObject().apply {
                put("snapshot", snapshotJson)
                put(
                    "profile",
                    JSONObject().apply {
                        put("firstName", rules.firstName)
                        put("lastName", rules.lastName)
                        put("fullName", rules.fullName)
                        put("email", rules.email)
                        put("country", rules.country)
                        put("phone", rules.phone)
                        put("currentLocation", rules.currentLocation)
                        put("preferredLocations", rules.preferredLocations)
                        put("experienceYears", rules.experienceYears)
                        put("currentCompany", rules.currentCompany)
                        put("currentTitle", rules.currentTitle)
                        put("currentCtc", rules.currentCtc)
                        put("expectedCtc", rules.expectedCtc)
                        put("noticePeriodDays", rules.noticePeriodDays)
                        put("skills", rules.skills)
                        put("linkedinUrl", rules.linkedinUrl)
                        put("willingToRelocate", rules.willingToRelocate)
                        put("requiresSponsorship", rules.requiresSponsorship)
                    }
                )
            }

            conn = (URL("$cleanBase/api/agent/decide-action").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 5000
                readTimeout = 8000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }
            conn.outputStream.bufferedWriter().use { it.write(payload.toString()) }
            if (conn.responseCode !in 200..299) return null

            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val o = JSONObject(body)
            val action = o.optString("action", "wait")
            if (action !in setOf("click", "fill", "scroll_down", "pause_login", "done_applied", "wait")) {
                return null
            }
            AiDecision(
                action = action,
                elementId = o.optInt("elementId", 0),
                value = o.optString("value", ""),
                reason = o.optString("reason", "AI agent decision")
            )
        } catch (_: Exception) {
            null
        } finally {
            conn?.disconnect()
        }
    }
}
