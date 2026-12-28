package com.applypilot.agent

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import java.net.URLEncoder
import java.util.Locale

object AppLauncher {

    private const val PKG_LINKEDIN = "com.linkedin.android"
    private const val PKG_NAUKRI = "naukriApp.appModules.login"
    private const val PKG_INDEED = "com.indeed.android.jobsearch"
    private const val PKG_CHROME = "com.android.chrome"

    fun inferPlatform(rawUrl: String): String {
        val host = runCatching { Uri.parse(rawUrl).host?.lowercase(Locale.getDefault()).orEmpty() }.getOrDefault("")
        return when {
            host.contains("linkedin.") -> "linkedin"
            host.contains("naukri.") -> "naukri"
            host.contains("indeed.") -> "indeed"
            else -> "company"
        }
    }

    fun openJobInSourceApp(context: Context, job: JobItem): Boolean {
        val parsed = safeParseHttpUri(job.jobUrl) ?: return false
        val preferredPkg = when (job.platform.lowercase(Locale.getDefault())) {
            "linkedin" -> PKG_LINKEDIN
            "naukri" -> PKG_NAUKRI
            "indeed" -> PKG_INDEED
            else -> inferPackageFromHost(parsed.host.orEmpty())
        }
        return launchWithFallback(context, parsed, preferredPkg)
    }

    fun openNativePortalSearch(
        context: Context,
        portal: String,
        keywords: String,
        locationFilter: String,
        searchRound: Int = 0
    ): Boolean {
        val terms = keywords.split(",").map { it.trim() }.filter { it.length >= 2 }
            .ifEmpty { listOf("React.js Developer", "Frontend Developer", "UI Developer", "Next.js Developer") }
        val activeKw = terms[searchRound % terms.size]
        val encKw = URLEncoder.encode(activeKw, "UTF-8")
        val naukriSlug = activeKw.lowercase(Locale.getDefault())
            .replace(Regex("[^a-z0-9]+"), "-")
            .trim('-')
            .ifBlank { "react-js-developer" }
        val locText = when (locationFilter) {
            "remote" -> "Remote"
            "all_india" -> "India"
            else -> "Chennai, Tamil Nadu, India"
        }
        val encLoc = URLEncoder.encode(locText, "UTF-8")

        val url = when (portal) {
            "naukri" -> when (locationFilter) {
                "remote" -> "https://www.naukri.com/$naukriSlug-jobs?wfhType=2&experience=3&jobAge=7"
                "all_india" -> "https://www.naukri.com/$naukriSlug-jobs?experience=3&jobAge=7"
                else -> "https://www.naukri.com/$naukriSlug-jobs-in-chennai-bengaluru-kochi-thiruvananthapuram?experience=3&jobAge=7"
            }
            "linkedin" -> "https://www.linkedin.com/jobs/search/?keywords=$encKw&location=$encLoc&f_AL=true&f_TPR=r604800"
            "indeed" -> "https://in.indeed.com/jobs?q=$encKw&l=${if (locationFilter == "remote") "Remote" else if (locationFilter == "all_india") "India" else "Chennai%2C+Tamil+Nadu"}&fromage=7"
            else -> return false
        }

        val parsed = safeParseHttpUri(url) ?: return false
        val pkg = when (portal) {
            "naukri" -> PKG_NAUKRI
            "linkedin" -> PKG_LINKEDIN
            "indeed" -> PKG_INDEED
            else -> null
        }
        return launchWithFallback(context, parsed, pkg)
    }

    private fun inferPackageFromHost(hostRaw: String): String? {
        val h = hostRaw.lowercase(Locale.getDefault())
        return when {
            h.contains("linkedin.") -> PKG_LINKEDIN
            h.contains("naukri.") -> PKG_NAUKRI
            h.contains("indeed.") -> PKG_INDEED
            else -> PKG_CHROME
        }
    }

    private fun safeParseHttpUri(rawUrl: String): Uri? {
        val uri = runCatching { Uri.parse(rawUrl.trim()) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase(Locale.getDefault())
        return if (scheme == "https" || scheme == "http") uri else null
    }

    private fun isPackageInstalled(context: Context, pkg: String): Boolean {
        return runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.packageManager.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageInfo(pkg, 0)
            }
            true
        }.getOrDefault(false)
    }

    private fun launchWithFallback(context: Context, uri: Uri, preferredPkg: String?): Boolean {
        // 1. Try native source app (LinkedIn, Naukri, Indeed) first.
        if (!preferredPkg.isNullOrBlank() && isPackageInstalled(context, preferredPkg)) {
            val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                setPackage(preferredPkg)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val started = runCatching { context.startActivity(intent) }.isSuccess
            if (started) return true
        }

        // 2. Fallback to Chrome if installed.
        if (preferredPkg != PKG_CHROME && isPackageInstalled(context, PKG_CHROME)) {
            val chromeIntent = Intent(Intent.ACTION_VIEW, uri).apply {
                setPackage(PKG_CHROME)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val started = runCatching { context.startActivity(chromeIntent) }.isSuccess
            if (started) return true
        }

        // 3. Default system handler fallback.
        val generic = Intent(Intent.ACTION_VIEW, uri).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return runCatching { context.startActivity(generic) }.isSuccess
    }
}
