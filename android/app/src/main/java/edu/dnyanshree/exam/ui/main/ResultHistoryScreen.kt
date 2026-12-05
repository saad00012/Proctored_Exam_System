package edu.dnyanshree.exam.ui.main

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.firebase.auth.FirebaseAuth
import edu.dnyanshree.exam.data.network.ExamNetworkService
import kotlinx.coroutines.tasks.await
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.foundation.shape.RoundedCornerShape
import java.time.OffsetDateTime
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

data class ResultItem(
    val attemptId: String,
    val title: String,
    val subject: String,
    val department: String,
    val semester: String,
    val score: Double?,
    val totalMarks: Double?,
    val totalQuestions: Long?,
    val passingPercentage: Double,
    val submittedAt: String,
    val warnings: Long,
    val elapsedTime: Long
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ResultHistoryScreen(onBack: () -> Unit) {
    val auth = remember { FirebaseAuth.getInstance() }
    val currentUser = auth.currentUser
    val studentId = currentUser?.uid ?: ""
    val networkService = remember { ExamNetworkService() }

    var results by remember { mutableStateOf<List<ResultItem>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }

    LaunchedEffect(studentId) {
        if (studentId.isEmpty() || currentUser == null) {
            loading = false
            return@LaunchedEffect
        }
        try {
            val token = currentUser.getIdToken(false).await()?.token ?: ""
            if (token.isNotEmpty()) {
                val resp = networkService.makeApiRequest("/student/results", "GET", "", token)
                val arr = resp.optJSONArray("results")
                val fetchedResults = mutableListOf<ResultItem>()
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val obj = arr.optJSONObject(i) ?: continue
                        val paperId = obj.optString("paperId", "")
                        val submittedAt = obj.optString("submittedAt", "")
                        val score = if (obj.has("score") && !obj.isNull("score")) obj.optDouble("score") else null
                        val totalMarks = if (obj.has("totalMarks") && !obj.isNull("totalMarks")) obj.optDouble("totalMarks") else null
                        val totalQuestions = if (obj.has("totalQuestions") && !obj.isNull("totalQuestions")) obj.optLong("totalQuestions") else null
                        val passingPercentage = obj.optDouble("passingPercentage", 40.0)
                        val warnings = obj.optLong("warnings", 0L)
                        val elapsedTime = obj.optLong("elapsedTime", 0L)

                        fetchedResults.add(
                            ResultItem(
                                attemptId = "${studentId}_${paperId}_$i",
                                title = obj.optString("paperTitle", "Unknown Paper"),
                                subject = obj.optString("subject", "Unknown Subject"),
                                department = obj.optString("department", ""),
                                semester = obj.optString("semester", ""),
                                score = score,
                                totalMarks = totalMarks ?: totalQuestions?.toDouble(),
                                totalQuestions = totalQuestions,
                                passingPercentage = passingPercentage,
                                submittedAt = submittedAt,
                                warnings = warnings,
                                elapsedTime = elapsedTime
                            )
                        )
                    }
                }
                results = fetchedResults.sortedByDescending { it.submittedAt }
            }
        } catch (e: Exception) {
            e.printStackTrace()
        } finally {
            loading = false
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("My Results", fontWeight = FontWeight.Bold, fontSize = 18.sp) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface
                )
            )
        }
    ) { innerPadding ->
        Box(
            modifier = Modifier
                .padding(innerPadding)
                .fillMaxSize()
        ) {
            if (loading) {
                CircularProgressIndicator(modifier = Modifier.align(Alignment.Center))
            } else if (results.isEmpty()) {
                Text(
                    text = "No completed exams yet.",
                    modifier = Modifier.align(Alignment.Center),
                    fontSize = 16.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            } else {
                LazyColumn(
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.fillMaxSize()
                ) {
                    items(results) { result ->
                        ResultCard(result)
                    }
                }
            }
        }
    }
}

@Composable
private fun ResultCard(result: ResultItem) {
    Card(
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(
                text = "${result.title} - ${result.subject}",
                fontWeight = FontWeight.Bold,
                fontSize = 16.sp,
                color = MaterialTheme.colorScheme.onSurface
            )
            Spacer(modifier = Modifier.height(4.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (result.department.isNotBlank()) {
                    SuggestionChip(
                        onClick = {},
                        label = { Text(result.department, fontSize = 11.sp) }
                    )
                }
                if (result.semester.isNotBlank()) {
                    SuggestionChip(
                        onClick = {},
                        label = { Text(result.semester, fontSize = 11.sp) }
                    )
                }
            }
            Spacer(modifier = Modifier.height(8.dp))
            
            val totalPossible = result.totalMarks ?: result.totalQuestions?.toDouble()
            val percentage = if (result.score != null && totalPossible != null && totalPossible > 0.0) {
                (result.score / totalPossible) * 100.0
            } else {
                null
            }

            fun formatNum(n: Double): String {
                return if (n % 1.0 == 0.0) n.toInt().toString() else String.format(Locale.US, "%.1f", n)
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier.fillMaxWidth()
            ) {
                if (result.score != null) {
                    Text(
                        text = "Score: ${formatNum(result.score)}${if (totalPossible != null) " / ${formatNum(totalPossible)}" else ""} Marks",
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 14.sp
                    )
                } else {
                    Text(
                        text = "Score not available",
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }

                if (percentage != null) {
                    val isPass = percentage >= result.passingPercentage
                    val badgeColor = if (isPass) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.errorContainer
                    val badgeTextColor = if (isPass) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error
                    
                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        color = badgeColor,
                        modifier = Modifier.padding(start = 8.dp)
                    ) {
                        Text(
                            text = if (isPass) "PASSED" else "FAILED",
                            color = badgeTextColor,
                            fontWeight = FontWeight.Bold,
                            fontSize = 12.sp,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                        )
                    }
                }
            }

            if (percentage != null) {
                Spacer(modifier = Modifier.height(8.dp))
                val isPass = percentage >= result.passingPercentage
                val progressColor = if (isPass) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error
                LinearProgressIndicator(
                    progress = { (percentage / 100.0).toFloat().coerceIn(0f, 1f) },
                    color = progressColor,
                    trackColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.1f),
                    modifier = Modifier.fillMaxWidth().height(6.dp),
                )
                Text(
                    text = "${String.format(Locale.US, "%.1f", percentage)}% (Passing: ${formatNum(result.passingPercentage)}%)",
                    fontSize = 11.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 4.dp)
                )
            }

            Spacer(modifier = Modifier.height(8.dp))

            // Formatted date
            val formattedDate = remember(result.submittedAt) {
                try {
                    val outFmt = DateTimeFormatter.ofPattern("dd MMM yyyy, HH:mm", Locale.ENGLISH)
                    if (result.submittedAt.contains("T")) {
                        try {
                            OffsetDateTime.parse(result.submittedAt).format(outFmt)
                        } catch (e: Exception) {
                            ZonedDateTime.parse(result.submittedAt).format(outFmt)
                        }
                    } else {
                        result.submittedAt
                    }
                } catch (e: Exception) {
                    result.submittedAt
                }
            }

            Text(
                text = "Submitted: $formattedDate",
                fontSize = 12.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )

            if (result.warnings > 0) {
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = "Warnings: ${result.warnings}",
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.error,
                    fontWeight = FontWeight.Medium
                )
            }
        }
    }
}
