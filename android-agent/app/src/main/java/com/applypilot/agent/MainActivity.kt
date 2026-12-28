package com.applypilot.agent

import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// Exact shared ApplyPilot design tokens matching Web Preview
private val BrandBlue = Color(0xFF1D4ED8)
private val SlateInk = Color(0xFF0F172A)
private val SlateBody = Color(0xFF334155)
private val SlateMuted = Color(0xFF64748B)
private val SlateBorder = Color(0xFFE2E8F0)
private val SurfaceBg = Color(0xFFF8FAFC)
private val SuccessGreen = Color(0xFF15803D)
private val WarningAmber = Color(0xFFB45309)
private val DangerRed = Color(0xFFB91C1C)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AgentState.init(applicationContext)
        setContent {
            MaterialTheme(
                colorScheme = lightColorScheme(
                    primary = BrandBlue,
                    onPrimary = Color.White,
                    background = SurfaceBg,
                    surface = Color.White,
                    onSurface = SlateInk
                )
            ) {
                ApplyPilotApp(
                    onOpenAccessibilitySettings = {
                        startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                    }
                )
            }
        }
    }
}

// Identical 3 tabs as the Web Preview
private enum class AgentTab(val title: String) {
    AGENT("Agent"),
    APPLIED("Applied"),
    RESUME("Resume")
}

@Composable
private fun ApplyPilotApp(onOpenAccessibilitySettings: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var activeTab by remember { mutableStateOf(AgentTab.AGENT) }
    var isSearching by remember { mutableStateOf(false) }
    var isSyncing by remember { mutableStateOf(false) }

    val connected by AgentState.isServiceConnected
    val running by AgentState.isRunning
    val autoSubmit by AgentState.autoSubmit
    val rules by AgentState.rules
    val aiLive by AgentState.aiServerLive
    val syncStatus by AgentState.syncStatusMsg
    val searchSummary by AgentState.lastSearchSummary

    // Auto-check AI Brain + Pull synced Web Preview data on launch
    LaunchedEffect(Unit) {
        val currentRules = AgentState.rules.value
        if (currentRules.aiServerUrl.isNotBlank()) {
            val aiStatus = withContext(Dispatchers.IO) {
                AiDecisionClient.checkServerStatus(currentRules.aiServerUrl)
            }
            AgentState.aiServerLive.value = aiStatus.live
            AgentState.aiServerStatusMsg.value = aiStatus.message
            if (currentRules.syncToken.trim().length >= 24) {
                val synced = withContext(Dispatchers.IO) {
                    SyncClient.pushAndPull(currentRules)
                }
                AgentState.syncStatusMsg.value = synced.message
            }
        }
    }

    val queuedJobs = AgentState.jobs.filter {
        it.status.value in listOf(
            JobStatus.APPROVED,
            JobStatus.MATCHED,
            JobStatus.APPLYING,
            JobStatus.PAUSED
        )
    }
    val appliedJobs = AgentState.jobs.filter {
        it.status.value in listOf(JobStatus.APPLIED, JobStatus.ALREADY_APPLIED)
    }
    val totalJobsCount = AgentState.jobs.size

    val runSync: () -> Unit = {
        if (!isSyncing) {
            isSyncing = true
            scope.launch {
                val r = AgentState.rules.value
                if (r.aiServerUrl.isNotBlank()) {
                    val aiRes = withContext(Dispatchers.IO) { AiDecisionClient.checkServerStatus(r.aiServerUrl) }
                    AgentState.aiServerLive.value = aiRes.live
                    AgentState.aiServerStatusMsg.value = aiRes.message
                }
                val res = withContext(Dispatchers.IO) { SyncClient.pushAndPull(r) }
                AgentState.syncStatusMsg.value = res.message
                AgentState.log(res.message)
                isSyncing = false
            }
        }
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.White)
            .statusBarsPadding()
            .navigationBarsPadding(),
        containerColor = SurfaceBg,
        topBar = {
            Surface(color = Color.White, shadowElevation = 0.dp) {
                Column {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                "ApplyPilot",
                                fontSize = 18.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = SlateInk
                            )
                            Text(
                                buildString {
                                    append(if (aiLive) "Gemini Live" else "AI Offline")
                                    append(" · ")
                                    append(if (connected) "Agent On" else "Enable Access")
                                    if (AgentState.lastSyncedAt.value.isNotBlank()) {
                                        append(" · Synced")
                                    }
                                },
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium,
                                color = if (aiLive && connected) SuccessGreen else WarningAmber
                            )
                        }
                        if (!connected) {
                            OutlinedButton(
                                onClick = onOpenAccessibilitySettings,
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)
                            ) {
                                Text("Enable", fontSize = 12.sp)
                            }
                        } else if (running) {
                            OutlinedButton(
                                onClick = { AgentState.stopAgent("Agent stopped by user.") },
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)
                            ) {
                                Text("Stop", fontSize = 12.sp, color = WarningAmber)
                            }
                        } else {
                            TextButton(onClick = runSync, enabled = !isSyncing) {
                                Text(if (isSyncing) "Syncing..." else "Sync", fontSize = 12.sp)
                            }
                        }
                    }
                    HorizontalDivider(color = SlateBorder, thickness = 1.dp)
                }
            }
        },
        bottomBar = {
            Surface(color = Color.White) {
                Column {
                    HorizontalDivider(color = SlateBorder, thickness = 1.dp)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 8.dp, horizontal = 8.dp),
                        horizontalArrangement = Arrangement.SpaceEvenly
                    ) {
                        AgentTab.entries.forEach { tab ->
                            val selected = activeTab == tab
                            val countBadge = when (tab) {
                                AgentTab.AGENT -> queuedJobs.size
                                AgentTab.APPLIED -> appliedJobs.size
                                AgentTab.RESUME -> 0
                            }
                            TextButton(
                                onClick = { activeTab = tab },
                                modifier = Modifier.weight(1f)
                            ) {
                                Text(
                                    if (countBadge > 0) "${tab.title} ($countBadge)" else tab.title,
                                    fontSize = 13.sp,
                                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                                    color = if (selected) BrandBlue else SlateMuted,
                                    maxLines = 1
                                )
                            }
                        }
                    }
                }
            }
        }
    ) { innerPadding ->
        when (activeTab) {
            AgentTab.AGENT -> AgentTabView(
                modifier = Modifier.padding(innerPadding),
                rules = rules,
                connected = connected,
                running = running,
                aiLive = aiLive,
                syncStatus = syncStatus,
                autoSubmit = autoSubmit,
                isSearching = isSearching,
                isSyncing = isSyncing,
                searchSummary = searchSummary,
                queuedJobs = queuedJobs,
                appliedCount = appliedJobs.size,
                totalCount = totalJobsCount,
                onToggleAutoSubmit = { AgentState.setAutoSubmit(it) },
                onEnableAccessibility = onOpenAccessibilitySettings,
                onSyncNow = runSync,
                onSearch = { kw, loc ->
                    AgentState.saveRules(rules.copy(keywords = kw, locationFilter = loc))
                    isSearching = true
                    scope.launch {
                        val round = AgentState.searchRound
                        val excluded = AgentState.allKnownExcludedUrls()
                        val outcome = JobSearchClient.searchMatchingJobs(
                            keywordsRaw = kw,
                            locationFilter = loc,
                            aiServerUrl = AgentState.rules.value.aiServerUrl,
                            excludeUrls = excluded,
                            searchRound = round
                        )
                        val added = AgentState.mergeDiscoveredJobs(outcome.jobs)
                        AgentState.approveAllMatched()
                        AgentState.bumpSearchRound()
                        AgentState.lastSearchSummary.value = "${outcome.summary} ($added added to queue · round #${round + 1})"
                        AgentState.addTrace(
                            "OBSERVE",
                            "Multi-Portal Job Discovery",
                            "$added new job(s)",
                            outcome.summary,
                            "phone",
                            ""
                        )
                        AgentState.log(outcome.summary)
                        if (rules.syncToken.trim().length >= 24 && rules.aiServerUrl.isNotBlank()) {
                            withContext(Dispatchers.IO) { SyncClient.pushAndPull(AgentState.rules.value) }
                        }
                        isSearching = false
                    }
                },
                onLaunchQueue = { firstJob ->
                    AgentState.addTrace("THINK", firstJob.company, "Auto-Apply Queue", "Launching signed-in app for autonomous apply.", "phone", firstJob.company)
                    AgentState.armJob(firstJob, enableQueue = true)
                    val ok = AppLauncher.openJobInSourceApp(context, firstJob)
                    if (!ok) {
                        AgentState.stopAgent("Could not open ${firstJob.targetAppLabel()} for ${firstJob.company}.")
                    }
                },
                onLaunchJob = { job ->
                    AgentState.addTrace("THINK", job.company, job.targetAppLabel(), "Launching autonomous agent on ${job.role}.", "phone", job.company)
                    AgentState.armJob(job, enableQueue = false)
                    val ok = AppLauncher.openJobInSourceApp(context, job)
                    if (!ok) {
                        AgentState.stopAgent("Could not open ${job.targetAppLabel()} for ${job.company}.")
                    }
                },
                onApproveOne = { job ->
                    AgentState.setJobStatus(job, JobStatus.APPROVED)
                    AgentState.addTrace("VERIFY", job.company, "Approved", "Queued for auto-apply.", "phone", job.company)
                },
                onSkipOne = { job ->
                    AgentState.setJobStatus(job, JobStatus.SKIPPED)
                },
                onOpenPortalSearch = { portal, kw, loc ->
                    AgentState.saveRules(rules.copy(keywords = kw, locationFilter = loc))
                    val round = AgentState.searchRound
                    AgentState.bumpSearchRound()
                    if (connected) {
                        AgentState.armPortalScan(portal)
                    }
                    val ok = AppLauncher.openNativePortalSearch(context, portal, kw, loc, round)
                    if (!ok && connected) {
                        AgentState.stopAgent("Could not open ${portal.replaceFirstChar { it.uppercase() }} app.")
                    }
                },
                onAddManualUrl = { url ->
                    val platform = AppLauncher.inferPlatform(url)
                    val item = JobItem(
                        id = "manual_${System.currentTimeMillis()}",
                        company = platform.replaceFirstChar { it.uppercase() },
                        role = "Saved Job Posting",
                        platform = platform,
                        jobUrl = url,
                        location = "India",
                        source = "Added Link",
                        status = mutableStateOf(JobStatus.APPROVED)
                    )
                    AgentState.jobs.add(0, item)
                    AgentState.persistJobs()
                    AgentState.addTrace("OBSERVE", item.company, "Added URL", "Queued for autonomous apply.", "phone", item.company)
                },
                onOpenResume = { activeTab = AgentTab.RESUME },
                onOpenApplied = { activeTab = AgentTab.APPLIED }
            )

            AgentTab.APPLIED -> AppliedTabView(
                modifier = Modifier.padding(innerPadding),
                appliedJobs = appliedJobs,
                onRemoveJob = { job ->
                    AgentState.jobs.remove(job)
                    AgentState.persistJobs()
                },
                onGoAgent = { activeTab = AgentTab.AGENT }
            )

            AgentTab.RESUME -> ResumeTabView(
                modifier = Modifier.padding(innerPadding),
                initialRules = rules,
                syncStatus = syncStatus,
                onSave = { updated ->
                    AgentState.saveRules(updated)
                    AgentState.log("Saved profile & sync settings.")
                },
                onSyncNow = runSync
            )
        }
    }
}

@Composable
private fun AgentTabView(
    modifier: Modifier,
    rules: CandidateRules,
    connected: Boolean,
    running: Boolean,
    aiLive: Boolean,
    syncStatus: String,
    autoSubmit: Boolean,
    isSearching: Boolean,
    isSyncing: Boolean,
    searchSummary: String,
    queuedJobs: List<JobItem>,
    appliedCount: Int,
    totalCount: Int,
    onToggleAutoSubmit: (Boolean) -> Unit,
    onEnableAccessibility: () -> Unit,
    onSyncNow: () -> Unit,
    onSearch: (String, String) -> Unit,
    onLaunchQueue: (JobItem) -> Unit,
    onLaunchJob: (JobItem) -> Unit,
    onApproveOne: (JobItem) -> Unit,
    onSkipOne: (JobItem) -> Unit,
    onOpenPortalSearch: (String, String, String) -> Unit,
    onAddManualUrl: (String) -> Unit,
    onOpenResume: () -> Unit,
    onOpenApplied: () -> Unit
) {
    var keywords by remember(rules.keywords) { mutableStateOf(rules.keywords) }
    var locationFilter by remember(rules.locationFilter) { mutableStateOf(rules.locationFilter) }
    var portalFilter by remember { mutableStateOf("all") }
    var showAddUrl by remember { mutableStateOf(false) }
    var manualUrl by remember { mutableStateOf("") }

    val naukriQueued = queuedJobs.count { it.platform.equals("naukri", ignoreCase = true) }
    val indeedQueued = queuedJobs.count { it.platform.equals("indeed", ignoreCase = true) }
    val linkedinQueued = queuedJobs.count { it.platform.equals("linkedin", ignoreCase = true) }
    val companyQueued = queuedJobs.count {
        !it.platform.equals("naukri", ignoreCase = true) &&
            !it.platform.equals("indeed", ignoreCase = true) &&
            !it.platform.equals("linkedin", ignoreCase = true)
    }

    val visibleQueued = if (portalFilter == "all") {
        queuedJobs
    } else if (portalFilter == "company") {
        queuedJobs.filter {
            !it.platform.equals("naukri", ignoreCase = true) &&
                !it.platform.equals("indeed", ignoreCase = true) &&
                !it.platform.equals("linkedin", ignoreCase = true)
        }
    } else {
        queuedJobs.filter { it.platform.equals(portalFilter, ignoreCase = true) }
    }

    val nextReady = visibleQueued.firstOrNull {
        it.status.value == JobStatus.APPROVED
    } ?: queuedJobs.firstOrNull {
        it.status.value == JobStatus.APPROVED
    }

    LazyColumn(
        modifier = modifier.fillMaxSize().padding(horizontal = 16.dp),
        contentPadding = PaddingValues(vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        // 1. Candidate Strip (matches Web Preview exactly)
        item {
            Card(
                colors = CardDefaults.cardColors(containerColor = Color.White),
                border = BorderStroke(1.dp, SlateBorder),
                shape = RoundedCornerShape(10.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            "${rules.fullName} · ${rules.experienceYears}+ yrs",
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = SlateInk,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            "${rules.preferredLocations} · Notice ${rules.noticePeriodDays}d",
                            fontSize = 11.sp,
                            color = SlateMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    TextButton(onClick = onOpenResume) {
                        Text("Resume", fontSize = 12.sp, color = BrandBlue, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }

        // 2. Honest 3-Column KPI Strip (matches Web Preview exactly)
        item {
            Card(
                colors = CardDefaults.cardColors(containerColor = Color.White),
                border = BorderStroke(1.dp, SlateBorder),
                shape = RoundedCornerShape(10.dp)
            ) {
                Row(modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp)) {
                    Column(modifier = Modifier.weight(1f).padding(horizontal = 14.dp)) {
                        Text("Queued", fontSize = 11.sp, color = SlateMuted)
                        Text("${queuedJobs.size}", fontSize = 22.sp, fontWeight = FontWeight.SemiBold, color = BrandBlue)
                    }
                    Box(modifier = Modifier.width(1.dp).height(40.dp).background(SlateBorder))
                    Column(modifier = Modifier.weight(1f).padding(horizontal = 14.dp)) {
                        Text("Applied", fontSize = 11.sp, color = SlateMuted)
                        Text("$appliedCount", fontSize = 22.sp, fontWeight = FontWeight.SemiBold, color = SuccessGreen)
                    }
                    Box(modifier = Modifier.width(1.dp).height(40.dp).background(SlateBorder))
                    Column(modifier = Modifier.weight(1f).padding(horizontal = 14.dp)) {
                        Text("Total", fontSize = 11.sp, color = SlateMuted)
                        Text("$totalCount", fontSize = 22.sp, fontWeight = FontWeight.SemiBold, color = SlateInk)
                    }
                }
            }
        }

        // 3. Autonomous AI Agent Control Card (matches Web Preview)
        item {
            Card(
                colors = CardDefaults.cardColors(containerColor = Color.White),
                border = BorderStroke(1.dp, SlateBorder),
                shape = RoundedCornerShape(10.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("Autonomous AI Agent", fontWeight = FontWeight.SemiBold, fontSize = 15.sp, color = SlateInk)
                        Text(
                            if (aiLive) "Gemini Live" else "AI Offline",
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = if (aiLive) SuccessGreen else WarningAmber
                        )
                    }

                    Text(
                        if (aiLive && rules.syncToken.trim().length < 24) {
                            "Status: ${AgentState.liveStatusText.value} · Add Sync Token for Web Sync"
                        } else {
                            "Status: ${AgentState.liveStatusText.value} · $syncStatus"
                        },
                        fontSize = 11.sp,
                        color = SlateMuted
                    )

                    OutlinedTextField(
                        value = keywords,
                        onValueChange = { keywords = it },
                        label = { Text("Role keywords") },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true
                    )

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        listOf(
                            "south_india" to "South India",
                            "remote" to "Remote",
                            "all_india" to "All India"
                        ).forEach { (key, label) ->
                            FilterChip(
                                selected = locationFilter == key,
                                onClick = { locationFilter = key },
                                label = { Text(label, fontSize = 11.sp) }
                            )
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Auto-apply & submit without pausing", fontSize = 12.sp, fontWeight = FontWeight.Medium, color = SlateInk)
                            Text("Uses Gemini AI + Resume + Dropdowns", fontSize = 11.sp, color = SlateMuted)
                        }
                        Switch(checked = autoSubmit, onCheckedChange = onToggleAutoSubmit)
                    }

                    if (!connected) {
                        Button(
                            onClick = onEnableAccessibility,
                            modifier = Modifier.fillMaxWidth().height(46.dp)
                        ) {
                            Text("Enable Accessibility Permission")
                        }
                    } else if (nextReady != null) {
                        Button(
                            onClick = { onLaunchQueue(nextReady) },
                            modifier = Modifier.fillMaxWidth().height(48.dp)
                        ) {
                            Text(
                                if (queuedJobs.size > 1) "Start Auto-Apply Queue (${queuedJobs.size} jobs)"
                                else "Start AI Agent on ${nextReady.company}"
                            )
                        }
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        OutlinedButton(
                            onClick = { onSearch(keywords, locationFilter) },
                            enabled = !isSearching,
                            modifier = Modifier.weight(1f)
                        ) {
                            Text(if (isSearching) "Finding..." else "Find Live Jobs", fontSize = 12.sp)
                        }
                        OutlinedButton(
                            onClick = onSyncNow,
                            enabled = !isSyncing,
                            modifier = Modifier.weight(1f)
                        ) {
                            Text(if (isSyncing) "Syncing..." else "Sync Web Data", fontSize = 12.sp)
                        }
                    }

                    if (searchSummary.isNotBlank()) {
                        Text(searchSummary, fontSize = 11.sp, color = SlateMuted)
                    }

                    HorizontalDivider(color = SlateBorder)
                    Text("Scan & auto-apply directly in app:", fontSize = 11.sp, color = SlateMuted)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        listOf("naukri" to "Naukri", "linkedin" to "LinkedIn", "indeed" to "Indeed").forEach { (id, lbl) ->
                            OutlinedButton(
                                onClick = { onOpenPortalSearch(id, keywords, locationFilter) },
                                modifier = Modifier.weight(1f),
                                contentPadding = PaddingValues(horizontal = 4.dp, vertical = 6.dp)
                            ) { Text(lbl, fontSize = 11.sp, maxLines = 1) }
                        }
                    }
                }
            }
        }

        // 4. Live Step-by-Step AI Agent Execution Trace (Full Detailing)
        item {
            Card(
                colors = CardDefaults.cardColors(containerColor = Color.White),
                border = BorderStroke(1.dp, SlateBorder),
                shape = RoundedCornerShape(10.dp)
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("Live AI Agent Trace", fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = SlateInk)
                        Text("${AgentState.trace.size} steps", fontSize = 11.sp, color = SlateMuted)
                    }
                    if (AgentState.trace.isEmpty()) {
                        Text(
                            "Every Observe, Think, Fill, Dropdown, Error-Fix, and Submit step appears here and syncs live to your Web Preview.",
                            fontSize = 11.sp,
                            color = SlateMuted
                        )
                    } else {
                        AgentState.trace.take(12).forEach { step ->
                            val phaseColor = when (step.phase) {
                                "DONE", "VERIFY" -> SuccessGreen
                                "PAUSED", "FIX" -> WarningAmber
                                "BLOCKED" -> DangerRed
                                else -> BrandBlue
                            }
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(SurfaceBg, RoundedCornerShape(6.dp))
                                    .padding(8.dp),
                                verticalArrangement = Arrangement.spacedBy(2.dp)
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Text(
                                        "${step.phase} · ${step.source.uppercase()}",
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = phaseColor,
                                        fontFamily = FontFamily.Monospace
                                    )
                                    Text(step.ts, fontSize = 10.sp, color = SlateMuted, fontFamily = FontFamily.Monospace)
                                }
                                Text(
                                    "${step.target}${if (step.value.isNotBlank()) " → ${step.value}" else ""}",
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Medium,
                                    color = SlateInk
                                )
                                if (step.reason.isNotBlank()) {
                                    Text(step.reason, fontSize = 11.sp, color = SlateBody)
                                }
                            }
                        }
                    }
                }
            }
        }

        // 5. Queued Jobs List with Portal Filter Chips (Naukri | Indeed | LinkedIn | Company)
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("New Queue (${visibleQueued.size})", fontWeight = FontWeight.SemiBold, fontSize = 14.sp, color = SlateInk)
                    TextButton(onClick = onOpenApplied) {
                        Text("Applied ($appliedCount)", fontSize = 12.sp, color = BrandBlue)
                    }
                }
                LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    val chips = listOf(
                        "all" to "All (${queuedJobs.size})",
                        "naukri" to "Naukri ($naukriQueued)",
                        "indeed" to "Indeed ($indeedQueued)",
                        "linkedin" to "LinkedIn ($linkedinQueued)",
                        "company" to "Company ($companyQueued)"
                    )
                    items(chips, key = { it.first }) { (key, label) ->
                        FilterChip(
                            selected = portalFilter == key,
                            onClick = { portalFilter = key },
                            label = { Text(label, fontSize = 11.sp, maxLines = 1) }
                        )
                    }
                }
            }
        }

        if (visibleQueued.isEmpty()) {
            item {
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color.White),
                    border = BorderStroke(1.dp, SlateBorder),
                    shape = RoundedCornerShape(10.dp)
                ) {
                    Column(modifier = Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            if (portalFilter == "all") "No new queued jobs yet" else "No new $portalFilter jobs in queue",
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 13.sp,
                            color = SlateInk
                        )
                        Text(
                            "Tap Find Live Jobs to run a multi-keyword search across Naukri, Indeed, LinkedIn & Company boards (applied jobs are automatically excluded).",
                            fontSize = 12.sp,
                            color = SlateMuted
                        )
                    }
                }
            }
        } else {
            items(visibleQueued, key = { it.id }) { job ->
                val st = job.status.value
                val statusColor = when (st) {
                    JobStatus.PAUSED -> WarningAmber
                    JobStatus.APPLYING -> BrandBlue
                    else -> BrandBlue
                }
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color.White),
                    border = BorderStroke(1.dp, SlateBorder),
                    shape = RoundedCornerShape(10.dp)
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(job.role, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, color = SlateInk, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text("${job.company} · ${job.location} · ${job.targetAppLabel()}", fontSize = 12.sp, color = SlateMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("${st.label} · ${job.source}", fontSize = 11.sp, color = statusColor, fontWeight = FontWeight.Medium)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                            if (st == JobStatus.MATCHED) {
                                Button(
                                    onClick = { onApproveOne(job) },
                                    modifier = Modifier.weight(1f),
                                    contentPadding = PaddingValues(vertical = 8.dp)
                                ) { Text("Approve", fontSize = 12.sp) }
                            } else {
                                Button(
                                    enabled = connected,
                                    onClick = { onLaunchJob(job) },
                                    modifier = Modifier.weight(1f),
                                    contentPadding = PaddingValues(vertical = 8.dp)
                                ) {
                                    Text(
                                        if (running && AgentState.activeJobId.value == job.id) "Running..."
                                        else "Run AI Agent",
                                        fontSize = 12.sp
                                    )
                                }
                            }
                            OutlinedButton(
                                onClick = { onSkipOne(job) },
                                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp)
                            ) { Text("Skip", fontSize = 12.sp) }
                        }
                    }
                }
            }
        }

        item {
            TextButton(onClick = { showAddUrl = !showAddUrl }) {
                Text(if (showAddUrl) "Hide job link input" else "+ Add specific job URL", fontSize = 12.sp)
            }
            if (showAddUrl) {
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color.White),
                    border = BorderStroke(1.dp, SlateBorder),
                    shape = RoundedCornerShape(10.dp)
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = manualUrl,
                            onValueChange = { manualUrl = it },
                            placeholder = { Text("https://...") },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true
                        )
                        Button(
                            onClick = {
                                val u = manualUrl.trim()
                                if (u.startsWith("https://") || u.startsWith("http://")) {
                                    onAddManualUrl(u)
                                    manualUrl = ""
                                    showAddUrl = false
                                }
                            },
                            modifier = Modifier.fillMaxWidth()
                        ) { Text("Save & Queue Link") }
                    }
                }
            }
        }
    }
}

@Composable
private fun AppliedTabView(
    modifier: Modifier,
    appliedJobs: List<JobItem>,
    onRemoveJob: (JobItem) -> Unit,
    onGoAgent: () -> Unit
) {
    LazyColumn(
        modifier = modifier.fillMaxSize().padding(horizontal = 16.dp),
        contentPadding = PaddingValues(vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        if (appliedJobs.isEmpty()) {
            item {
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color.White),
                    border = BorderStroke(1.dp, SlateBorder),
                    shape = RoundedCornerShape(10.dp)
                ) {
                    Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("No applied jobs yet", fontWeight = FontWeight.SemiBold, fontSize = 14.sp, color = SlateInk)
                        Text(
                            "Completed applications from both this phone agent and your Web Preview appear here automatically.",
                            fontSize = 12.sp,
                            color = SlateMuted
                        )
                        Button(onClick = onGoAgent, modifier = Modifier.fillMaxWidth()) {
                            Text("Go to Agent")
                        }
                    }
                }
            }
        } else {
            items(appliedJobs, key = { it.id }) { job ->
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color.White),
                    border = BorderStroke(1.dp, SlateBorder),
                    shape = RoundedCornerShape(10.dp)
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(job.role, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, color = SlateInk)
                        Text("${job.company} · ${job.location}", fontSize = 12.sp, color = SlateMuted)
                        Text("${job.status.value.label} · ${job.targetAppLabel()}", fontSize = 11.sp, color = SuccessGreen, fontWeight = FontWeight.SemiBold)
                        OutlinedButton(onClick = { onRemoveJob(job) }, modifier = Modifier.fillMaxWidth()) {
                            Text("Remove", fontSize = 12.sp)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ResumeTabView(
    modifier: Modifier,
    initialRules: CandidateRules,
    syncStatus: String,
    onSave: (CandidateRules) -> Unit,
    onSyncNow: () -> Unit
) {
    var firstName by remember(initialRules) { mutableStateOf(initialRules.firstName) }
    var lastName by remember(initialRules) { mutableStateOf(initialRules.lastName) }
    var email by remember(initialRules) { mutableStateOf(initialRules.email) }
    var phone by remember(initialRules) { mutableStateOf(initialRules.phone) }
    var exp by remember(initialRules) { mutableStateOf(initialRules.experienceYears) }
    var notice by remember(initialRules) { mutableStateOf(initialRules.noticePeriodDays) }
    var company by remember(initialRules) { mutableStateOf(initialRules.currentCompany) }
    var title by remember(initialRules) { mutableStateOf(initialRules.currentTitle) }
    var currentCtc by remember(initialRules) { mutableStateOf(initialRules.currentCtc) }
    var expectedCtc by remember(initialRules) { mutableStateOf(initialRules.expectedCtc) }
    var city by remember(initialRules) { mutableStateOf(initialRules.currentLocation) }
    var skills by remember(initialRules) { mutableStateOf(initialRules.skills) }
    var linkedin by remember(initialRules) { mutableStateOf(initialRules.linkedinUrl) }
    var aiServerUrl by remember(initialRules) { mutableStateOf(initialRules.aiServerUrl) }
    var syncToken by remember(initialRules) { mutableStateOf(initialRules.syncToken) }
    var aiFirstMode by remember(initialRules) { mutableStateOf(initialRules.aiFirstMode) }
    var resumeText by remember(initialRules) { mutableStateOf(initialRules.resumeText) }
    var relocate by remember(initialRules) { mutableStateOf(initialRules.willingToRelocate) }
    var sponsorship by remember(initialRules) { mutableStateOf(initialRules.requiresSponsorship) }
    val ruleScope = rememberCoroutineScope()
    var testingAi by remember { mutableStateOf(false) }
    var aiTestResult by remember { mutableStateOf(AgentState.aiServerStatusMsg.value) }
    var savedBanner by remember { mutableStateOf(false) }

    LazyColumn(
        modifier = modifier.fillMaxSize().padding(horizontal = 16.dp),
        contentPadding = PaddingValues(vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        // AI Brain + Web Sync Connection Card
        item {
            Card(
                colors = CardDefaults.cardColors(containerColor = Color.White),
                border = BorderStroke(1.dp, SlateBorder),
                shape = RoundedCornerShape(10.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Live AI Agent & Web Sync", fontWeight = FontWeight.SemiBold, fontSize = 15.sp, color = SlateInk)
                    OutlinedTextField(
                        value = aiServerUrl,
                        onValueChange = { aiServerUrl = it },
                        label = { Text("Published AI Server URL") },
                        placeholder = { Text("https://your-published-app-url") },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true
                    )
                    OutlinedTextField(
                        value = syncToken,
                        onValueChange = { syncToken = it },
                        label = { Text("Device Sync Token (from Web Preview)") },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        OutlinedButton(
                            enabled = !testingAi,
                            onClick = {
                                val urlToTest = aiServerUrl.trim()
                                testingAi = true
                                ruleScope.launch {
                                    val res = withContext(Dispatchers.IO) { AiDecisionClient.checkServerStatus(urlToTest) }
                                    AgentState.aiServerLive.value = res.live
                                    AgentState.aiServerStatusMsg.value = res.message
                                    aiTestResult = res.message
                                    testingAi = false
                                }
                            },
                            modifier = Modifier.weight(1f)
                        ) { Text(if (testingAi) "Testing..." else "Test AI Agent", fontSize = 12.sp) }
                        OutlinedButton(
                            onClick = {
                                onSave(initialRules.copy(aiServerUrl = aiServerUrl.trim(), syncToken = syncToken.trim()))
                                onSyncNow()
                            },
                            modifier = Modifier.weight(1f)
                        ) { Text("Sync Now", fontSize = 12.sp) }
                    }
                    Text(aiTestResult, fontSize = 11.sp, color = if (AgentState.aiServerLive.value) SuccessGreen else WarningAmber)
                    Text("Sync: $syncStatus", fontSize = 11.sp, color = SlateMuted)
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("Use Gemini AI first on every screen", fontSize = 12.sp, modifier = Modifier.weight(1f))
                        Switch(checked = aiFirstMode, onCheckedChange = { aiFirstMode = it })
                    }
                }
            }
        }

        // Candidate Resume & Auto-Fill Profile Card
        item {
            Card(
                colors = CardDefaults.cardColors(containerColor = Color.White),
                border = BorderStroke(1.dp, SlateBorder),
                shape = RoundedCornerShape(10.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Resume & Profile Rules", fontWeight = FontWeight.SemiBold, fontSize = 15.sp, color = SlateInk)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(value = firstName, onValueChange = { firstName = it }, label = { Text("First Name") }, modifier = Modifier.weight(1f), singleLine = true)
                        OutlinedTextField(value = lastName, onValueChange = { lastName = it }, label = { Text("Last Name") }, modifier = Modifier.weight(1f), singleLine = true)
                    }
                    OutlinedTextField(value = email, onValueChange = { email = it }, label = { Text("Email") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(value = phone, onValueChange = { phone = it }, label = { Text("Phone") }, modifier = Modifier.weight(1f), singleLine = true)
                        OutlinedTextField(value = exp, onValueChange = { exp = it }, label = { Text("Exp (yrs)") }, modifier = Modifier.weight(1f), singleLine = true)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(value = notice, onValueChange = { notice = it }, label = { Text("Notice (days)") }, modifier = Modifier.weight(1f), singleLine = true)
                        OutlinedTextField(value = city, onValueChange = { city = it }, label = { Text("Location") }, modifier = Modifier.weight(1f), singleLine = true)
                    }
                    OutlinedTextField(value = company, onValueChange = { company = it }, label = { Text("Current Company") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                    OutlinedTextField(value = title, onValueChange = { title = it }, label = { Text("Current Title") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(value = currentCtc, onValueChange = { currentCtc = it }, label = { Text("Current CTC") }, modifier = Modifier.weight(1f), singleLine = true)
                        OutlinedTextField(value = expectedCtc, onValueChange = { expectedCtc = it }, label = { Text("Expected CTC") }, modifier = Modifier.weight(1f), singleLine = true)
                    }
                    OutlinedTextField(value = skills, onValueChange = { skills = it }, label = { Text("Skills") }, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = linkedin, onValueChange = { linkedin = it }, label = { Text("LinkedIn URL") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                    OutlinedTextField(
                        value = resumeText,
                        onValueChange = { resumeText = it },
                        label = { Text("Full Plain-Text Resume") },
                        modifier = Modifier.fillMaxWidth(),
                        minLines = 4,
                        maxLines = 8
                    )
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("Willing to relocate / hybrid / onsite", fontSize = 12.sp)
                        Switch(checked = relocate, onCheckedChange = { relocate = it })
                    }
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("Requires visa sponsorship", fontSize = 12.sp)
                        Switch(checked = sponsorship, onCheckedChange = { sponsorship = it })
                    }
                    Button(
                        onClick = {
                            onSave(
                                initialRules.copy(
                                    firstName = firstName.trim(),
                                    lastName = lastName.trim(),
                                    email = email.trim(),
                                    phone = phone.trim(),
                                    experienceYears = exp.trim(),
                                    noticePeriodDays = notice.trim(),
                                    currentCompany = company.trim(),
                                    currentTitle = title.trim(),
                                    currentCtc = currentCtc.trim(),
                                    expectedCtc = expectedCtc.trim(),
                                    currentLocation = city.trim(),
                                    skills = skills.trim(),
                                    linkedinUrl = linkedin.trim(),
                                    aiServerUrl = aiServerUrl.trim(),
                                    syncToken = syncToken.trim(),
                                    aiFirstMode = aiFirstMode,
                                    resumeText = resumeText.trim(),
                                    willingToRelocate = relocate,
                                    requiresSponsorship = sponsorship
                                )
                            )
                            savedBanner = true
                        },
                        modifier = Modifier.fillMaxWidth().height(48.dp)
                    ) { Text("Save Resume & Rules") }
                    if (savedBanner) {
                        Text("Saved on device — tap Sync Now to push to Web Preview.", fontSize = 12.sp, color = SuccessGreen)
                    }
                }
            }
        }
    }
}
