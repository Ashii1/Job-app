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
        locationFilter: String,
        aiServerUrl: String = "",
        excludeUrls: List<String> = emptyList(),
        searchRound: Int = 0
    ): SearchOutcome = withContext(Dispatchers.IO) {
        val terms = keywordsRaw
            .split(",")
            .map { it.trim().lowercase(Locale.getDefault()) }
            .filter { it.length >= 2 }
            .ifEmpty { listOf("react", "frontend", "ui", "next.js", "typescript") }

        val excluded = excludeUrls
            .map { AgentState.normalizeJobUrl(it) }
            .filter { it.isNotBlank() }
            .toSet()

        val collected = mutableListOf<JobItem>()
        val sourceNotes = mutableListOf<String>()

        // 1. PRIMARY: Fetch live Naukri + Indeed + LinkedIn + Company jobs from your Published Server
        //    (uses Gemini Google Search grounding so Android actually gets real Naukri & Indeed postings!).
        val cleanServer = aiServerUrl.trim().replace(Regex("/+$"), "")
        if (cleanServer.startsWith("https://") || cleanServer.startsWith("http://")) {
            val serverResult = fetchFromServer(cleanServer, keywordsRaw, locationFilter, excludeUrls, searchRound)
            if (serverResult.first.isNotEmpty()) {
                collected.addAll(serverResult.first)
            }
            if (serverResult.second.isNotBlank()) {
                sourceNotes.add(serverResult.second)
            }
        }

        // 2. DIRECT MULTI-QUERY FALLBACK / ENRICHMENT:
        //    Search MULTIPLE user keywords (rotated per round) + paginated offsets on LinkedIn!
        val variants = buildQueryVariants(terms)
        val liHubs = when (locationFilter) {
            "remote" -> listOf("Remote India" to "India")
            "all_india" -> listOf(
                "Chennai" to "Chennai, Tamil Nadu, India",
                "Bengaluru" to "Bengaluru, Karnataka, India",
                "Hyderabad" to "Hyderabad, Telangana, India",
                "India" to "India"
            )
            else -> listOf(
                "Chennai" to "Chennai, Tamil Nadu, India",
                "Bengaluru" to "Bengaluru, Karnataka, India",
                "Kerala" to "Kerala, India"
            )
        }
        val startOffset = (searchRound % 4) * 25
        for ((idx, pair) in liHubs.withIndex()) {
            val (label, geo) = pair
            val kwQuery = variants[(searchRound + idx) % variants.size]
            val found = fetchLinkedInHub(kwQuery, geo, label, locationFilter == "remote", startOffset)
            collected.addAll(found)
        }

        // 3. Remotive multi-tag remote jobs
        val remTag = terms[searchRound % terms.size].substringBefore(" ")
        collected.addAll(fetchRemotive(terms, remTag))
        if (remTag != "react") collected.addAll(fetchRemotive(terms, "react"))

        // 4. Jobicy multi-tag remote jobs
        collected.addAll(fetchJobicy(terms, remTag))

        // 5. Arbeitnow public board API
        collected.addAll(fetchArbeitnow(terms))

        // 6. Greenhouse & Lever public company boards (only fetch if server didn't already return plenty)
        val hasServerCompany = collected.count { it.platform == "company" } >= 10
        if (!hasServerCompany) {
            for ((slug, company) in greenhouseBoards) {
                collected.addAll(fetchGreenhouse(slug, company, terms))
            }
            for ((slug, company) in leverBoards) {
                collected.addAll(fetchLever(slug, company, terms))
            }
        }

        // Deduplicate, EXCLUDE already-applied / already-skipped URLs, and apply location filter
        val seen = excluded.toMutableSet()
        val uniqueNew = collected.filter { item ->
            val norm = AgentState.normalizeJobUrl(item.jobUrl)
            if (!norm.startsWith("https://") && !norm.startsWith("http://")) return@filter false
            if (!seen.add(norm)) return@filter false
            matchesLocation(item.location, item.platform, locationFilter)
        }

        // Fair round-robin interleaving across Naukri, Indeed, LinkedIn, and Company Boards
        // so Naukri and Indeed ALWAYS appear right at the top instead of buried under LinkedIn!
        val order = listOf("naukri", "indeed", "linkedin", "company")
        val buckets = linkedMapOf(
            "naukri" to mutableListOf<JobItem>(),
            "indeed" to mutableListOf<JobItem>(),
            "linkedin" to mutableListOf<JobItem>(),
            "company" to mutableListOf<JobItem>()
        )
        for (job in uniqueNew) {
            val key = job.platform.lowercase(Locale.getDefault())
            (buckets[key] ?: buckets["company"]!!).add(job)
        }
        order.forEach { key ->
            buckets[key]?.sortByDescending { scoreJob(it) }
        }

        val interleaved = mutableListOf<JobItem>()
        var r = 0
        var addedAny = true
        while (addedAny && interleaved.size < 60) {
            addedAny = false
            for (key in order) {
                val list = buckets[key] ?: continue
                if (r < list.size) {
                    interleaved.add(list[r])
                    addedAny = true
                    if (interleaved.size >= 60) break
                }
            }
            r++
        }

        val counts = linkedMapOf<String, Int>()
        val nCount = interleaved.count { it.platform == "naukri" }
        val iCount = interleaved.count { it.platform == "indeed" }
        val lCount = interleaved.count { it.platform == "linkedin" }
        val cCount = interleaved.count { it.platform == "company" }
        if (nCount > 0) counts["Naukri"] = nCount
        if (iCount > 0) counts["Indeed"] = iCount
        if (lCount > 0) counts["LinkedIn"] = lCount
        if (cCount > 0) counts["Company"] = cCount

        val summary = if (interleaved.isEmpty()) {
            val extra = if (sourceNotes.isNotEmpty()) " (${sourceNotes.joinToString("; ")})" else ""
            "No brand-new cloud jobs on search #${searchRound + 1}$extra. Tap Naukri / Indeed / LinkedIn below to scan & auto-apply directly in the app."
        } else {
            val breakdown = counts.entries.joinToString(", ") { "${it.key}: ${it.value}" }
            val note = if (nCount == 0 && iCount == 0) {
                " · For Naukri & Indeed, tap their Scan & Apply buttons below"
            } else {
                ""
            }
            "Found ${interleaved.size} NEW jobs ($breakdown)$note."
        }

        SearchOutcome(interleaved, summary)
    }

    private fun buildQueryVariants(terms: List<String>): List<String> {
        val out = mutableListOf<String>()
        for (t in terms.take(6)) {
            val label = if (Regex("developer|engineer|architect", RegexOption.IGNORE_CASE).containsMatchIn(t)) {
                t
            } else {
                "$t Developer"
            }
            if (out.none { it.equals(label, ignoreCase = true) }) out.add(label)
        }
        if (out.isEmpty()) {
            out.addAll(listOf("React.js Developer", "Frontend Developer", "UI Developer", "Next.js Developer"))
        } else if (out.size == 1) {
            out.add("${out[0]} UI")
            out.add("Frontend Developer")
        }
        return out
    }

    private fun fetchFromServer(
        serverUrl: String,
        keywords: String,
        locationFilter: String,
        excludeUrls: List<String>,
        searchRound: Int
    ): Pair<List<JobItem>, String> {
        var conn: HttpURLConnection? = null
        return try {
            val mappedLoc = when (locationFilter) {
                "all_india" -> "india"
                "remote" -> "remote"
                else -> "south_india_remote"
            }
            val payload = JSONObject().apply {
                put("keywords", keywords)
                put("locationFilter", mappedLoc)
                put("portals", JSONArray(listOf("naukri", "indeed", "linkedin", "company")))
                put("excludeUrls", JSONArray(excludeUrls.takeLast(300)))
                put("searchRound", searchRound)
                put("includeFintechBoards", true)
                put("limit", 50)
            }
            val bytes = payload.toString().toByteArray(Charsets.UTF_8)
            conn = (URL("$serverUrl/api/jobs/fetch-live").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 9000
                readTimeout = 24000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Accept", "application/json")
            }
            conn.outputStream.use { it.write(bytes) }
            if (conn.responseCode !in 200..299) {
                return Pair(emptyList(), "Server search HTTP ${conn.responseCode}")
            }
            val text = conn.inputStream.bufferedReader().use { it.readText() }
            val root = JSONObject(text)
            val arr = root.optJSONArray("jobs") ?: JSONArray()
            val out = mutableListOf<JobItem>()
            for (i in 0 until arr.length()) {
                val j = arr.optJSONObject(i) ?: continue
                val url = j.optString("jobUrl").trim()
                val role = j.optString("role").trim()
                if (url.isBlank() || role.isBlank()) continue
                val platform = j.optString("platform", AppLauncher.inferPlatform(url)).lowercase(Locale.getDefault())
                out.add(
                    JobItem(
                        id = j.optString("id", "srv_${abs(url.hashCode())}"),
                        company = j.optString("company", "Company").take(100),
                        role = role.take(140),
                        platform = platform,
                        jobUrl = url,
                        location = j.optString("location", "India").ifBlank { "India" }.take(100),
                        source = j.optString("sourceFeed", j.optString("atsProvider", platform.replaceFirstChar { it.uppercase() })),
                        status = androidx.compose.runtime.mutableStateOf(JobStatus.APPROVED)
                    )
                )
            }
            Pair(out, "")
        } catch (e: Exception) {
            Pair(emptyList(), "Server unreachable")
        } finally {
            conn?.disconnect()
        }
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
        queryText: String,
        geoQuery: String,
        hubLabel: String,
        remoteOnly: Boolean,
        startOffset: Int
    ): List<JobItem> {
        val kw = URLEncoder.encode(queryText, "UTF-8")
        val loc = URLEncoder.encode(geoQuery, "UTF-8")
        val remoteFlag = if (remoteOnly) "&f_WT=2" else ""
        val url = "https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=$kw&location=$loc&f_TPR=r2592000$remoteFlag&start=$startOffset"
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

    private fun fetchRemotive(terms: List<String>, searchTag: String): List<JobItem> {
        val enc = URLEncoder.encode(searchTag.ifBlank { "react" }, "UTF-8")
        val body = httpGet("https://remotive.com/api/remote-jobs?search=$enc&limit=25") ?: return emptyList()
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

    private fun fetchJobicy(terms: List<String>, searchTag: String): List<JobItem> {
        val cleanTag = searchTag.replace(Regex("[^a-z0-9]"), "").ifBlank { "react" }
        val body = httpGet("https://jobicy.com/api/v2/remote-jobs?count=20&tag=$cleanTag") ?: return emptyList()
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
            "south_india" -> isSouthIndia || isRemote || isIndia || platform == "naukri" || platform == "indeed"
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
