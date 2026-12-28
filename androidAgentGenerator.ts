import JSZip from 'jszip';

export interface AndroidAgentProfileInput {
  fullName?: string;
  email?: string;
  phone?: string;
  currentLocation?: string;
  preferredLocations?: string;
  totalExperienceYears?: number;
  currentCompany?: string;
  currentTitle?: string;
  currentCtc?: string;
  expectedCtc?: string;
  noticePeriodDays?: number;
  skillsText?: string;
  linkedinUrl?: string;
  githubUrl?: string;
  willingToRelocate?: boolean;
  requiresSponsorship?: boolean;
}

export interface AndroidAgentJobInput {
  company: string;
  role: string;
  platform: string;
  jobUrl: string;
  location?: string;
}

export interface AndroidAgentPayload {
  profile?: AndroidAgentProfileInput;
  jobs?: AndroidAgentJobInput[];
  appOrigin?: string;
}

function ktString(raw: unknown): string {
  const s = String(raw ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\$/g, '\\$')
    .replace(/\r?\n/g, '\\n')
    .slice(0, 600);
  return `"${s}"`;
}

function safeJobUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0') return null;
    return u.toString();
  } catch {
    return null;
  }
}

export async function buildAndroidAgentZip(payload: AndroidAgentPayload): Promise<Buffer> {
  const p = payload.profile || {};
  const validJobs = (payload.jobs || [])
    .map((j) => {
      const safeUrl = safeJobUrl(j.jobUrl || '');
      if (!safeUrl) return null;
      return {
        company: String(j.company || 'Employer').slice(0, 100),
        role: String(j.role || 'Frontend Developer').slice(0, 140),
        platform: String(j.platform || 'linkedin').slice(0, 30),
        jobUrl: safeUrl.slice(0, 500),
        location: String(j.location || 'India').slice(0, 100),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .slice(0, 30);

  const zip = new JSZip();
  const root = zip.folder('ApplyPilot-Android-Agent')!;

  root.file(
    'settings.gradle.kts',
    `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "ApplyPilotAgent"
include(":app")
`
  );

  root.file(
    'build.gradle.kts',
    `plugins {
    id("com.android.application") version "8.7.3" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.0.21" apply false
}
`
  );

  root.file(
    'gradle.properties',
    `org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8
android.useAndroidX=true
kotlin.code.style=official
android.nonTransitiveRClass=true
`
  );

  root.file(
    '.github/workflows/build-apk.yml',
    `name: Build Android APK

on:
  push:
    branches: [ main, master ]
  workflow_dispatch:

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Set up JDK 17
        uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: '17'

      - name: Accept Android SDK licenses & install SDK 35
        run: |
          SDK_ROOT="\${ANDROID_SDK_ROOT:-\${ANDROID_HOME:-/usr/local/lib/android/sdk}}"
          SDKMANAGER="\$SDK_ROOT/cmdline-tools/latest/bin/sdkmanager"
          if [ ! -x "\$SDKMANAGER" ]; then
            echo "sdkmanager not found at \$SDKMANAGER" >&2
            exit 1
          fi
          set +o pipefail
          yes | "\$SDKMANAGER" --licenses > /dev/null || true
          set -o pipefail
          "\$SDKMANAGER" "platform-tools" "platforms;android-35" "build-tools;35.0.0"
          echo "ANDROID_HOME=\$SDK_ROOT" >> "\$GITHUB_ENV"
          echo "ANDROID_SDK_ROOT=\$SDK_ROOT" >> "\$GITHUB_ENV"

      - name: Setup Gradle
        uses: gradle/actions/setup-gradle@v4
        with:
          gradle-version: '8.10.2'

      - name: Build Debug APK
        run: gradle assembleDebug --stacktrace

      - name: Upload ApplyPilot APK
        uses: actions/upload-artifact@v4
        with:
          name: ApplyPilot-Android-Agent-APK
          path: app/build/outputs/apk/debug/app-debug.apk
`
  );

  root.file(
    'app/build.gradle.kts',
    `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.applypilot.agent"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.applypilot.agent"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
}
`
  );

  root.file(
    'app/src/main/AndroidManifest.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <uses-permission android:name="android.permission.INTERNET" />

    <queries>
        <package android:name="naukriApp.appModules.login" />
        <package android:name="com.linkedin.android" />
        <package android:name="com.indeed.android.jobsearch" />
        <intent>
            <action android:name="android.intent.action.VIEW" />
            <data android:scheme="https" />
        </intent>
    </queries>

    <application
        android:allowBackup="false"
        android:label="@string/app_name"
        android:supportsRtl="true"
        android:theme="@android:style/Theme.Material.Light.NoActionBar">

        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:launchMode="singleTask">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>

        <service
            android:name=".ApplyAccessibilityService"
            android:exported="true"
            android:label="@string/accessibility_service_label"
            android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE">
            <intent-filter>
                <action android:name="android.accessibilityservice.AccessibilityService" />
            </intent-filter>
            <meta-data
                android:name="android.accessibilityservice"
                android:resource="@xml/accessibility_service_config" />
        </service>
    </application>
</manifest>
`
  );

  root.file(
    'app/src/main/res/values/strings.xml',
    `<resources>
    <string name="app_name">ApplyPilot Agent</string>
    <string name="accessibility_service_label">ApplyPilot Job Apply Assistant</string>
    <string name="accessibility_service_description">Fills your saved job application fields and advances Apply steps inside Naukri, LinkedIn, Indeed, and Chrome only when you turn the agent ON.</string>
</resources>
`
  );

  root.file(
    'app/src/main/res/xml/accessibility_service_config.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<accessibility-service xmlns:android="http://schemas.android.com/apk/res/android"
    android:accessibilityEventTypes="typeWindowStateChanged|typeWindowContentChanged"
    android:accessibilityFeedbackType="feedbackGeneric"
    android:accessibilityFlags="flagReportViewIds|flagRetrieveInteractiveWindows|flagIncludeNotImportantViews"
    android:canRetrieveWindowContent="true"
    android:description="@string/accessibility_service_description"
    android:notificationTimeout="350"
    android:packageNames="naukriApp.appModules.login,com.linkedin.android,com.indeed.android.jobsearch,com.android.chrome" />
`
  );

  const jobsKotlin = validJobs
    .map(
      (j) =>
        `        JobItem(${ktString(j.company)}, ${ktString(j.role)}, ${ktString(j.platform)}, ${ktString(j.jobUrl)}, ${ktString(j.location)})`
    )
    .join(',\n');

  root.file(
    'app/src/main/java/com/applypilot/agent/AgentState.kt',
    `package com.applypilot.agent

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
    val status: androidx.compose.runtime.MutableState<String> = mutableStateOf("Ready")
)

data class CandidateRules(
    val fullName: String = ${ktString(p.fullName || 'Candidate')},
    val email: String = ${ktString(p.email || '')},
    val phone: String = ${ktString(p.phone || '')},
    val currentLocation: String = ${ktString(p.currentLocation || 'Chennai, India')},
    val preferredLocations: String = ${ktString(p.preferredLocations || 'Chennai, Bengaluru, Kochi, Trivandrum')},
    val experienceYears: String = ${ktString(p.totalExperienceYears ?? 3)},
    val currentCompany: String = ${ktString(p.currentCompany || '')},
    val currentTitle: String = ${ktString(p.currentTitle || 'Frontend Engineer')},
    val currentCtc: String = ${ktString(p.currentCtc || '')},
    val expectedCtc: String = ${ktString(p.expectedCtc || '')},
    val noticePeriodDays: String = ${ktString(p.noticePeriodDays ?? 15)},
    val skills: String = ${ktString(p.skillsText || 'React.js, Next.js, TypeScript, JavaScript')},
    val linkedinUrl: String = ${ktString(p.linkedinUrl || '')},
    val githubUrl: String = ${ktString(p.githubUrl || '')},
    val willingToRelocate: Boolean = ${p.willingToRelocate === false ? 'false' : 'true'},
    val requiresSponsorship: Boolean = ${p.requiresSponsorship ? 'true' : 'false'}
)

object AgentState {
    val isServiceConnected = mutableStateOf(false)
    val isRunning = mutableStateOf(false)
    val autoSubmit = mutableStateOf(true)
    val rules = mutableStateOf(CandidateRules())
    val activeIndex = mutableStateOf(0)
    val appliedCount = mutableStateOf(0)
    val jobs = mutableStateListOf<JobItem>(
${jobsKotlin}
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
`
  );

  root.file(
    'app/src/main/java/com/applypilot/agent/ApplyAccessibilityService.kt',
    `package com.applypilot.agent

import android.accessibilityservice.AccessibilityService
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

class ApplyAccessibilityService : AccessibilityService() {

    private var lastActionAt = 0L

    override fun onServiceConnected() {
        super.onServiceConnected()
        AgentState.isServiceConnected.value = true
        AgentState.log("Accessibility Agent connected (scoped to Naukri, LinkedIn, Indeed & Chrome).")
    }

    override fun onDestroy() {
        AgentState.isServiceConnected.value = false
        AgentState.isRunning.value = false
        super.onDestroy()
    }

    override fun onInterrupt() {
        AgentState.log("Agent interrupted by Android.")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (!AgentState.isRunning.value) return
        val now = System.currentTimeMillis()
        if (now - lastActionAt < 900L) return

        val root = rootInActiveWindow ?: return

        // Safety: Never automate password, OTP, or CAPTCHA screens.
        if (containsSensitivePrompt(root)) {
            AgentState.log("Paused on login / OTP / CAPTCHA screen — complete manually, then resume.")
            AgentState.isRunning.value = false
            return
        }

        // 1. Stop gracefully if portal confirms submission.
        if (hasAnyText(root, listOf("application sent", "applied successfully", "successfully applied", "application submitted"))) {
            val idx = AgentState.activeIndex.value
            if (idx in AgentState.jobs.indices) {
                AgentState.jobs[idx].status.value = "Applied"
                AgentState.appliedCount.value += 1
                AgentState.log("Confirmed Applied: " + AgentState.jobs[idx].company)
            }
            lastActionAt = now
            return
        }

        // 2. Skip already-applied roles cleanly.
        if (hasExactText(root, listOf("already applied", "applied"))) {
            val idx = AgentState.activeIndex.value
            if (idx in AgentState.jobs.indices && AgentState.jobs[idx].status.value == "Ready") {
                AgentState.jobs[idx].status.value = "Already Applied"
                AgentState.log("Skipped already-applied role: " + AgentState.jobs[idx].company)
            }
            lastActionAt = now
            return
        }

        // 3. Auto-fill empty EditText fields from saved CandidateRules.
        val filled = fillEmptyInputs(root)
        if (filled > 0) {
            AgentState.log("Auto-filled $filled field(s).")
            lastActionAt = now
            return
        }

        // 4. Advance multi-step buttons in order: Submit (only if autoSubmit ON) -> Review -> Next/Continue -> Apply.
        if (AgentState.autoSubmit.value) {
            if (clickButtonMatching(root, listOf("submit application", "submit your application", "save and apply", "submit"))) {
                val idx = AgentState.activeIndex.value
                if (idx in AgentState.jobs.indices) {
                    AgentState.jobs[idx].status.value = "Submitted"
                    AgentState.appliedCount.value += 1
                    AgentState.log("Clicked Submit for " + AgentState.jobs[idx].company)
                }
                lastActionAt = now
                return
            }
        }

        val stepLabels = listOf(
            "review your application",
            "review",
            "save and continue",
            "continue",
            "next",
            "easy apply",
            "apply now",
            "apply"
        )
        if (clickButtonMatching(root, stepLabels)) {
            AgentState.log("Clicked Apply / Next step automatically.")
            lastActionAt = now
        }
    }

    private fun containsSensitivePrompt(node: AccessibilityNodeInfo): Boolean {
        if (node.isPassword) return true
        val t = (node.text?.toString() ?: "").lowercase()
        if (t.contains("enter otp") || t.contains("verification code") || t.contains("verify you are human") || t.contains("captcha")) {
            return true
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            if (containsSensitivePrompt(child)) return true
        }
        return false
    }

    private fun fillEmptyInputs(node: AccessibilityNodeInfo): Int {
        var count = 0
        if (node.className?.toString() == "android.widget.EditText" && node.isEditable) {
            val existing = node.text?.toString()?.trim().orEmpty()
            if (existing.isEmpty()) {
                val hint = listOfNotNull(
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) node.hintText?.toString() else null,
                    node.contentDescription?.toString(),
                    node.viewIdResourceName
                ).joinToString(" ")
                val ans = AgentState.answerForHint(hint)
                if (ans.isNotBlank()) {
                    val args = Bundle()
                    args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, ans)
                    if (node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
                        count++
                    }
                }
            }
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            count += fillEmptyInputs(child)
        }
        return count
    }

    private fun clickButtonMatching(node: AccessibilityNodeInfo, labels: List<String>): Boolean {
        for (target in labels) {
            val matched = findClickableByLabel(node, target)
            if (matched != null && matched.isEnabled) {
                return matched.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            }
        }
        return false
    }

    private fun findClickableByLabel(node: AccessibilityNodeInfo, targetLower: String): AccessibilityNodeInfo? {
        val text = (node.text?.toString() ?: "").trim().lowercase()
        val desc = (node.contentDescription?.toString() ?: "").trim().lowercase()
        if ((text == targetLower || desc == targetLower || (targetLower.length > 5 && text.contains(targetLower))) && node.isClickable) {
            return node
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            val hit = findClickableByLabel(child, targetLower)
            if (hit != null) return hit
        }
        return null
    }

    private fun hasAnyText(node: AccessibilityNodeInfo, phrases: List<String>): Boolean {
        val t = (node.text?.toString() ?: "").lowercase()
        if (phrases.any { t.contains(it) }) return true
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            if (hasAnyText(child, phrases)) return true
        }
        return false
    }

    private fun hasExactText(node: AccessibilityNodeInfo, phrases: List<String>): Boolean {
        val t = (node.text?.toString() ?: "").trim().lowercase()
        if (phrases.any { t == it }) return true
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            if (hasExactText(child, phrases)) return true
        }
        return false
    }
}
`
  );

  root.file(
    'app/src/main/java/com/applypilot/agent/MainActivity.kt',
    `package com.applypilot.agent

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
                        Text("Applied this session: $applied | Queued: \${AgentState.jobs.size}", style = MaterialTheme.typography.bodySmall)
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
                        Text("\${job.company} · \${job.location} · \${job.status.value}", style = MaterialTheme.typography.bodySmall, color = Color(0xFF475569))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                enabled = connected,
                                onClick = {
                                    AgentState.activeIndex.value = idx
                                    AgentState.isRunning.value = true
                                    AgentState.log("Opening \${job.company} with Agent ON...")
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
`
  );

  root.file(
    'README.md',
    `# ApplyPilot Android Agent (Native Kotlin + Accessibility Service)

This is a real, complete Android Studio project pre-loaded with your ApplyPilot profile and queued South India jobs. It runs **100% on your Android phone** without needing a PC running every day.

## Easiest Way to Get the \`.apk\` (No Android Studio Required)

1. Unzip this folder.
2. Create a free GitHub repository (can be **Private**) and upload the contents of \`ApplyPilot-Android-Agent/\` (make sure \`.github/workflows/build-apk.yml\` is included).
3. Open the **Actions** tab on GitHub -> **Build Android APK** -> wait ~3 minutes.
4. Tap **Artifacts -> ApplyPilot-Android-Agent-APK** to download \`app-debug.apk\` straight onto your Android phone and install it.

*(Or open the folder directly in Android Studio on Windows/Mac/Linux and press **Build -> Build APK(s)**.)*

## How to Use on Your Android Phone

1. Open **ApplyPilot Agent** on your phone.
2. Tap **Enable Accessibility Permission** -> turn ON **ApplyPilot Job Apply Assistant**.
   *(On Android 13/14/15 sideloaded APKs, if it says "Restricted setting", open App Info -> ⋮ -> Allow restricted settings first.)*
3. Keep **Auto-click Submit without pausing** ON if you want automatic submission.
4. Tap **Open & Auto-Apply** on any job — it opens Naukri, LinkedIn, Indeed, or Chrome, auto-fills empty fields from your resume rules, and taps Apply / Next / Submit.

## Safety & Honest Limits

- Scoped strictly to **Naukri**, **LinkedIn**, **Indeed**, and **Chrome** (does NOT read other apps).
- Automatically **pauses** on password, OTP, or CAPTCHA screens — complete those once yourself, then resume.
- Android may occasionally change button labels inside Naukri/LinkedIn updates; you can adjust matching words inside \`ApplyAccessibilityService.kt\`.
`
  );

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
