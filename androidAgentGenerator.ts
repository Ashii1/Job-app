import fs from 'node:fs';
import path from 'node:path';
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
  resumeText?: string;
  linkedinUrl?: string;
  githubUrl?: string;
  willingToRelocate?: boolean;
  requiresSponsorship?: boolean;
}

export interface AndroidAgentJobInput {
  id?: string;
  company: string;
  role: string;
  platform: string;
  jobUrl: string;
  location?: string;
  status?: string;
}

export interface AndroidAgentPayload {
  profile?: AndroidAgentProfileInput;
  jobs?: AndroidAgentJobInput[];
  appOrigin?: string;
  aiServerUrl?: string;
  syncToken?: string;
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

const ANDROID_PROJECT_FILES = [
  'settings.gradle.kts',
  'build.gradle.kts',
  'gradle.properties',
  'app/build.gradle.kts',
  'app/src/main/AndroidManifest.xml',
  'app/src/main/res/values/strings.xml',
  'app/src/main/res/xml/accessibility_service_config.xml',
  'app/src/main/java/com/applypilot/agent/AgentState.kt',
  'app/src/main/java/com/applypilot/agent/AppLauncher.kt',
  'app/src/main/java/com/applypilot/agent/JobSearchClient.kt',
  'app/src/main/java/com/applypilot/agent/PageAnalyzer.kt',
  'app/src/main/java/com/applypilot/agent/QuestionBrain.kt',
  'app/src/main/java/com/applypilot/agent/AiDecisionClient.kt',
  'app/src/main/java/com/applypilot/agent/SyncClient.kt',
  'app/src/main/java/com/applypilot/agent/ApplyAccessibilityService.kt',
  'app/src/main/java/com/applypilot/agent/MainActivity.kt',
  'README.md',
];

function patchCandidateDefaults(
  agentStateKt: string,
  p: AndroidAgentProfileInput,
  aiServerUrl?: string,
  syncToken?: string
): string {
  const full = (p.fullName || 'Candidate').trim();
  const parts = full.split(/\s+/).filter(Boolean);
  const firstName = parts[0] || 'Candidate';
  const lastName = parts.length > 1 ? parts.slice(1).join(' ') : '';
  const rawDigits = String(p.phone || '').replace(/[^0-9]/g, '');
  const cleanPhone = rawDigits.length > 10 && rawDigits.startsWith('91') ? rawDigits.slice(2) : rawDigits;
  const cleanAiUrl =
    aiServerUrl && /^https:\/\//i.test(aiServerUrl.trim()) ? aiServerUrl.trim().replace(/\/+$/, '') : '';
  const cleanSyncToken =
    syncToken && /^[A-Za-z0-9_-]{24,128}$/.test(syncToken.trim()) ? syncToken.trim() : '';

  const replacements: Array<[RegExp, string]> = [
    [/val firstName: String = "[^"]*"/, `val firstName: String = ${ktString(firstName)}`],
    [/val lastName: String = "[^"]*"/, `val lastName: String = ${ktString(lastName)}`],
    [/val fullName: String = "[^"]*"/, `val fullName: String = ${ktString(full)}`],
    [/val email: String = "[^"]*"/, `val email: String = ${ktString(p.email || '')}`],
    [/val country: String = "[^"]*"/, `val country: String = ${ktString('India')}`],
    [/val phone: String = "[^"]*"/, `val phone: String = ${ktString(cleanPhone || p.phone || '')}`],
    [/val currentLocation: String = "[^"]*"/, `val currentLocation: String = ${ktString(p.currentLocation || 'Chennai, India')}`],
    [/val preferredLocations: String = "[^"]*"/, `val preferredLocations: String = ${ktString(p.preferredLocations || 'Chennai, Bengaluru, Coimbatore, Kochi, Trivandrum')}`],
    [/val experienceYears: String = "[^"]*"/, `val experienceYears: String = ${ktString(p.totalExperienceYears ?? 3)}`],
    [/val currentCompany: String = "[^"]*"/, `val currentCompany: String = ${ktString(p.currentCompany || '')}`],
    [/val currentTitle: String = "[^"]*"/, `val currentTitle: String = ${ktString(p.currentTitle || 'Frontend Engineer')}`],
    [/val currentCtc: String = "[^"]*"/, `val currentCtc: String = ${ktString(p.currentCtc || '')}`],
    [/val expectedCtc: String = "[^"]*"/, `val expectedCtc: String = ${ktString(p.expectedCtc || '')}`],
    [/val noticePeriodDays: String = "[^"]*"/, `val noticePeriodDays: String = ${ktString(p.noticePeriodDays ?? 30)}`],
    [/val skills: String = "[^"]*"/, `val skills: String = ${ktString(p.skillsText || 'React.js, Next.js, TypeScript, JavaScript')}`],
    [/val linkedinUrl: String = "[^"]*"/, `val linkedinUrl: String = ${ktString(p.linkedinUrl || '')}`],
    [/val githubUrl: String = "[^"]*"/, `val githubUrl: String = ${ktString(p.githubUrl || '')}`],
    [/val aiServerUrl: String = "[^"]*"/, `val aiServerUrl: String = ${ktString(cleanAiUrl)}`],
    [/val syncToken: String = "[^"]*"/, `val syncToken: String = ${ktString(cleanSyncToken)}`],
    [/val willingToRelocate: Boolean = (?:true|false)/, `val willingToRelocate: Boolean = ${p.willingToRelocate === false ? 'false' : 'true'}`],
    [/val requiresSponsorship: Boolean = (?:true|false)/, `val requiresSponsorship: Boolean = ${p.requiresSponsorship ? 'true' : 'false'}`],
  ];

  let out = agentStateKt;
  for (const [pattern, replacement] of replacements) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function injectInitialJobs(
  agentStateKt: string,
  validJobs: Array<{ id?: string; company: string; role: string; platform: string; jobUrl: string; location: string; status?: string }>
): string {
  if (validJobs.length === 0) return agentStateKt;
  const seedLines = validJobs
    .map((j, idx) => {
      const st = j.status === 'applied' || j.status === 'already_applied' ? 'JobStatus.APPLIED' : 'JobStatus.APPROVED';
      return `                JobItem(${ktString(j.id || `seed_${idx}`)}, ${ktString(j.company)}, ${ktString(j.role)}, ${ktString(j.platform)}, ${ktString(j.jobUrl)}, ${ktString(j.location)}, "ApplyPilot Sync", mutableStateOf(${st}))`;
    })
    .join(',\n');

  return agentStateKt.replace(
    'loadJobs(p)',
    `loadJobs(p)\n        if (jobs.isEmpty()) {\n            jobs.addAll(listOf(\n${seedLines}\n            ))\n            persistJobs()\n        }`
  );
}

export async function buildAndroidAgentZip(payload: AndroidAgentPayload): Promise<Buffer> {
  const p = payload.profile || {};
  const validJobs = (payload.jobs || [])
    .map((j) => {
      const safeUrl = safeJobUrl(j.jobUrl || '');
      if (!safeUrl) return null;
      return {
        id: j.id ? String(j.id).slice(0, 100) : undefined,
        company: String(j.company || 'Employer').slice(0, 100),
        role: String(j.role || 'Frontend Developer').slice(0, 140),
        platform: String(j.platform || 'linkedin').slice(0, 30),
        jobUrl: safeUrl.slice(0, 500),
        location: String(j.location || 'India').slice(0, 100),
        status: j.status ? String(j.status).slice(0, 40) : 'approved',
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .slice(0, 40);

  const sourceDir = path.resolve(process.cwd(), 'android-agent');
  const zip = new JSZip();
  const root = zip.folder('ApplyPilot-Android-Agent')!;

  for (const relPath of ANDROID_PROJECT_FILES) {
    const absPath = path.join(sourceDir, relPath);
    let content = fs.readFileSync(absPath, 'utf8');
    if (relPath.endsWith('AgentState.kt')) {
      content = patchCandidateDefaults(content, p, payload.aiServerUrl, payload.syncToken);
      content = injectInitialJobs(content, validJobs);
    }
    root.file(relPath, content);
  }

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

      - name: Restore persistent signing keystore
        uses: actions/cache@v4
        with:
          path: ~/.android/debug.keystore
          key: applypilot-debug-keystore-v1

      - name: Restore keystore from secret (if configured)
        env:
          ANDROID_KEYSTORE_BASE64: \${{ secrets.ANDROID_KEYSTORE_BASE64 }}
        run: |
          if [ -n "\$ANDROID_KEYSTORE_BASE64" ]; then
            mkdir -p "\$HOME/.android"
            echo "\$ANDROID_KEYSTORE_BASE64" | base64 --decode > "\$HOME/.android/debug.keystore"
            echo "Restored signing keystore from repository secret."
          elif [ -f "\$HOME/.android/debug.keystore" ]; then
            echo "Reusing cached signing keystore for in-place APK updates."
          else
            echo "Creating initial persistent debug signing keystore."
          fi

      - name: Build Debug APK
        run: |
          VERSION_CODE=\$((100 + \${GITHUB_RUN_NUMBER:-1}))
          echo "Building APK with versionCode=\$VERSION_CODE"
          gradle assembleDebug -PversionCode="\$VERSION_CODE" --stacktrace

      - name: Upload ApplyPilot APK
        uses: actions/upload-artifact@v4
        with:
          name: ApplyPilot-Android-Agent-APK
          path: app/build/outputs/apk/debug/app-debug.apk
`
  );

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
