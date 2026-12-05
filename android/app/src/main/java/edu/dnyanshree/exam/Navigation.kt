package edu.dnyanshree.exam

import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.ui.NavDisplay
import edu.dnyanshree.exam.data.network.ExamNetworkService
import edu.dnyanshree.exam.ui.auth.AuthScreen
import edu.dnyanshree.exam.ui.main.MainScreen
import edu.dnyanshree.exam.ui.exam.ExamScreen
import edu.dnyanshree.exam.ui.common.AppVersionInfo
import edu.dnyanshree.exam.ui.common.ForceUpdateDialog

@Composable
fun MainNavigation() {
    val context = androidx.compose.ui.platform.LocalContext.current
    var isAuthenticated by remember {
        val auth = com.google.firebase.auth.FirebaseAuth.getInstance()
        val currentUser = auth.currentUser
        if (currentUser != null) {
            val prefs = context.getSharedPreferences("auth_prefs", android.content.Context.MODE_PRIVATE)
            val lastLoginTime = prefs.getLong("last_login_time", 0L)
            // Session expires after 3 days (3 * 24 * 60 * 60 * 1000 ms)
            val maxSessionDuration = 3L * 24L * 60L * 60L * 1000L
            val now = System.currentTimeMillis()
            if (lastLoginTime == 0L || (now - lastLoginTime) > maxSessionDuration) {
                try {
                    auth.signOut()
                    prefs.edit().remove("last_login_time").apply()
                } catch (_: Exception) {}
                mutableStateOf(false)
            } else {
                // Refresh activity timestamp on launch
                prefs.edit().putLong("last_login_time", now).apply()
                mutableStateOf(true)
            }
        } else {
            mutableStateOf(false)
        }
    }

    // App Update Monitoring
    var updateInfo by remember { mutableStateOf<AppVersionInfo?>(null) }
    var dismissedOptionalUpdate by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        try {
            val networkService = ExamNetworkService()
            val response = networkService.makeApiRequest("/admin/app-version", "GET")
            val minVersion = response.optInt("minRequiredVersionCode", 1)
            val latestVersion = response.optInt("latestVersionCode", 1)
            val latestName = response.optString("latestVersionName", "1.0")
            val url = response.optString("apkDownloadUrl", "")
            val notes = response.optString("releaseNotes", "")
            val isForce = response.optBoolean("forceUpdate", false)

            val currentVersionCode = BuildConfig.VERSION_CODE
            val isMandatoryLock = isForce && (currentVersionCode < minVersion)
            val isOptionalUpdate = !isForce && (currentVersionCode < latestVersion)

            if (isMandatoryLock || isOptionalUpdate) {
                updateInfo = AppVersionInfo(
                    minRequiredVersionCode = minVersion,
                    latestVersionCode = latestVersion,
                    latestVersionName = latestName,
                    apkDownloadUrl = url,
                    releaseNotes = notes,
                    forceUpdate = isMandatoryLock
                )
            } else {
                updateInfo = null
            }
        } catch (e: Exception) {
            android.util.Log.w("MainNavigation", "Could not fetch app version: ${e.message}")
        }
    }

    // Render Update Dialog if applicable
    updateInfo?.let { info ->
        if (info.forceUpdate || !dismissedOptionalUpdate) {
            ForceUpdateDialog(
                versionInfo = info,
                onDismissOptional = {
                    dismissedOptionalUpdate = true
                }
            )
        }
    }

    // If mandatory force update is active, lock the underlying app completely
    val isAppLocked = updateInfo?.forceUpdate == true
    if (isAppLocked) {
        return
    }

    if (!isAuthenticated) {
        AuthScreen(onAuthSuccess = { isAuthenticated = true })
    } else {
        val backStack = rememberNavBackStack(Main)
        NavDisplay(
            backStack = backStack,
            onBack = { backStack.removeLastOrNull() },
            entryProvider = entryProvider {
                entry<Main> {
                    MainScreen(
                        onStartExam = { paperId ->
                            backStack.add(Exam(paperId))
                        },
                        onLogout = {
                            try {
                                com.google.firebase.auth.FirebaseAuth.getInstance().signOut()
                            } catch (e: Exception) {}
                            isAuthenticated = false
                        },
                        modifier = Modifier
                            .safeDrawingPadding()
                            .padding(16.dp)
                    )
                }
                entry<Exam> { examKey ->
                    ExamScreen(
                        paperId = examKey.paperId,
                        onExamFinished = {
                            // Back to main list after normal exam completion
                            backStack.removeLastOrNull()
                        },
                        onViolationSignOut = {
                            // Violation: sign out and go to login screen
                            try {
                                com.google.firebase.auth.FirebaseAuth.getInstance().signOut()
                            } catch (e: Exception) {}
                            isAuthenticated = false
                        },
                        modifier = Modifier
                            .safeDrawingPadding()
                            .padding(16.dp)
                    )
                }
            }
        )
    }
}
