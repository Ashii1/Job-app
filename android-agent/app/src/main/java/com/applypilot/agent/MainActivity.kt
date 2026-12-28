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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

private val BrandBlue = Color(0xFF1D4ED8)
private val SlateInk = Color(0xFF0F172A)
private val SlateMuted = Color(0xFF64748B)
private val SlateBorder = Color(0xFFE2E8F0)
private val SurfaceBg = Color(0xFFF8FAFC)
private val SuccessGreen = Color(0xFF15803D)
private val WarningAmber = Color(0xFFB45309)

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

private enum class AgentTab(val title: String) {
    DISCOVER("Discover"),
    APPROVED("Approved"),
    RULES("Rules")
}

@Composable
private fun ApplyPilotApp(onOpenAccessibilitySettings: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var activeTab by remember { mutableStateOf(AgentTab.DISCOVER) }
    var isSearching by remember { mutableStateOf(false) }

    val connected by AgentState.isServiceConnected
    val running by AgentState.isRunning
    val autoSubmit by AgentState.autoSubmit
    val rules by AgentState.rules
    val searchSummary by AgentState.lastSearchSummary

    val matchedJobs = AgentState.jobs.filter { it.status.value == JobStatus.MATCHED }
    val approvedJobs = AgentState.jobs.filter {
        it.status.value in listOf(
            JobStatus.APPROVED,
            JobStatus.APPLYING,
            JobStatus.PAUSED,
            JobStatus.APPLIED,
            JobStatus.ALREADY_APPLIED
        )
    }
    val readyToApplyCount = AgentState.jobs.count {
        it.status.value == JobStatus.APPROVED || it.status.value == JobStatus.PAUSED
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
                                "ApplyPilot Agent",
                                fontSize = 18.sp,
                                fontWeight = FontWeight.Bold,
                                color = SlateInk
                            )
                            Text(
                                if (connected) "Accessibility Enabled" else "Accessibility Off",
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium,
                                color = if (connected) SuccessGreen else WarningAmber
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
                                Text("Stop", fontSize = 12.sp)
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
                            .padding(vertical = 10.dp, horizontal = 8.dp),
                        horizontalArrangement = Arrangement.SpaceEvenly
                    ) {
                        AgentTab.entries.forEach { tab ->
                            val selected = activeTab == tab
                            val countBadge = when (tab) {
                                AgentTab.DISCOVER -> matchedJobs.size
                                AgentTab.APPROVED -> readyToApplyCount
                                AgentTab.RULES -> 0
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
            AgentTab.DISCOVER -> DiscoverTab(
                modifier = Modifier.padding(innerPadding),
                keywordsInitial = rules.keywords,
                locationInitial = rules.locationFilter,
                isSearching = isSearching,
                searchSummary = searchSummary,
                matchedJobs = matchedJobs,
                onSearch = { kw, loc ->
                    AgentState.saveRules(rules.copy(keywords = kw, locationFilter = loc))
                    isSearching = true
                    scope.launch {
                        val outcome = JobSearchClient.searchMatchingJobs(kw, loc)
                        val added = AgentState.mergeDiscoveredJobs(outcome.jobs)
                        AgentState.lastSearchSummary.value = "${outcome.summary} ($added new)"
                        AgentState.log(outcome.summary)
                        isSearching = false
                    }
                },
                onOpenPortalSearch = { portal, kw, loc ->
                    AgentState.saveRules(rules.copy(keywords = kw, locationFilter = loc))
                    val opened = AppLauncher.openNativePortalSearch(context, portal, kw, loc)
                    AgentState.log(
                        if (opened) "Opened ${portal.replaceFirstChar { it.uppercase() }} search."
                        else "Could not open $portal search."
                    )
                },
                onApproveAll = {
                    val count = AgentState.approveAllMatched()
                    AgentState.log("Approved $count job(s) for auto-apply.")
                    if (count > 0) activeTab = AgentTab.APPROVED
                },
                onApproveOne = { job ->
                    AgentState.setJobStatus(job, JobStatus.APPROVED)
                    AgentState.log("Approved: ${job.role} at ${job.company}")
                },
                onSkipOne = { job ->
                    AgentState.setJobStatus(job, JobStatus.SKIPPED)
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
                        source = "Manual Link",
                        status = mutableStateOf(JobStatus.APPROVED)
                    )
                    AgentState.jobs.add(0, item)
                    AgentState.persistJobs()
                    AgentState.log("Added & approved link for ${item.targetAppLabel()}.")
                    activeTab = AgentTab.APPROVED
                }
            )

            AgentTab.APPROVED -> ApprovedTab(
                modifier = Modifier.padding(innerPadding),
                connected = connected,
                running = running,
                autoSubmit = autoSubmit,
                approvedJobs = approvedJobs,
                onToggleAutoSubmit = { AgentState.setAutoSubmit(it) },
                onEnableAccessibility = onOpenAccessibilitySettings,
                onLaunchJob = { job ->
                    AgentState.armJob(job, enableQueue = false)
                    val ok = AppLauncher.openJobInSourceApp(context, job)
                    if (!ok) {
                        AgentState.stopAgent("Could not open ${job.targetAppLabel()} for ${job.company}.")
                    }
                },
                onLaunchQueue = { firstJob ->
                    AgentState.armJob(firstJob, enableQueue = true)
                    val ok = AppLauncher.openJobInSourceApp(context, firstJob)
                    if (!ok) {
                        AgentState.stopAgent("Could not open ${firstJob.targetAppLabel()} for ${firstJob.company}.")
                    }
                },
                onStopAgent = { AgentState.stopAgent("Agent paused by user.") },
                onMarkApplied = { job -> AgentState.setJobStatus(job, JobStatus.APPLIED) },
                onRemoveJob = { job ->
                    AgentState.jobs.remove(job)
                    AgentState.persistJobs()
                },
                onGoDiscover = { activeTab = AgentTab.DISCOVER }
            )

            AgentTab.RULES -> RulesTab(
                modifier = Modifier.padding(innerPadding),
                initialRules = rules,
                onSave = { updated ->
                    AgentState.saveRules(updated)
                    AgentState.log("Saved auto-fill profile rules.")
                }
            )
        }
    }
}

@Composable
private fun DiscoverTab(
    modifier: Modifier,
    keywordsInitial: String,
    locationInitial: String,
    isSearching: Boolean,
    searchSummary: String,
    matchedJobs: List<JobItem>,
    onSearch: (String, String) -> Unit,
    onOpenPortalSearch: (String, String, String) -> Unit,
    onApproveAll: () -> Unit,
    onApproveOne: (JobItem) -> Unit,
    onSkipOne: (JobItem) -> Unit,
    onAddManualUrl: (String) -> Unit
) {
    var keywords by remember(keywordsInitial) { mutableStateOf(keywordsInitial) }
    var locationFilter by remember(locationInitial) { mutableStateOf(locationInitial) }
    var showManual by remember { mutableStateOf(false) }
    var manualUrl by remember { mutableStateOf("") }

    LazyColumn(
        modifier = modifier.fillMaxSize().padding(horizontal = 16.dp),
        contentPadding = PaddingValues(vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Card(
                colors = CardDefaults.cardColors(containerColor = Color.White),
                border = BorderStroke(1.dp, SlateBorder),
                shape = RoundedCornerShape(12.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("Search Matching Jobs", fontWeight = FontWeight.SemiBold, fontSize = 15.sp, color = SlateInk)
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
                            val active = locationFilter == key
                            FilterChip(
                                selected = active,
                                onClick = { locationFilter = key },
                                label = { Text(label, fontSize = 12.sp) }
                            )
                        }
                    }

                    Button(
                        onClick = { onSearch(keywords, locationFilter) },
                        enabled = !isSearching,
                        modifier = Modifier.fillMaxWidth().height(48.dp)
                    ) {
                        if (isSearching) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(18.dp),
                                color = Color.White,
                                strokeWidth = 2.dp
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text("Searching live jobs...")
                        } else {
                            Text("Find Matching Jobs")
                        }
                    }

                    if (searchSummary.isNotBlank()) {
                        Text(searchSummary, fontSize = 12.sp, color = SlateMuted)
                    }
                }
            }
        }

        item {
            Card(
                colors = CardDefaults.cardColors(containerColor = Color.White),
                border = BorderStroke(1.dp, SlateBorder),
                shape = RoundedCornerShape(12.dp)
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Browse Inside Installed Apps", fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = SlateInk)
                    Text(
                        "Naukri & Indeed block background search from mobile apps. Tap below to open filtered searches directly inside each app.",
                        fontSize = 11.sp,
                        color = SlateMuted
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        OutlinedButton(
                            onClick = { onOpenPortalSearch("naukri", keywords, locationFilter) },
                            modifier = Modifier.weight(1f),
                            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp)
                        ) { Text("Naukri", fontSize = 12.sp, maxLines = 1) }
                        OutlinedButton(
                            onClick = { onOpenPortalSearch("linkedin", keywords, locationFilter) },
                            modifier = Modifier.weight(1f),
                            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp)
                        ) { Text("LinkedIn", fontSize = 12.sp, maxLines = 1) }
                        OutlinedButton(
                            onClick = { onOpenPortalSearch("indeed", keywords, locationFilter) },
                            modifier = Modifier.weight(1f),
                            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp)
                        ) { Text("Indeed", fontSize = 12.sp, maxLines = 1) }
                    }
                }
            }
        }

        if (matchedJobs.isNotEmpty()) {
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        "Pending Approval (${matchedJobs.size})",
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 14.sp,
                        color = SlateInk
                    )
                    TextButton(onClick = onApproveAll) {
                        Text("Approve All", fontWeight = FontWeight.SemiBold)
                    }
                }
            }

            items(matchedJobs, key = { it.id }) { job ->
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color.White),
                    border = BorderStroke(1.dp, SlateBorder),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            job.role,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 14.sp,
                            color = SlateInk,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            "${job.company} · ${job.location}",
                            fontSize = 12.sp,
                            color = SlateMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            "Opens in ${job.targetAppLabel()} · ${job.source}",
                            fontSize = 11.sp,
                            color = BrandBlue,
                            fontWeight = FontWeight.Medium
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                            Button(
                                onClick = { onApproveOne(job) },
                                modifier = Modifier.weight(1f),
                                contentPadding = PaddingValues(vertical = 8.dp)
                            ) {
                                Text("Approve", fontSize = 13.sp)
                            }
                            OutlinedButton(
                                onClick = { onSkipOne(job) },
                                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)
                            ) {
                                Text("Skip", fontSize = 13.sp)
                            }
                        }
                    }
                }
            }
        }

        item {
            TextButton(onClick = { showManual = !showManual }) {
                Text(if (showManual) "Hide custom job link" else "+ Add a specific job link manually", fontSize = 12.sp)
            }
            if (showManual) {
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color.White),
                    border = BorderStroke(1.dp, SlateBorder),
                    shape = RoundedCornerShape(12.dp)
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
                                    showManual = false
                                }
                            },
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text("Save & Approve Link")
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ApprovedTab(
    modifier: Modifier,
    connected: Boolean,
    running: Boolean,
    autoSubmit: Boolean,
    approvedJobs: List<JobItem>,
    onToggleAutoSubmit: (Boolean) -> Unit,
    onEnableAccessibility: () -> Unit,
    onLaunchJob: (JobItem) -> Unit,
    onLaunchQueue: (JobItem) -> Unit,
    onStopAgent: () -> Unit,
    onMarkApplied: (JobItem) -> Unit,
    onRemoveJob: (JobItem) -> Unit,
    onGoDiscover: () -> Unit
) {
    val nextReady = approvedJobs.firstOrNull {
        it.status.value == JobStatus.APPROVED || it.status.value == JobStatus.PAUSED
    }
    val readyCount = approvedJobs.count { it.status.value == JobStatus.APPROVED || it.status.value == JobStatus.PAUSED }
    val appliedTotal = approvedJobs.count { it.status.value == JobStatus.APPLIED }

    LazyColumn(
        modifier = modifier.fillMaxSize().padding(horizontal = 16.dp),
        contentPadding = PaddingValues(vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Card(
                colors = CardDefaults.cardColors(containerColor = Color.White),
                border = BorderStroke(1.dp, SlateBorder),
                shape = RoundedCornerShape(12.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Auto-click Submit", fontWeight = FontWeight.SemiBold, fontSize = 14.sp, color = SlateInk)
                            Text("Fills fields & submits without pausing", fontSize = 11.sp, color = SlateMuted)
                        }
                        Switch(checked = autoSubmit, onCheckedChange = onToggleAutoSubmit)
                    }
                    Text(
                        "Applied: $appliedTotal · Ready: ${approvedJobs.count { it.status.value == JobStatus.APPROVED }}",
                        fontSize = 12.sp,
                        color = SlateMuted
                    )
                    Text(
                        "Agent: ${AgentState.liveStatusText.value}",
                        fontSize = 11.sp,
                        color = BrandBlue,
                        fontWeight = FontWeight.Medium
                    )
                    if (!connected) {
                        Button(onClick = onEnableAccessibility, modifier = Modifier.fillMaxWidth()) {
                            Text("Enable Accessibility Permission")
                        }
                    } else if (nextReady != null) {
                        Button(
                            onClick = { onLaunchQueue(nextReady) },
                            modifier = Modifier.fillMaxWidth().height(48.dp)
                        ) {
                            Text(
                                if (readyCount > 1) "Start Auto-Apply Queue ($readyCount jobs)"
                                else "Open & Auto-Apply (${nextReady.targetAppLabel()})"
                            )
                        }
                    }
                }
            }
        }

        if (approvedJobs.isEmpty()) {
            item {
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color.White),
                    border = BorderStroke(1.dp, SlateBorder),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("No approved jobs yet", fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                        Text(
                            "Go to Discover, tap Find Matching Jobs, and approve the ones you want ApplyPilot to open and submit.",
                            fontSize = 12.sp,
                            color = SlateMuted
                        )
                        Button(onClick = onGoDiscover, modifier = Modifier.fillMaxWidth()) {
                            Text("Find Matching Jobs")
                        }
                    }
                }
            }
        } else {
            items(approvedJobs, key = { it.id }) { job ->
                val st = job.status.value
                val statusColor = when (st) {
                    JobStatus.APPLIED -> SuccessGreen
                    JobStatus.PAUSED -> WarningAmber
                    JobStatus.APPLYING -> BrandBlue
                    else -> SlateMuted
                }
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color.White),
                    border = BorderStroke(1.dp, SlateBorder),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(job.role, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text("${job.company} · ${job.location}", fontSize = 12.sp, color = SlateMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("${st.label} · ${job.targetAppLabel()}", fontSize = 11.sp, fontWeight = FontWeight.Medium, color = statusColor)

                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                            if (st != JobStatus.APPLIED && st != JobStatus.ALREADY_APPLIED) {
                                Button(
                                    enabled = connected,
                                    onClick = { onLaunchJob(job) },
                                    modifier = Modifier.weight(1f),
                                    contentPadding = PaddingValues(vertical = 8.dp)
                                ) {
                                    Text(
                                        if (running && AgentState.activeJobId.value == job.id) "Running..."
                                        else "Open & Auto-Apply",
                                        fontSize = 12.sp,
                                        maxLines = 1
                                    )
                                }
                                OutlinedButton(
                                    onClick = { onMarkApplied(job) },
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp)
                                ) {
                                    Text("Done", fontSize = 12.sp)
                                }
                            } else {
                                OutlinedButton(
                                    onClick = { onRemoveJob(job) },
                                    modifier = Modifier.fillMaxWidth(),
                                    contentPadding = PaddingValues(vertical = 8.dp)
                                ) {
                                    Text("Remove", fontSize = 12.sp)
                                }
                            }
                        }
                        if (running && AgentState.activeJobId.value == job.id) {
                            TextButton(onClick = onStopAgent) {
                                Text("Stop Agent", fontSize = 12.sp, color = WarningAmber)
                            }
                        }
                    }
                }
            }
        }

        if (AgentState.logs.isNotEmpty()) {
            item {
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color.White),
                    border = BorderStroke(1.dp, SlateBorder),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("Recent Activity", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                        AgentState.logs.take(10).forEach { line ->
                            Text(line, fontSize = 11.sp, color = SlateMuted)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun RulesTab(
    modifier: Modifier,
    initialRules: CandidateRules,
    onSave: (CandidateRules) -> Unit
) {
    var firstName by remember(initialRules) { mutableStateOf(initialRules.firstName) }
    var lastName by remember(initialRules) { mutableStateOf(initialRules.lastName) }
    var email by remember(initialRules) { mutableStateOf(initialRules.email) }
    var country by remember(initialRules) { mutableStateOf(initialRules.country) }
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
    var resumeText by remember(initialRules) { mutableStateOf(initialRules.resumeText) }
    var relocate by remember(initialRules) { mutableStateOf(initialRules.willingToRelocate) }
    var sponsorship by remember(initialRules) { mutableStateOf(initialRules.requiresSponsorship) }
    var savedBanner by remember { mutableStateOf(false) }

    LazyColumn(
        modifier = modifier.fillMaxSize().padding(horizontal = 16.dp),
        contentPadding = PaddingValues(vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        item {
            Card(
                colors = CardDefaults.cardColors(containerColor = Color.White),
                border = BorderStroke(1.dp, SlateBorder),
                shape = RoundedCornerShape(12.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Auto-Fill Profile & Rules", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(value = firstName, onValueChange = { firstName = it }, label = { Text("First Name") }, modifier = Modifier.weight(1f), singleLine = true)
                        OutlinedTextField(value = lastName, onValueChange = { lastName = it }, label = { Text("Last Name") }, modifier = Modifier.weight(1f), singleLine = true)
                    }
                    OutlinedTextField(value = email, onValueChange = { email = it }, label = { Text("Email") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(value = country, onValueChange = { country = it }, label = { Text("Country") }, modifier = Modifier.weight(1f), singleLine = true)
                        OutlinedTextField(value = phone, onValueChange = { phone = it }, label = { Text("Phone (10 digits)") }, modifier = Modifier.weight(1f), singleLine = true)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(value = exp, onValueChange = { exp = it }, label = { Text("Exp (yrs)") }, modifier = Modifier.weight(1f), singleLine = true)
                        OutlinedTextField(value = notice, onValueChange = { notice = it }, label = { Text("Notice (days)") }, modifier = Modifier.weight(1f), singleLine = true)
                    }
                    OutlinedTextField(value = company, onValueChange = { company = it }, label = { Text("Current Company") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                    OutlinedTextField(value = title, onValueChange = { title = it }, label = { Text("Current Title") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(value = currentCtc, onValueChange = { currentCtc = it }, label = { Text("Current CTC") }, modifier = Modifier.weight(1f), singleLine = true)
                        OutlinedTextField(value = expectedCtc, onValueChange = { expectedCtc = it }, label = { Text("Expected CTC") }, modifier = Modifier.weight(1f), singleLine = true)
                    }
                    OutlinedTextField(value = city, onValueChange = { city = it }, label = { Text("Current Location") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                    OutlinedTextField(value = skills, onValueChange = { skills = it }, label = { Text("Skills") }, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = linkedin, onValueChange = { linkedin = it }, label = { Text("LinkedIn URL") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                    OutlinedTextField(
                        value = aiServerUrl,
                        onValueChange = { aiServerUrl = it },
                        label = { Text("AI Backend URL (optional)") },
                        placeholder = { Text("https://your-applypilot-server.example.com") },
                        supportingText = { Text("Built-in smart Page Analyzer runs offline automatically. Optional: add a deployed ApplyPilot server for Gemini reasoning on unfamiliar custom forms.") },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true
                    )
                    OutlinedTextField(
                        value = resumeText,
                        onValueChange = { resumeText = it },
                        label = { Text("Plain-Text Resume (for Enter manually)") },
                        modifier = Modifier.fillMaxWidth(),
                        minLines = 4,
                        maxLines = 8
                    )

                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("Willing to relocate / hybrid / onsite", fontSize = 13.sp)
                        Switch(checked = relocate, onCheckedChange = { relocate = it })
                    }
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("Requires visa sponsorship", fontSize = 13.sp)
                        Switch(checked = sponsorship, onCheckedChange = { sponsorship = it })
                    }

                    Button(
                        onClick = {
                            onSave(
                                initialRules.copy(
                                    firstName = firstName.trim(),
                                    lastName = lastName.trim(),
                                    email = email.trim(),
                                    country = country.trim(),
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
                                    resumeText = resumeText.trim(),
                                    willingToRelocate = relocate,
                                    requiresSponsorship = sponsorship
                                )
                            )
                            savedBanner = true
                        },
                        modifier = Modifier.fillMaxWidth().height(48.dp)
                    ) {
                        Text("Save Rules")
                    }
                    if (savedBanner) {
                        Text("Rules saved on device.", fontSize = 12.sp, color = SuccessGreen)
                    }
                }
            }
        }
    }
}
