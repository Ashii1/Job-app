package com.applypilot.agent

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

data class AiDecision(
    val action: String, // click | fill | select_option | scroll_down | pause_login | done_applied | wait
    val elementId: Int,
    val value: String,
    val reason: String,
    val phase: String = "THINK",
    val fieldLabel: String = ""
)

data class AiServerStatus(
    val live: Boolean,
    val message: String
)

object AiDecisionClient {

    fun checkServerStatus(serverBaseUrl: String): AiServerStatus {
        val cleanBase = serverBaseUrl.trim().trimEnd('/')
        if (cleanBase.isBlank()) {
            return AiServerStatus(false, "No AI Server URL set — publish the app and paste its HTTPS URL below.")
        }
        if (!cleanBase.startsWith("https://") && !cleanBase.startsWith("http://127.0.0.1")) {
            return AiServerStatus(false, "URL must start with https://")
        }
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("$cleanBase/api/agent/status").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 5000
                readTimeout = 5000
            }
            if (conn.responseCode !in 200..299) {
                return AiServerStatus(false, "Server returned HTTP ${conn.responseCode} — make sure the app is Published.")
            }
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val o = JSONObject(body)
            val ready = o.optBoolean("aiReady", false)
            val model = o.optString("model", "gemini")
            if (ready) {
                AiServerStatus(true, "Connected to live Gemini AI Agent ($model).")
            } else {
                AiServerStatus(false, "Server reachable, but Gemini AI is not configured on it.")
            }
        } catch (e: Exception) {
            AiServerStatus(false, "Cannot reach server: ${e.message?.take(60) ?: "network error"}")
        } finally {
            conn?.disconnect()
        }
    }

    fun requestDecision(
        serverBaseUrl: String,
        snapshotJson: JSONObject,
        rules: CandidateRules,
        actionHistory: List<String> = emptyList()
    ): AiDecision? {
        val cleanBase = serverBaseUrl.trim().trimEnd('/')
        if (cleanBase.isBlank()) return null
        if (!cleanBase.startsWith("https://") && !cleanBase.startsWith("http://127.0.0.1")) return null

        var conn: HttpURLConnection? = null
        return try {
            val histArr = org.json.JSONArray()
            actionHistory.takeLast(8).forEach { histArr.put(it.take(160)) }

            val payload = JSONObject().apply {
                put("snapshot", snapshotJson)
                put("actionHistory", histArr)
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
                        put("resumeText", rules.resumeText.take(3500))
                        put("willingToRelocate", rules.willingToRelocate)
                        put("requiresSponsorship", rules.requiresSponsorship)
                    }
                )
            }

            conn = (URL("$cleanBase/api/agent/decide-action").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 5000
                readTimeout = 10000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }
            conn.outputStream.bufferedWriter().use { it.write(payload.toString()) }
            if (conn.responseCode !in 200..299) return null

            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val o = JSONObject(body)
            val action = o.optString("action", "wait")
            if (action !in setOf("click", "fill", "select_option", "scroll_down", "pause_login", "done_applied", "wait")) {
                return null
            }
            AiDecision(
                action = action,
                elementId = o.optInt("elementId", 0),
                value = o.optString("value", ""),
                reason = o.optString("reason", "AI agent decision"),
                phase = o.optString("phase", "THINK"),
                fieldLabel = o.optString("fieldLabel", "")
            )
        } catch (_: Exception) {
            null
        } finally {
            conn?.disconnect()
        }
    }
}
