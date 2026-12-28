package dev.kepler.android

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.filled.CallEnd
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.delay
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * The call screen, shown over the lock screen with the screen turned on:
 * ringing (Accept / Decline) or in call (caller, question, option chips,
 * what the assistant says and what was heard, hang-up). The call itself lives in
 * KeplerCall, so a recreated screen picks it up where it is.
 */
class CallActivity : ComponentActivity() {

    companion object {
        private const val TAG = "CallActivity"
        private const val EXTRA_CALL = "dev.kepler.android.CALL"
        private const val EXTRA_ACCEPT = "dev.kepler.android.CALL_ACCEPT"

        fun intent(ctx: Context, info: CallInfo, accept: Boolean): Intent =
            Intent(ctx, CallActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(EXTRA_CALL, info.toJson())
                .putExtra(EXTRA_ACCEPT, accept)
    }

    private var info by mutableStateOf<CallInfo?>(null)
    private var pendingAccept = false
    private lateinit var micPermLauncher: androidx.activity.result.ActivityResultLauncher<String>

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        micPermLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            val call = info ?: return@registerForActivityResult
            if (granted) {
                KeplerCall.accept(this, call)
            } else {
                Log.w(TAG, "microphone permission denied — the call can't listen, declining")
                KeplerCall.decline(this, call)
            }
        }

        handleIntent(intent)

        setContent {
            KeplerTheme {
                val call = info
                if (call != null) {
                    CallScreen(
                        info = call,
                        onAccept = { acceptCall() },
                        onDecline = { KeplerCall.decline(this, call) },
                        onHangUp = { KeplerCall.hangUp() },
                        onClose = { finish() },
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent) {
        val raw = requireNotNull(intent.getStringExtra(EXTRA_CALL)) { "CallActivity started without a call" }
        info = CallInfo.fromJson(raw)
        if (intent.getBooleanExtra(EXTRA_ACCEPT, false)) {
            intent.removeExtra(EXTRA_ACCEPT)
            pendingAccept = true
        }
    }

    // Accepting starts the call's microphone service — only from the foreground.
    override fun onResume() {
        super.onResume()
        if (pendingAccept) {
            pendingAccept = false
            acceptCall()
        }
    }

    private fun acceptCall() {
        val call = info ?: return
        val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (granted) KeplerCall.accept(this, call) else micPermLauncher.launch(Manifest.permission.RECORD_AUDIO)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CallScreen(
    info: CallInfo,
    onAccept: () -> Unit,
    onDecline: () -> Unit,
    onHangUp: () -> Unit,
    onClose: () -> Unit,
) {
    val state by KeplerCall.state.collectAsState()
    val mine = state?.takeIf { it.info.card.id == info.card.id }
    // Not yet ringing here (an Accept on its way) counts as ringing; gone after it rang = over.
    var wasShown by remember { mutableStateOf(false) }
    if (mine != null) wasShown = true
    val phase = mine?.phase ?: if (wasShown) CallPhase.Ended else CallPhase.Ringing
    LaunchedEffect(phase) {
        if (phase == CallPhase.Ended) {
            delay(ENDED_CLOSE_DELAY_MS)
            onClose()
        }
    }

    val assistantPhase by KeplerSession.phase.collectAsState()
    val subtitles by KeplerSession.subtitles.collectAsState()
    val transcript by KeplerSession.transcript.collectAsState()
    val commands by DeckStore.commands.collectAsState()
    val since = transcript.drop(mine?.transcriptFrom ?: transcript.size)
    val saidLine = subtitles.lastOrNull()?.text ?: since.lastOrNull { !it.fromOwner }?.let { readable(it.text) }
    val heardLine = since.lastOrNull { it.fromOwner }?.text
    val answer = commands[DeckStore.commandKey("answer", info.card.id)]

    Column(
        Modifier
            .fillMaxSize()
            .background(JColors.Bg)
            .systemBarsPadding()
            .padding(horizontal = 24.dp, vertical = 16.dp),
    ) {
        MonoLabel(
            stringResource(
                when (phase) {
                    CallPhase.Ringing -> R.string.call_incoming
                    CallPhase.Ended -> R.string.call_ended
                    else -> R.string.call_label
                },
            ),
            color = if (phase == CallPhase.Ended) JColors.Mute else JColors.Ice, size = 10.sp, spacing = 0.3f,
        )
        Text(
            stringResource(R.string.app_name),
            color = JColors.Ink, fontSize = 26.sp, fontWeight = FontWeight.Light,
            modifier = Modifier.padding(top = 14.dp),
        )
        info.card.target?.let {
            Text(it, color = JColors.Said, fontSize = 16.sp, modifier = Modifier.padding(top = 2.dp))
        }

        Column(
            Modifier
                .weight(1f)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(top = 22.dp),
        ) {
            Text(info.card.question, color = JColors.Ink, fontSize = 17.sp, lineHeight = 24.sp)

            if (phase != CallPhase.Ringing && info.card.options.isNotEmpty()) {
                FlowRow(
                    Modifier.padding(top = 16.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val sending = answer?.status == DeckCommandStatus.Pending
                    info.card.options.forEachIndexed { i, option ->
                        OptionChip(i + 1, option, enabled = !sending && answer?.status != DeckCommandStatus.Done) {
                            DeckStore.sendCommand(
                                "answer",
                                buildJsonObject {
                                    put("cardId", info.card.id)
                                    put("text", option)
                                },
                            )
                        }
                    }
                }
                when (answer?.status) {
                    DeckCommandStatus.Pending -> CallLine(stringResource(R.string.call_sending), JColors.Mute)
                    DeckCommandStatus.Done -> CallLine(stringResource(R.string.call_answered, answer.text.orEmpty()), JColors.Green)
                    DeckCommandStatus.Failed -> CallLine(stringResource(R.string.call_not_answered, answer.error.orEmpty()), JColors.Red)
                    null -> Unit
                }
            }

            if (phase != CallPhase.Ringing) {
                Spacer(Modifier.height(22.dp))
                if (saidLine != null) LiveLine(stringResource(R.string.app_name), saidLine, JColors.Ink, assistant = true)
                if (heardLine != null) LiveLine(stringResource(R.string.you), heardLine, JColors.Said, assistant = false)
            }
        }

        MonoLabel(
            when (phase) {
                CallPhase.Ringing -> stringResource(R.string.call_urgent, info.caller)
                CallPhase.Connecting -> stringResource(R.string.call_connecting)
                CallPhase.Listening -> stringResource(R.string.call_listening)
                CallPhase.Assistant -> stringResource(if (assistantPhase == Phase.Speaking) R.string.call_speaking else R.string.call_thinking)
                CallPhase.Ended -> mine?.endReason ?: stringResource(R.string.call_ended_short)
            },
            color = if (phase == CallPhase.Listening) JColors.Amber else JColors.Mute,
            size = 9.5.sp, spacing = 0.16f, align = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().padding(vertical = 14.dp),
        )

        Row(
            Modifier.fillMaxWidth().padding(bottom = 12.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
        ) {
            when (phase) {
                CallPhase.Ringing -> {
                    RoundCallButton(Icons.Filled.CallEnd, stringResource(R.string.call_decline), JColors.Red, onDecline)
                    RoundCallButton(Icons.Filled.Call, stringResource(R.string.call_accept), JColors.Green, onAccept)
                }
                CallPhase.Ended -> Spacer(Modifier.height(72.dp))
                else -> RoundCallButton(Icons.Filled.CallEnd, stringResource(R.string.call_hang_up), JColors.Red, onHangUp)
            }
        }
    }
}

private const val ENDED_CLOSE_DELAY_MS = 1_500L

@Composable
private fun OptionChip(n: Int, text: String, enabled: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(50)
    Row(
        Modifier
            .clip(shape)
            .background(JColors.Ice.copy(alpha = 0.06f))
            .border(0.5.dp, JColors.Ice.copy(alpha = if (enabled) 0.45f else 0.2f), shape)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        MonoLabel("$n", color = JColors.Ice, size = 9.5.sp, spacing = 0f)
        Spacer(Modifier.width(7.dp))
        Text(text, color = if (enabled) JColors.Ink else JColors.Mute, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun LiveLine(who: String, text: String, color: Color, assistant: Boolean) {
    Column(Modifier.padding(top = 10.dp)) {
        MonoLabel(who, color = if (assistant) JColors.Ice else JColors.Mute, size = 9.sp, spacing = 0.2f)

        Text(text, color = color, fontSize = 15.sp, lineHeight = 21.sp, maxLines = 4, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 3.dp))
    }
}

@Composable
private fun CallLine(text: String, color: Color) {
    Text(text, color = color, fontSize = 13.sp, lineHeight = 18.sp, modifier = Modifier.padding(top = 10.dp))
}

@Composable
private fun RoundCallButton(icon: ImageVector, label: String, color: Color, onClick: () -> Unit) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Box(
            Modifier
                .size(72.dp)
                .clip(CircleShape)
                .background(color)
                .clickable(onClick = onClick),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = label, tint = JColors.Bg, modifier = Modifier.size(30.dp))
        }
        Spacer(Modifier.height(8.dp))
        MonoLabel(label, color = JColors.Mute, size = 9.sp, spacing = 0.16f)
    }
}
