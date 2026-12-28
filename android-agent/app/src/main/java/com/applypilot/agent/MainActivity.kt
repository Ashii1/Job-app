package com.applypilot.agent

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                AgentDashboard(
                    onOpenAccessibilitySettings = {
                        startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                    },
                    onOpenJobUrl = { rawUrl ->
                        val parsed = runCatching { Uri.parse(rawUrl) }.getOrNull()
                        if (parsed != null && (parsed.scheme == "https" || parsed.scheme == "http")) {
                            startActivity(Intent(Intent.ACTION_VIEW, parsed))
                        }
                    }
                )
            }
        }
    }
}

@Composable
private fun AgentDashboard(
    onOpenAccessibilitySettings: () -> Unit,
    onOpenJobUrl: (String) -> Unit
) {
    val connected by AgentState.isServiceConnected
    val running by AgentState.isRunning
    val autoSubmit by AgentState.autoSubmit
    val applied by AgentState.appliedCount
    var newJobUrl by remember { mutableStateOf("") }

    Surface(modifier = Modifier.fillMaxSize(), color = Color(0xFFF8FAFC)) {
        LazyColumn(
            modifier = Modifier.fillMaxSize().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                Text("ApplyPilot Android Agent", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Text(
                    "Native Accessibility assistant scoped to Naukri, LinkedIn, Indeed & Chrome.",
                    style = MaterialTheme.typography.bodySmall,
                    color = Color(0xFF64748B)
                )
            }

            item {
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            if (connected) "Accessibility Agent: ENABLED" else "Accessibility Agent: NOT ENABLED",
                            fontWeight = FontWeight.SemiBold,
                            color = if (connected) Color(0xFF15803D) else Color(0xFFB45309)
                        )
                        if (!connected) {
                            Button(onClick = onOpenAccessibilitySettings, modifier = Modifier.fillMaxWidth()) {
                                Text("1. Enable Accessibility Permission")
                            }
                        }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween, modifier = Modifier.fillMaxWidth()) {
                            Text("Auto-click Submit without pausing", style = MaterialTheme.typography.bodyMedium)
                            Switch(checked = autoSubmit, onCheckedChange = { AgentState.autoSubmit.value = it })
                        }
                        Text("Applied this session: $applied | Queued: ${AgentState.jobs.size}", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }

            item {
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Add Job Link", fontWeight = FontWeight.SemiBold)
                        OutlinedTextField(
                            value = newJobUrl,
                            onValueChange = { newJobUrl = it },
                            placeholder = { Text("Paste Naukri / LinkedIn / Indeed URL") },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true
                        )
                        Button(
                            onClick = {
                                val u = newJobUrl.trim()
                                if (u.startsWith("https://") || u.startsWith("http://")) {
                                    AgentState.jobs.add(0, JobItem("Queued Job", "Frontend Role", "portal", u, "India"))
                                    newJobUrl = ""
                                }
                            },
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text("Add to Queue")
                        }
                    }
                }
            }

            itemsIndexed(AgentState.jobs) { idx, job ->
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(job.role, fontWeight = FontWeight.SemiBold)
                        Text("${job.company} · ${job.location} · ${job.status.value}", style = MaterialTheme.typography.bodySmall, color = Color(0xFF475569))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                enabled = connected,
                                onClick = {
                                    AgentState.activeIndex.value = idx
                                    AgentState.isRunning.value = true
                                    AgentState.log("Opening ${job.company} with Agent ON...")
                                    onOpenJobUrl(job.jobUrl)
                                },
                                modifier = Modifier.weight(1f)
                            ) {
                                Text(if (running && AgentState.activeIndex.value == idx) "Running..." else "Open & Auto-Apply")
                            }
                            if (running) {
                                OutlinedButton(onClick = { AgentState.isRunning.value = false }) {
                                    Text("Stop")
                                }
                            }
                        }
                    }
                }
            }

            if (AgentState.logs.isNotEmpty()) {
                item {
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text("Activity Log", fontWeight = FontWeight.SemiBold)
                            AgentState.logs.take(10).forEach { line ->
                                Text(line, style = MaterialTheme.typography.bodySmall, color = Color(0xFF334155))
                            }
                        }
                    }
                }
            }
        }
    }
}
