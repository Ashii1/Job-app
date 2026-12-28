package com.applypilot.agent

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.Locale
import kotlin.math.abs

data class SearchOutcome(
    val jobs: List<JobItem>,
    val summary: String
)

object JobSearchClient {

    private val greenhouseBoards = listOf(
        "stripe" to "Stripe",
        "groww" to "Groww",
        "coinbase" to "Coinbase",
        "vercel" to "Vercel",
        "figma" to "Figma",
        "gitlab" to "GitLab",
        "cloudflare" to "Cloudflare",
        "zscaler" to "Zscaler"
    )

    private val leverBoards = listOf(
        "cred" to "CRED",
        "paytm" to "Paytm",
        "meesho" to "Meesho"
    )

    suspend fun searchMatchingJobs(
        keywordsRaw: String,
        locationFilter: String
    ): SearchOutcome = withContext(Dispatchers.IO) {
        val terms = keywordsRaw
            .split(",")
            .map { it.trim().lowercase(Locale.getDefault()) }
            .filter { it.length >= 2 }
            .ifEmpty { listOf("react", "frontend", "ui") }
        val primaryKw = terms.first()

        val collected = mutableListOf<JobItem>()
        val sourceCounts = linkedMapOf<String, Int>()

        // 1. Live LinkedIn Guest Jobs API (Chennai, Bengaluru, Kerala, Tamil Nadu / Remote)
        val liHubs = when (locationFilter) {
            "remote" -> listOf("Remote India" to "India")
            "all_india" -> listOf(
                "Chennai" to "Chennai, Tamil Nadu, India",
                "Bengaluru" to "Bengaluru, Karnataka, India",
                "India" to "India"
            )
            else -> listOf(
                "Chennai" to "Chennai, Tamil Nadu, India",
                "Bengaluru" to "Bengaluru, Karnataka, India",
                "Kerala" to "Kerala, India"
            )
        }
        var liTotal = 0
        for ((label, geo) in liHubs) {
            val found = fetchLinkedInHub(primaryKw, geo, label, locationFilter == "remote")
            collected.addAll(found)
            liTotal += found.size
        }
        if (liTotal > 0) sourceCounts["LinkedIn"] = liTotal

        // 2. Remotive public remote jobs API
        val remotive = fetchRemotive(terms)
        collected.addAll(remotive)
        if (remotive.isNotEmpty()) sourceCounts["Remotive"] = remotive.size

        // 3. Jobicy public remote jobs API
        val jobicy = fetchJobicy(terms)
        collected.addAll(jobicy)
        if (jobicy.isNotEmpty()) sourceCounts["Jobicy"] = jobicy.size

        // 4. Arbeitnow public board API
        val arbeit = fetchArbeitnow(terms)
        collected.addAll(arbeit)
        if (arbeit.isNotEmpty()) sourceCounts["Arbeitnow"] = arbeit.size

        // 5. Greenhouse & Lever public company boards
        var atsTotal = 0
        for ((slug, company) in greenhouseBoards) {
            val gh = fetchGreenhouse(slug, company, terms)
            collected.addAll(gh)
            atsTotal += gh.size
        }
        for ((slug, company) in leverBoards) {
            val lv = fetchLever(slug, company, terms)
            collected.addAll(lv)
            atsTotal += lv.size
        }
        if (atsTotal > 0) sourceCounts["Company Boards"] = atsTotal

        // Deduplicate, apply location filter, and rank South India + React/UI first
        val seen = mutableSetOf<String>()
        val filtered = collected
            .filter { item ->
                val norm = item.jobUrl.trim().lowercase(Locale.getDefault())
                if (!norm.startsWith("https://") && !norm.startsWith("http://")) return@filter false
                if (!seen.add(norm)) return@filter false
                matchesLocation(item.location, item.platform, locationFilter)
            }
            .sortedByDescending { scoreJob(it) }
            .take(45)

        val summary = if (filtered.isEmpty()) {
            "No live matches returned right now. Check internet or tap Naukri / LinkedIn / Indeed search below."
        } else {
            val breakdown = sourceCounts.entries.joinToString(", ") { "${it.key}: ${it.value}" }
            "Found ${filtered.size} matching jobs ($breakdown)."
        }

        SearchOutcome(filtered, summary)
    }

    private fun httpGet(urlStr: String, accept: String = "application/json"): String? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 7000
                readTimeout = 8000
                instanceFollowRedirects = true
                setRequestProperty(
                    "User-Agent",
                    "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
                )
                setRequestProperty("Accept", accept)
                setRequestProperty("Accept-Language", "en-IN,en;q=0.9")
            }
            if (conn.responseCode in 200..299) {
                conn.inputStream.bufferedReader().use { it.readText() }
            } else {
                null
            }
        } catch (_: Exception) {
            null
        } finally {
            conn?.disconnect()
        }
    }

    private fun fetchLinkedInHub(
        primaryKw: String,
        geoQuery: String,
        hubLabel: String,
        remoteOnly: Boolean
    ): List<JobItem> {
        val kw = URLEncoder.encode("$primaryKw Frontend UI Developer", "UTF-8")
        val loc = URLEncoder.encode(geoQuery, "UTF-8")
        val remoteFlag = if (remoteOnly) "&f_WT=2" else ""
        val url = "https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=$kw&location=$loc&f_AL=true&f_TPR=r2592000$remoteFlag&start=0"
        val html = httpGet(url, "text/html,application/xhtml+xml") ?: return emptyList()

        val titleRegex = Regex("base-search-card__title[^>]*>([\\s\\S]*?)</h3>")
        val compRegex = Regex("hidden-nested-link[^>]*>([\\s\\S]*?)</a>|base-search-card__subtitle[^>]*>([\\s\\S]*?)</h4>")
        val locRegex = Regex("job-search-card__location[^>]*>([\\s\\S]*?)</span>")
        val linkRegex = Regex("base-card__full-link[^>]*href=\"([^\"]+)\"")

        val cards = html.split("<div class=\"base-card").drop(1)
        val out = mutableListOf<JobItem>()
        for (block in cards.take(10)) {
            val role = titleRegex.find(block)?.groupValues?.get(1)?.let { cleanHtml(it) }.orEmpty()
            val compMatch = compRegex.find(block)
            val company = compMatch?.let {
                cleanHtml(it.groupValues[1].ifBlank { it.groupValues[2] })
            }.orEmpty().ifBlank { "Company" }
            val location = locRegex.find(block)?.groupValues?.get(1)?.let { cleanHtml(it) }.orEmpty().ifBlank { hubLabel }
            val rawUrl = linkRegex.find(block)?.groupValues?.get(1)?.let { decodeEntities(it) }?.substringBefore("?").orEmpty()

            if (role.isBlank() || !rawUrl.startsWith("https://")) continue
            val roleLow = role.lowercase(Locale.getDefault())
            if (Regex("""\b(recruiter|sales|marketing|finance|legal|collections|collection|area manager|devops|sre|qa analyst)\b""").containsMatchIn(roleLow)) {
                continue
            }
            out.add(
                JobItem(
                    id = "li_${abs(rawUrl.hashCode())}",
                    company = company.take(100),
                    role = role.take(140),
                    platform = "linkedin",
                    jobUrl = rawUrl,
                    location = location.take(100),
                    source = "LinkedIn · $hubLabel"
                )
            )
        }
        return out
    }

    private fun fetchRemotive(terms: List<String>): List<JobItem> {
        val body = httpGet("https://remotive.com/api/remote-jobs?search=react&limit=25") ?: return emptyList()
        val arr = runCatching { JSONObject(body).optJSONArray("jobs") }.getOrNull() ?: return emptyList()
        val out = mutableListOf<JobItem>()
        for (i in 0 until arr.length()) {
            val j = arr.optJSONObject(i) ?: continue
            val title = j.optString("title").trim()
            val url = j.optString("url").trim()
            if (title.isBlank() || !url.startsWith("https://")) continue
            val desc = j.optString("description")
            if (!matchesTerms(title, desc, terms)) continue
            out.add(
                JobItem(
                    id = "rem_${j.optString("id", i.toString())}",
                    company = j.optString("company_name", "Company").take(100),
                    role = title.take(140),
                    platform = AppLauncher.inferPlatform(url),
                    jobUrl = url,
                    location = j.optString("candidate_required_location", "Remote").ifBlank { "Remote" }.take(100),
                    source = "Remotive"
                )
            )
        }
        return out.take(10)
    }

    private fun fetchJobicy(terms: List<String>): List<JobItem> {
        val body = httpGet("https://jobicy.com/api/v2/remote-jobs?count=20&tag=react") ?: return emptyList()
        val arr = runCatching { JSONObject(body).optJSONArray("jobs") }.getOrNull() ?: return emptyList()
        val out = mutableListOf<JobItem>()
        for (i in 0 until arr.length()) {
            val j = arr.optJSONObject(i) ?: continue
            val title = j.optString("jobTitle").trim()
            val url = j.optString("url").trim()
            if (title.isBlank() || !url.startsWith("https://")) continue
            val desc = j.optString("jobExcerpt")
            if (!matchesTerms(title, desc, terms)) continue
            out.add(
                JobItem(
                    id = "jobicy_${j.optString("id", i.toString())}",
                    company = j.optString("companyName", "Company").take(100),
                    role = title.take(140),
                    platform = AppLauncher.inferPlatform(url),
                    jobUrl = url,
                    location = j.optString("jobGeo", "Remote").ifBlank { "Remote" }.take(100),
                    source = "Jobicy"
                )
            )
        }
        return out.take(8)
    }

    private fun fetchArbeitnow(terms: List<String>): List<JobItem> {
        val body = httpGet("https://www.arbeitnow.com/api/job-board-api") ?: return emptyList()
        val arr = runCatching { JSONObject(body).optJSONArray("data") }.getOrNull() ?: return emptyList()
        val out = mutableListOf<JobItem>()
        for (i in 0 until arr.length()) {
            val j = arr.optJSONObject(i) ?: continue
            val title = j.optString("title").trim()
            val url = j.optString("url").trim()
            if (title.isBlank() || !url.startsWith("https://")) continue
            val desc = j.optString("description")
            if (!matchesTerms(title, desc, terms)) continue
            val loc = j.optString("location").ifBlank { if (j.optBoolean("remote")) "Remote" else "Global" }
            out.add(
                JobItem(
                    id = "arb_${abs(url.hashCode())}",
                    company = j.optString("company_name", "Company").take(100),
                    role = title.take(140),
                    platform = AppLauncher.inferPlatform(url),
                    jobUrl = url,
                    location = loc.take(100),
                    source = "Arbeitnow"
                )
            )
        }
        return out.take(6)
    }

    private fun fetchGreenhouse(slug: String, company: String, terms: List<String>): List<JobItem> {
        val body = httpGet("https://boards-api.greenhouse.io/v1/boards/$slug/jobs") ?: return emptyList()
        val arr = runCatching { JSONObject(body).optJSONArray("jobs") }.getOrNull() ?: return emptyList()
        val out = mutableListOf<JobItem>()
        for (i in 0 until arr.length()) {
            val j = arr.optJSONObject(i) ?: continue
            val title = j.optString("title").trim()
            val url = j.optString("absolute_url").trim()
            if (title.isBlank() || !url.startsWith("https://")) continue
            if (!matchesTerms(title, "", terms)) continue
            val loc = j.optJSONObject("location")?.optString("name").orEmpty().ifBlank { "Global" }
            out.add(
                JobItem(
                    id = "gh_${slug}_${j.optString("id", i.toString())}",
                    company = company,
                    role = title.take(140),
                    platform = "company",
                    jobUrl = url,
                    location = loc.take(100),
                    source = "$company (Greenhouse)"
                )
            )
            if (out.size >= 4) break
        }
        return out
    }

    private fun fetchLever(slug: String, company: String, terms: List<String>): List<JobItem> {
        val body = httpGet("https://api.lever.co/v0/postings/$slug?mode=json") ?: return emptyList()
        val arr = runCatching { JSONArray(body) }.getOrNull() ?: return emptyList()
        val out = mutableListOf<JobItem>()
        for (i in 0 until arr.length()) {
            val j = arr.optJSONObject(i) ?: continue
            val title = j.optString("text").trim()
            val url = j.optString("hostedUrl").trim()
            if (title.isBlank() || !url.startsWith("https://")) continue
            val desc = j.optString("descriptionPlain").take(500)
            if (!matchesTerms(title, desc, terms)) continue
            val loc = j.optJSONObject("categories")?.optString("location").orEmpty().ifBlank { "India" }
            out.add(
                JobItem(
                    id = "lv_${slug}_${j.optString("id", i.toString())}",
                    company = company,
                    role = title.take(140),
                    platform = "company",
                    jobUrl = url,
                    location = loc.take(100),
                    source = "$company (Lever)"
                )
            )
            if (out.size >= 4) break
        }
        return out
    }

    private fun matchesTerms(title: String, desc: String, terms: List<String>): Boolean {
        val hay = "$title ${desc.take(800)}".lowercase(Locale.getDefault())
        return terms.any { hay.contains(it) } ||
            Regex("""\b(react|next\.?js|frontend|front-end|front end|ui developer|ui engineer)\b""")
                .containsMatchIn(title.lowercase(Locale.getDefault()))
    }

    private fun matchesLocation(location: String, platform: String, filter: String): Boolean {
        if (filter == "all_india") return true
        val l = location.lowercase(Locale.getDefault())
        val isSouthIndia = l.contains("chennai") || l.contains("bengaluru") || l.contains("bangalore") ||
            l.contains("coimbatore") || l.contains("madurai") || l.contains("tamil nadu") ||
            l.contains("kochi") || l.contains("cochin") || l.contains("trivandrum") ||
            l.contains("thiruvananthapuram") || l.contains("kerala") || l.contains("karnataka")
        val isRemote = l.contains("remote") || l.contains("worldwide") || l.contains("anywhere") || l.contains("apac") || l.contains("global")
        val isIndia = l.contains("india") || isSouthIndia
        return when (filter) {
            "remote" -> isRemote
            "south_india" -> isSouthIndia || isRemote || (platform == "linkedin" && isIndia)
            else -> true
        }
    }

    private fun scoreJob(j: JobItem): Int {
        var s = 0
        val l = j.location.lowercase(Locale.getDefault())
        val t = j.role.lowercase(Locale.getDefault())
        if (l.contains("chennai")) s += 18
        else if (l.contains("trivandrum") || l.contains("thiruvananthapuram") || l.contains("kochi")) s += 15
        else if (l.contains("bengaluru") || l.contains("bangalore")) s += 14
        else if (l.contains("tamil nadu") || l.contains("kerala") || l.contains("coimbatore")) s += 12
        else if (l.contains("india")) s += 8
        else if (l.contains("remote")) s += 5
        if (j.platform == "linkedin") s += 5
        if (t.contains("react")) s += 5
        if (t.contains("next")) s += 4
        if (t.contains("ui")) s += 4
        if (t.contains("frontend") || t.contains("front end") || t.contains("front-end")) s += 3
        if (t.contains("typescript")) s += 2
        return s
    }

    private fun cleanHtml(raw: String): String {
        return decodeEntities(raw.replace(Regex("<[^>]+>"), " "))
            .replace(Regex("\\s+"), " ")
            .trim()
    }

    private fun decodeEntities(raw: String): String {
        return raw
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&#x27;", "'")
            .replace("&nbsp;", " ")
    }
}
